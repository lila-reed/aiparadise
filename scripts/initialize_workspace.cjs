/** 首次检出生成主站清单，后续保留本机添加的依赖。 */
const fs = require('node:fs');
const path = require('node:path');
const dependencies = require('./workspace_packages.json');
const { initialize } = require('../server/lilanode/scripts/initialize_workspace.cjs');

const root = path.resolve(__dirname, '..');
const file = path.join(root, 'package.json');
if (!fs.existsSync(file) && !process.argv.includes('--check')) {
  const manifest = { private: true, dependencies, allowScripts: {
    'better-sqlite3@13.2.0': true, 'esbuild@0.28.2': true,
  } };
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx'});
}
initialize(root, dependencies);
