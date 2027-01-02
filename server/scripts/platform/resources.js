const fs = require('node:fs');
const path = require('node:path');
const { PORTAL_CONFIG_PATH, canAccessEntry, RA2_PORTAL } = require('../../resources/scripts/common/portal.js');
const { experienceUrl } = require('../utility/ra2_portal.ts');
const { managerPagePath } = require('../../config/auth.json');
const { getLogManager } = require('../../lilanode/server/scripts/utility/log_manager.ts');

const LOG_SOURCE_FILE = 'resources.js';
const HTTP_METHOD_GET = 'GET';
const HTTP_METHOD_HEAD = 'HEAD';

const HTTP_HEADER_ALLOW = 'Allow';
const HTTP_HEADER_CACHE_CONTROL = 'Cache-Control';
const HTTP_HEADER_CONTENT_LENGTH = 'Content-Length';
const HTTP_HEADER_CONTENT_TYPE = 'Content-Type';
const HTTP_HEADER_LAST_MODIFIED = 'Last-Modified';
const HTTP_HEADER_SET_COOKIE = 'Set-Cookie';
const HTTP_HEADER_ACCEPT = 'accept';
const NO_STORE_CACHE_CONTROL = 'no-store';
const CACHE_VERSION_QUERY_PARAMETER = 'v';
const NO_STORE_EXTENSIONS = new Set(['.js', '.css', '.html', '.htm', '.json']);

const FILE_SYSTEM_ERROR_NOT_FOUND = 'ENOENT';
const FILE_SYSTEM_ERROR_NOT_DIRECTORY = 'ENOTDIR';

const NULL_CHARACTER = String.fromCharCode(0);

/** 检查目录边界，解析符号链接前后都要执行。 */
function isWithinRoot(filePath, rootPath) {
  const relativePath = path.relative(rootPath, filePath);
  return relativePath === '' ||
    (!relativePath.startsWith(`..${path.sep}`) &&
      relativePath !== '..' &&
      !path.isAbsolute(relativePath));
}

/** 发送静态资源或上传文件，并记录读取失败。 */
function streamResourceFile(filePath, response) {
  const fileStream = fs.createReadStream(filePath);
  response.once('close', () => fileStream.destroy());
  fileStream.once('error', (error) => {
    getLogManager().error(LOG_SOURCE_FILE, '读取资源文件失败', { filePath, error });
    response.destroy(error);
  });
  fileStream.pipe(response);
}

/** 首页和真实路径索引共用入口对象。单独校验配置时可不连接数据库。 */
async function loadPortal(realResourceRoot, host, getOverride = () => null) {
  const configPath = await fs.promises.realpath(path.join(realResourceRoot, PORTAL_CONFIG_PATH));
  if (!isWithinRoot(configPath, realResourceRoot)) throw new Error('门户配置路径越界');
  const { groups } = JSON.parse(await fs.promises.readFile(configPath, 'utf8'));
  const pages = new Map();
  const visibleGroups = [];
  const accessGroups = [];
  for (const group of groups) {
    const entries = [];
    const settings = [];
    for (const { relatedPages = [], ...entry } of group.entries) {
      const external = entry.external === RA2_PORTAL.key;
      if ((!external && !/^\/html\/[\w.-]+\.html$/.test(entry.path)) ||
        typeof entry.allowUser !== 'boolean' || typeof entry.allowAdmin !== 'boolean') {
        throw new Error(`首页入口路径或权限无效：${entry.path}`);
      }
      const key = external ? entry.external : entry.path;
      const current = {
        ...entry,
        get path() { return external ? experienceUrl() : entry.path; },
        get allowUser() { return getOverride(key) ?? entry.allowUser; },
      };
      if (!external) {
        const disabled = entry.plugin !== undefined && !host.isEnabled(entry.plugin);
        const file = await fs.promises.realpath(path.join(realResourceRoot, entry.path));
        const resource = path.relative(realResourceRoot, file).split(path.sep).join('/').toLowerCase();
        const adminOnly = entry.path === managerPagePath || host.resource(resource)?.adminOnly;
        const page = adminOnly ? { ...entry, allowUser: false } : current;
        // 同一入口附带的单场模板和旧书签共享开关，不生成额外的首页卡片。
        for (const route of [entry.path, ...relatedPages]) {
          if (!/^\/html\/[\w.-]+\.html$/.test(route)) throw new Error(`关联页面路径无效：${route}`);
          const target = route === entry.path ? file : await fs.promises.realpath(path.join(realResourceRoot, route));
          if (!isWithinRoot(target, realResourceRoot) || pages.has(target)) throw new Error(`首页入口路径越界或重复：${route}`);
          pages.set(target, { disabled, entry: page });
        }
        if (disabled) continue;
        if (adminOnly) {
          entries.push(page);
          continue;
        }
      }
      entries.push(current);
      settings.push({
        key, title: entry.title, icon: entry.icon, defaultAllowUser: entry.allowUser,
        get override() { return getOverride(key); },
      });
    }
    if (entries.length) visibleGroups.push({ ...group, entries });
    if (settings.length) accessGroups.push({ title: group.title, entries: settings });
  }
  const manifest = {
    groups: visibleGroups,
    enabledPlugins: host.active.map(plugin => plugin.id),
  };
  return { configPath, get content() { return Buffer.from(JSON.stringify(manifest)); }, pages, host, accessGroups };
}

/** 在文件路径解析完成后对首页配置中的页面执行访问检查。 */
async function serveResource(request, response, requestUrl, realResourceRoot, mainConfig, portal, loginManager, extraResponseHeaders) {
  let pathname;
  try {
    pathname = decodeURIComponent(requestUrl.pathname);
  } catch {
    response.writeHead(mainConfig.badRequestStatusCode).end(mainConfig.badRequestError);
    return;
  }

  if (pathname.includes(NULL_CHARACTER)) {
    response.writeHead(mainConfig.badRequestStatusCode).end(mainConfig.badRequestError);
    return;
  }

  let requestedPath = path.resolve(realResourceRoot, `.${pathname}`);
  if (!isWithinRoot(requestedPath, realResourceRoot)) {
    response.writeHead(mainConfig.forbiddenStatusCode).end(mainConfig.forbiddenError);
    return;
  }

  try {
    requestedPath = await fs.promises.realpath(requestedPath);
  } catch (error) {
    if (error.code === FILE_SYSTEM_ERROR_NOT_FOUND || error.code === FILE_SYSTEM_ERROR_NOT_DIRECTORY) {
      response.writeHead(mainConfig.notFoundStatusCode).end(mainConfig.notFoundError);
      return;
    }
    throw error;
  }

  if (!isWithinRoot(requestedPath, realResourceRoot)) {
    response.writeHead(mainConfig.forbiddenStatusCode).end(mainConfig.forbiddenError);
    return;
  }

  let stats = await fs.promises.stat(requestedPath);
  if (stats.isDirectory()) {
    requestedPath = path.join(requestedPath, mainConfig.directoryIndexFileName);
    try {
      requestedPath = await fs.promises.realpath(requestedPath);
    } catch (error) {
      if (error.code === FILE_SYSTEM_ERROR_NOT_FOUND || error.code === FILE_SYSTEM_ERROR_NOT_DIRECTORY) {
        response.writeHead(mainConfig.notFoundStatusCode).end(mainConfig.notFoundError);
        return;
      }
      throw error;
    }

    if (!isWithinRoot(requestedPath, realResourceRoot)) {
      response.writeHead(mainConfig.forbiddenStatusCode).end(mainConfig.forbiddenError);
      return;
    }
    stats = await fs.promises.stat(requestedPath);
  }

  if (!stats.isFile()) {
    response.writeHead(mainConfig.notFoundStatusCode).end(mainConfig.notFoundError);
    return;
  }

  // 权限、停用和缓存策略都使用真实路径，确保编码路径和目录别名得到同样的处理。
  const resource = path.relative(realResourceRoot, requestedPath).split(path.sep).join('/').toLowerCase();
  const policy = portal.host.resource(resource);
  const page = portal.pages.get(requestedPath);
  if (page?.disabled || policy?.disabled) {
    response.writeHead(mainConfig.notFoundStatusCode).end(mainConfig.notFoundError);
    return;
  }
  const entry = policy?.adminOnly ? { allowUser: false, allowAdmin: true } : page?.entry;
  if (entry && !(entry.allowUser && entry.allowAdmin) &&
    !canAccessEntry(entry, loginManager.getAuthenticatedUser(request))) {
    response.writeHead(mainConfig.forbiddenStatusCode, {
      ...extraResponseHeaders, [HTTP_HEADER_CACHE_CONTROL]: NO_STORE_CACHE_CONTROL,
    }).end(mainConfig.forbiddenError);
    return;
  }

  const configContent = requestedPath === portal.configPath ? portal.content : undefined;
  const extension = path.extname(requestedPath).toLowerCase();
  const responseHeaders = {
    [HTTP_HEADER_CONTENT_LENGTH]: configContent?.length ?? stats.size,
    [HTTP_HEADER_CONTENT_TYPE]: mainConfig.contentTypes[extension] || mainConfig.defaultContentType,
    [HTTP_HEADER_LAST_MODIFIED]: stats.mtime.toUTCString(),
    ...extraResponseHeaders,
  };
  if (NO_STORE_EXTENSIONS.has(extension)) {
    responseHeaders[HTTP_HEADER_CACHE_CONTROL] = NO_STORE_CACHE_CONTROL;
  } else if (policy?.versionedCache && requestUrl.searchParams.get(CACHE_VERSION_QUERY_PARAMETER)) {
    responseHeaders[HTTP_HEADER_CACHE_CONTROL] = policy.versionedCache;
  }
  response.writeHead(mainConfig.successStatusCode, responseHeaders);

  if (request.method === HTTP_METHOD_HEAD) {
    response.end();
    return;
  }

  if (configContent) response.end(configContent);
  else streamResourceFile(requestedPath, response);
}

/** 使用上传管理器限制可公开的用户文件。 */
async function serveUploadedFile(request, response, uploadRoot, requestPath, mainConfig, uploadManager) {
  const filePath = uploadManager.resolvePublicPath(requestPath);
  if (filePath === undefined) {
    response.writeHead(mainConfig.forbiddenStatusCode).end(mainConfig.forbiddenError);
    return;
  }
  let realFilePath;
  try {
    realFilePath = await fs.promises.realpath(filePath);
  } catch (error) {
    if (error.code !== FILE_SYSTEM_ERROR_NOT_FOUND && error.code !== FILE_SYSTEM_ERROR_NOT_DIRECTORY) {
      getLogManager().warn(LOG_SOURCE_FILE, '解析上传文件路径失败', { error });
    }
    response.writeHead(mainConfig.notFoundStatusCode).end(mainConfig.notFoundError);
    return;
  }
  if (!isWithinRoot(realFilePath, uploadRoot)) {
    response.writeHead(mainConfig.forbiddenStatusCode).end(mainConfig.forbiddenError);
    return;
  }
  const stats = await fs.promises.stat(realFilePath);
  response.writeHead(mainConfig.successStatusCode, {
    [HTTP_HEADER_CONTENT_LENGTH]: stats.size,
    [HTTP_HEADER_CONTENT_TYPE]: mainConfig.contentTypes[path.extname(realFilePath).toLowerCase()] || mainConfig.defaultContentType,
  });
  if (request.method === HTTP_METHOD_HEAD) response.end();
  else streamResourceFile(realFilePath, response);
}

/** 在账号接口和插件都未命中后处理静态页面与上传资源。 */
function resourceHandler({ mainConfig, authConfig, loginManager, uploadRoot, uploadManager, realResourceRoot, portal }) {
  const authPagePaths = new Set([authConfig.loginPagePath, authConfig.registerPagePath, authConfig.managerLoginPagePath]);

  /** 页面清除失效的 Cookie，其他请求沿用登录过滤器的响应。 */
  return function handleResource(request, response, requestUrl) {
    const requestPath = requestUrl.pathname;
    const expiredResponse = loginManager.filterRequest(request);
    const requestedExtension = path.extname(requestPath).toLowerCase();
    const isResourceRequest = Object.hasOwn(mainConfig.contentTypes, requestedExtension) &&
      !mainConfig.pageFileExtensions.includes(requestedExtension);
    const isAuthPageRequest = authPagePaths.has(requestPath);
    const isPageRequest = mainConfig.pageFileExtensions.includes(requestedExtension) ||
      (requestedExtension === '' && request.headers[HTTP_HEADER_ACCEPT]?.includes('text/html'));
    if (expiredResponse !== undefined && !isResourceRequest && !isPageRequest && !isAuthPageRequest) {
      response.writeHead(expiredResponse.statusCode, expiredResponse.headers).end(expiredResponse.body);
      return;
    }

    if (request.method !== HTTP_METHOD_GET && request.method !== HTTP_METHOD_HEAD) {
      response.writeHead(mainConfig.methodNotAllowedStatusCode, { [HTTP_HEADER_ALLOW]: mainConfig.allowReadMethods }).end(mainConfig.methodNotAllowedError);
      return;
    }

    const expiredPageHeaders = expiredResponse !== undefined && isPageRequest
      ? { [HTTP_HEADER_SET_COOKIE]: `${authConfig.tokenCookieName}=; ${authConfig.cookieAttributes}; Max-Age=0` }
      : {};
    return requestPath.startsWith(mainConfig.uploadUrlPrefix)
      ? serveUploadedFile(request, response, uploadRoot, requestPath, mainConfig, uploadManager)
      : serveResource(request, response, requestUrl, realResourceRoot, mainConfig, portal, loginManager, expiredPageHeaders);
  };
}

module.exports = { loadPortal, resourceHandler };
