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
    const result = spawnSync('git', args, { cwd: root, stdio: 'inherit', windowsHide: true });
    if (result.error) console.error(result.error.message);
    if (result.status === 0 && fs.existsSync(entry)) return;
  }
  console.error(`[missing] 缺少公共库，请在仓库根目录运行 git ${args.join(' ')}`);
  process.exit(1);
}

ensureSharedLibrary();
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
