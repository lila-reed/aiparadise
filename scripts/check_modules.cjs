/** 扫描源码中的模块依赖和 HTML 入口，避免重构后遗留失效路径与反向引用。 */
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { isBuiltin } = require('node:module');
const packages = require('./workspace_packages.json');
require('../server/lilanode/scripts/check_modules.cjs').checkShared();

const ROOT = path.resolve(__dirname, '../server');
const COMMON = 'resources/scripts/common/';
const BROWSER = 'resources/scripts/browser/';
const GAMES = COMMON + 'games/';
const errors = [];
let files = 0;
let edges = 0;

/** 每个基础目录仅声明允许引用的其他服务端目录。 */
const ALLOWED = {
  utility: [],
  login: ['utility', 'sqlite', 'contracts'],
};

/** 返回仓库内可跨操作系统对照的路径。 */
function relative(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

/** 逐项检查指定目录，不进入三方包、测试或编译产物。 */
function walk(directory, inspect) {
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    if (['node_modules', 'vendor', 'test'].includes(item.name)) continue;
    const file = path.join(directory, item.name);
    if (item.isDirectory()) walk(file, inspect);
    else if (item.isFile() && !/\.test\.[jt]s$/.test(item.name)) inspect(file);
  }
}

/** 与 tsx 一致，TypeScript 中的相对 .js 引用可命中同名 .ts。 */
function resolveImport(file, specifier) {
  const target = path.resolve(path.dirname(file), specifier.split(/[?#]/)[0]);
  const candidates = [target];
  if (file.endsWith('.ts') || relative(file).startsWith('scripts/')) {
    if (target.endsWith('.js')) candidates.push(target.slice(0, -3) + '.ts');
    if (!/\.(?:[cm]?js|ts|json)$/.test(target)) candidates.push(target + '.ts', target + '.js', path.join(target, 'index.ts'));
  }
  return candidates.find(candidate => fs.statSync(candidate, { throwIfNoEntry: false })?.isFile());
}

/** 按解析后的模块归属检查依赖方向，路径别名不能绕开边界。 */
function checkDependency(file, name) {
  const source = relative(file);
  const common = source.startsWith(COMMON);
  const game = source.startsWith(GAMES);
  if (!name.startsWith('.')) {
    if (game) errors.push(source + ' 玩法引擎引入外部模块 ' + name);
    if (source.startsWith('scripts/') && !isBuiltin(name)) {
      const packageName = name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/');
      if (!Object.hasOwn(packages, packageName)) errors.push(source + ' 未在 workspace_packages.json 声明 ' + packageName);
    }
    return;
  }
  edges++;
  const resolved = resolveImport(file, name);
  if (!resolved) return errors.push(source + ' 找不到 ' + name);
  const raw = relative(resolved);
  const shared = 'lilanode/server/';
  if (raw.startsWith('../')) return errors.push(source + ' 非法跨项目引用 ' + raw);
  const target = raw.startsWith(shared) ? raw.slice(shared.length) : raw;
  const [, layer, feature] = source.split('/');
  const [, dependency, other] = target.split('/');
  const violation = reason => errors.push(source + ' → ' + target + '  ' + reason);
  if (common && !target.startsWith(COMMON) && !target.startsWith('resources/config/')) violation('共享代码只能依赖共享模块和静态配置');
  if (source.startsWith(BROWSER) && !target.startsWith('resources/')) violation('浏览器不能依赖服务器实现');
  if (game && target.startsWith(GAMES)) {
    const from = source.slice(GAMES.length).split('/')[0];
    const to = target.slice(GAMES.length).split('/')[0];
    if (from !== to && to !== 'shared' && to !== 'room_connection_protocol.js') violation('游戏之间请通过 shared 复用');
  }
  if (!source.startsWith('scripts/')) return;
  if (target.startsWith(BROWSER)) violation('服务端不能引用浏览器实现');
  if (Object.hasOwn(ALLOWED, layer)) {
    if (target.startsWith('scripts/') && dependency !== layer &&
        !ALLOWED[layer].includes(dependency)) {
      violation('基础模块反向引用上层');
    }
    if (target === COMMON + 'agent_lab_protocol.js') violation('底层请使用独立的共享协议');
  }
  if (target.startsWith('scripts/') && layer === dependency && feature !== other &&
      (layer === 'features' || (layer === 'game' && !feature.includes('.') && !other.includes('.')))) {
    violation('业务模块不应互相加载');
  }
}

/** 使用 TypeScript 语法树读取静态导入、再导出和字面量动态导入。 */
function inspectModule(file) {
  if (!/\.(?:[cm]?js|ts)$/.test(file)) return;
  files++;
  const tree = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
  for (const issue of tree.parseDiagnostics) errors.push(relative(file) + ' ' + issue.messageText);
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) checkDependency(file, node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.arguments.length && ts.isStringLiteralLike(node.arguments[0]) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && ['require', 'REQUIRE'].includes(node.expression.text)))) {
      checkDependency(file, node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
}

/** 校验 HTML 中实际加载的本地脚本与样式路径。 */
function inspectPage(file) {
  if (!file.endsWith('.html')) return;
  const content = fs.readFileSync(file, 'utf8');
  for (const [, url] of content.matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)=["']([^"']+)["']/gi)) {
    const name = url.split(/[?#]/)[0];
    if (!/\.(?:css|js)$/.test(name) || /^(?:https?:)?\/\//.test(name)) continue;
    const target = name.startsWith('/') ? path.join(ROOT, 'resources', name) : path.resolve(path.dirname(file), name);
    if (!fs.existsSync(target)) errors.push(relative(file) + ' 找不到 ' + name);
  }
}

for (const folder of ['scripts', COMMON, BROWSER]) walk(path.join(ROOT, folder), inspectModule);
walk(path.join(ROOT, 'resources/html'), inspectPage);
inspectPage(path.join(ROOT, 'resources/index.html'));
console.log('已检查 %d 个源码文件、%d 条相对依赖及静态页面入口。', files, edges);
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
}
