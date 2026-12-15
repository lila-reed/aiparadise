/** 主站仅核对自身与公共库的文档。 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const result = spawnSync(process.execPath, [
  require.resolve('../server/lilanode/scripts/check_doc_links.cjs'), path.resolve(__dirname, '..'),
  'tools/node-v26.13.1-win-x64', 'aigameassistant',
], { stdio: 'inherit', windowsHide: true });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
