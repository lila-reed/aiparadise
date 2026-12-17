/** 首次检出生成主站清单，后续保留本机添加的依赖。 */
const fs = require('node:fs');
const path = require('node:path');
const dependencies = require('./workspace_packages.json');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const checkOnly = process.argv.includes('--check');
const shared = 'server/lilanode';
const sharedDir = path.join(root, shared);
const entry = path.join(sharedDir, 'scripts', 'initialize_workspace.cjs');

/** 仅补齐未检出的公共库，保留已有工作树和本地修改。 */
function ensureSharedLibrary() {
  if (fs.existsSync(entry)) return;
  const args = ['submodule', 'update', '--init', '--', shared];
  if (fs.existsSync(sharedDir) && fs.readdirSync(sharedDir).length) {
    console.error(`[missing] ${entry}，请检查公共库版本及本地改动。`);
    process.exit(1);
  }
  if (!checkOnly && fs.existsSync(path.join(root, '.git'))) {
    runGit(args);
    if (fs.existsSync(entry)) return;
  }
  console.error(`[missing] 缺少公共库，请在仓库根目录运行 git ${args.join(' ')}`);
  process.exit(1);
}

/** 读取 Git 输出或执行更新，失败时停止初始化并保留 Git 的诊断。 */
function runGit(args, capture = false) {
  const result = spawnSync('git', args, {
    cwd: root, encoding: 'utf8', windowsHide: true,
    stdio: ['inherit', capture ? 'pipe' : 'inherit', 'inherit'],
  });
  if (result.status !== 0) {
    console.error(result.error?.message || `[failed] git ${args.join(' ')}`);
    process.exit(1);
  }
  return result.stdout?.trim();
}

/** 仅在子模块分支不匹配时切换并快进，兼容不含 Git 元数据的部署。 */
function ensureSharedBranch() {
  if (!fs.existsSync(path.join(sharedDir, '.git'))) return;
  const branch = runGit(['config', '-f', '.gitmodules', '--get', `submodule.${shared}.branch`], true);
  const current = runGit(['-C', shared, 'branch', '--show-current'], true);
  if (current === branch) return;
  if (checkOnly) {
    console.error(`[check] ${shared} 当前为 ${current || 'detached HEAD'}，应为 ${branch}，请运行 node scripts/initialize_workspace.cjs`);
    process.exit(1);
  }
  runGit(['-C', shared, 'switch', branch]);
  runGit(['-C', shared, 'pull', '--ff-only', 'origin', branch]);
}

ensureSharedLibrary();
ensureSharedBranch();
const { initialize } = require(entry);
const file = path.join(root, 'package.json');
if (!fs.existsSync(file)) {
  if (checkOnly) {
    console.error('[missing] 缺少 package.json，请先运行 node scripts/initialize_workspace.cjs');
    process.exit(1);
  }
  const manifest = { private: true, dependencies, allowScripts: {
    'better-sqlite3@13.2.0': true, 'esbuild@0.28.2': true,
  } };
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx'});
}
initialize(root, dependencies);
