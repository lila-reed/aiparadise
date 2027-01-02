/** 在仓库根目录执行一致的结构检查、类型检查和本机离线回归。 */
const { spawnSync } = require('node:child_process');
const { globSync } = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TEST_DIRECTORY = 'server/scripts/test';
const TEST_CONCURRENCY = 4;

/** 所有子任务复用当前 Node 可执行文件。 */
function run(...args) {
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT, stdio: 'inherit', windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run('scripts/check_doc_links.cjs');
run('scripts/check_modules.cjs');
run('node_modules/typescript/bin/tsc', '--noEmit', '-p', 'server/lilanode/server/scripts/tsconfig.json');
run('node_modules/typescript/bin/tsc', '--noEmit', '-p', 'server/scripts/tsconfig.json');
// 只有明确命名为 .test 的离线用例会自动运行。
const tests = globSync(TEST_DIRECTORY + '/*.test.{js,ts}', { cwd: ROOT });
run('--import', 'tsx', '--test', '--test-concurrency=' + TEST_CONCURRENCY,
  ...tests, ...globSync('server/lilanode/server/scripts/{model_access,sqlite}/*.test.ts', { cwd: ROOT }));
