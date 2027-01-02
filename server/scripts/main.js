const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { once } = require('node:events');
const http = require('node:http');
const path = require('node:path');
require('tsx/cjs');
const { initializeLogManager, getLogManager, runWithLogRequestId, bindLogRequestId } = require('../lilanode/server/scripts/utility/log_manager.ts');

const LOG_SOURCE_FILE = 'main.js';
const MAIN_CONFIG_PATH = '../config/main.json';
const AUTH_CONFIG_PATH = '../config/auth.json';
const HTTP_LISTEN_HOST = '0.0.0.0';
const HTTP_LISTEN_STAGE = '监听 HTTP 端口';
const HTTP_ADDRESS_IN_USE = 'EADDRINUSE';
const MAX_PORT = 65535;

const URL_SCHEME_HTTP = 'http://';
const LOCALHOST_FALLBACK = 'localhost';

const SERVER_READY_PREFIX = 'SERVER_READY: http://localhost:';

/** 解析一次供日志、路由与静态资源共用。 */
function parseRequestUrl(request) {
  const requestHost = request.headers.host || LOCALHOST_FALLBACK;
  return new URL(request.url, `${URL_SCHEME_HTTP}${requestHost}`);
}

/** 记录请求到达、响应结果和提前断开，使用请求编号关联处理过程。 */
function logHttpRequest(request, response, requestId, requestPath, mainConfig) {
  const logManager = getLogManager();
  const startedAt = performance.now();
  const details = {
    requestId,
    method: request.method,
    path: requestPath,
    remoteAddress: request.socket.remoteAddress,
    remotePort: request.socket.remotePort,
  };
  logManager.info(LOG_SOURCE_FILE, '收到 HTTP 请求', details);
  response.once('finish', () => {
    const statusCode = response.statusCode;
    const result = { ...details, statusCode, durationMs: Math.round(performance.now() - startedAt) };
    if (statusCode >= mainConfig.serverErrorStatusCode) logManager.error(LOG_SOURCE_FILE, 'HTTP 响应已发送', result);
    else if (statusCode >= mainConfig.badRequestStatusCode) logManager.warn(LOG_SOURCE_FILE, 'HTTP 响应已发送', result);
    else logManager.info(LOG_SOURCE_FILE, 'HTTP 响应已发送', result);
  });
  response.once('close', () => {
    if (response.writableFinished) return;
    logManager.warn(LOG_SOURCE_FILE, 'HTTP 响应完成前连接已关闭', {
      ...details,
      statusCode: response.headersSent ? response.statusCode : undefined,
      durationMs: Math.round(performance.now() - startedAt),
    });
  });
}

/** 按顺序初始化服务器组件，并记录当前启动阶段及相关配置。 */
async function startServer(startup) {
  const logManager = getLogManager();
  const mainConfig = require(MAIN_CONFIG_PATH);

  startup.stage = '初始化文件日志';
  startup.details = { logRoot: mainConfig.logRoot, logFileName: mainConfig.logFileName };
  const logOptions = {
    directory: path.resolve(__dirname, mainConfig.logRoot),
    fileName: mainConfig.logFileName,
    maxFileSizeBytes: mainConfig.logMaxFileSizeBytes,
  };
  startup.details = logOptions;
  await initializeLogManager(logOptions);

  startup.stage = '检查 HTTP 监听配置';
  startup.details = {
    portSource: process.env.PORT === undefined ? MAIN_CONFIG_PATH : 'PORT',
    port: process.env.PORT ?? mainConfig.port,
  };
  const port = process.env.PORT === undefined ? mainConfig.port : Number(process.env.PORT);
  if (!Number.isInteger(port) || port < 0 || port > MAX_PORT) {
    throw new Error(mainConfig.invalidPortError);
  }
  logManager.info(LOG_SOURCE_FILE, '开始启动 HTTP 服务器', { host: HTTP_LISTEN_HOST, port });

  startup.stage = '读取登录配置';
  startup.details = { configPath: path.resolve(__dirname, AUTH_CONFIG_PATH) };
  const authConfig = require(AUTH_CONFIG_PATH);

  startup.stage = '检查静态资源目录';
  startup.details = { resourceRoot: mainConfig.resourceRoot };
  const resourceRoot = path.resolve(__dirname, mainConfig.resourceRoot);
  startup.details = { resourceRoot };
  const realResourceRoot = await fs.promises.realpath(resourceRoot);
  const { createHost, mountApplication } = require('./platform/application.ts');
  const { loadPortal, resourceHandler } = require('./platform/resources.js');
  const { accountRoutes } = require('./login/routes.ts');
  const { portalStore } = require('./login/portal_access.ts');
  const host = createHost(mainConfig.disabledPlugins);
  const portal = await loadPortal(realResourceRoot, host, key => portalStore().get(key));
  if (!(await fs.promises.stat(realResourceRoot)).isDirectory()) {
    throw new Error('静态资源路径必须指向目录');
  }

  startup.stage = '初始化 SQLite 数据库';
  startup.details = { databaseRoot: mainConfig.databaseRoot, databaseFileName: mainConfig.databaseFileName };
  const databaseRoot = path.resolve(__dirname, mainConfig.databaseRoot);
  const databasePath = path.join(databaseRoot, mainConfig.databaseFileName);
  startup.details = { databasePath };
  const { initializeSqliteManager } = require('../lilanode/server/scripts/sqlite/sqlite_manager.ts');
  await fs.promises.mkdir(databaseRoot, { recursive: true });
  const databaseAlreadyExists = fs.existsSync(databasePath);
  initializeSqliteManager(databasePath);
  logManager.info(LOG_SOURCE_FILE, 'SQLite 数据库已初始化', { databasePath, created: !databaseAlreadyExists });

  startup.stage = '初始化上传目录';
  startup.details = { uploadRoot: mainConfig.uploadRoot };
  const uploadRoot = path.resolve(__dirname, mainConfig.uploadRoot);
  startup.details = { uploadRoot };
  const { initializeUploadManager, getUploadManager } = require('./utility/upload_manager.ts');
  await fs.promises.mkdir(uploadRoot, { recursive: true });
  initializeUploadManager(uploadRoot);
  const uploadManager = getUploadManager();

  startup.stage = '初始化停机生命周期管理器';
  startup.details = {};
  const { initializeShutdownLifecycleManager, getShutdownLifecycleManager } = require('../lilanode/server/scripts/utility/shutdown_lifecycle_manager.ts');
  initializeShutdownLifecycleManager();

  startup.stage = '初始化登录管理器';
  startup.details = { databasePath };
  const { initializeLoginManager, getLoginManager } = require('./login/login_manager.ts');
  initializeLoginManager();

  startup.stage = '初始化管理员操作管理器';
  startup.details = {};
  const { initializeAdminOperationManager } = require('./login/admin_operation_manager.ts');
  initializeAdminOperationManager();

  const lifecycle = getShutdownLifecycleManager();
  const handleAccount = accountRoutes(shutdown, portal.accessGroups);
  const handleResource = resourceHandler({
    mainConfig, authConfig, loginManager: getLoginManager(), uploadRoot, uploadManager, realResourceRoot, portal,
  });

  /** 先断开长连接，等待 HTTP 请求完成，再释放服务及存储。 */
  function closeRooms() {
    try { host.closeRooms(); } catch (error) {
      logManager.error(LOG_SOURCE_FILE, '关闭房间失败', { error });
      process.exitCode = 1;
    }
  }

  /** 只有管理员通过鉴权后可以触发停机。 */
  function shutdown() {
    if (!server.listening) return;
    logManager.info(LOG_SOURCE_FILE, 'HTTP 服务器开始停机');
    closeRooms();
    server.close(bindLogRequestId(async (closeError) => {
      try {
        await lifecycle.notifyShutdown();
        if (closeError) throw closeError;
        logManager.info(LOG_SOURCE_FILE, '服务器停机处理已完成');
      } catch (error) {
        logManager.error(LOG_SOURCE_FILE, '服务器停机处理失败', { error });
        process.exitCode = 1;
      }
    }));
  }

  /** 账号路由、可选业务和静态文件依次处理同一个请求。 */
  async function handleRequest(request, response, url) {
    const result = await handleAccount(request, url.pathname) ?? await host.handle(request, url);
    if (result) response.writeHead(result.statusCode, result.headers).end(result.body);
    else await handleResource(request, response, url);
  }

  const server = http.createServer((request, response) => {
    const requestId = randomUUID();
    runWithLogRequestId(requestId, () => {
      let requestUrl;
      try {
        requestUrl = parseRequestUrl(request);
      } catch {
        logHttpRequest(request, response, requestId, undefined, mainConfig);
        response.writeHead(mainConfig.badRequestStatusCode).end(mainConfig.badRequestError);
        return;
      }
      logHttpRequest(request, response, requestId, requestUrl.pathname, mainConfig);
      handleRequest(request, response, requestUrl).catch((error) => {
        logManager.error(LOG_SOURCE_FILE, '分发 HTTP 请求失败', { method: request.method, path: requestUrl.pathname, error });
        if (!response.headersSent) response.writeHead(mainConfig.serverErrorStatusCode).end(mainConfig.internalServerError);
        else response.destroy(error);
      });
    });
  });

  try {
    startup.stage = '装配功能插件';
    startup.details = { plugins: host.active.map(plugin => plugin.id) };
    await mountApplication(host, server, databaseRoot);
    logManager.info(LOG_SOURCE_FILE, '已启用功能插件', startup.details);
    startup.stage = HTTP_LISTEN_STAGE;
    startup.details = { host: HTTP_LISTEN_HOST, port };
    await once(server.listen(port, HTTP_LISTEN_HOST), 'listening');
  } catch (error) {
    closeRooms();
    await lifecycle.notifyShutdown().catch(cleanupError => {
      logManager.error(LOG_SOURCE_FILE, '启动失败后回收资源出错', { error: cleanupError });
    });
    throw error;
  }
  const address = server.address();
  server.on('error', (error) => {
    logManager.error(LOG_SOURCE_FILE, 'HTTP 服务器运行错误', { host: address.address, port: address.port, error });
    process.exitCode = 1;
  });
  // 保留供 VS Code 启动配置识别的就绪信号。
  console.log(`${SERVER_READY_PREFIX}${address.port}`);
  logManager.info(LOG_SOURCE_FILE, 'HTTP 服务器已开始监听', { host: address.address, port: address.port });
}

const startup = { stage: '读取主配置', details: { configPath: path.resolve(__dirname, MAIN_CONFIG_PATH) } };
startServer(startup).catch((error) => {
  const portIsInUse = startup.stage === HTTP_LISTEN_STAGE && error?.code === HTTP_ADDRESS_IN_USE;
  const message = portIsInUse
    ? `HTTP 服务器启动失败，端口 ${startup.details.port} 已被占用`
    : `HTTP 服务器启动失败，${startup.stage}时出错`;
  getLogManager().error(LOG_SOURCE_FILE, message, { stage: startup.stage, ...startup.details, error });
  process.exitCode = 1;
});
