/** 在仓库根目录执行一致的结构检查、类型检查和本机离线回归。 */
const { spawnSync } = require('node:child_process');
const { globSync, readdirSync } = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TEST_DIRECTORY = 'server/scripts/test';
// 旧的 *_test.ts 中包含真实模型和账号操作，只逐个纳入已核实的离线测试。
const OFFLINE_TESTS = [
  'agent_countdown_test.ts', 'agent_runtime_test.ts', 'agent_runtime_match_test.ts', 'agent_tasks_test.ts',
  'llm_chat_test.ts', 'llm_model_selection_test.ts', 'model_admin_test.ts', 'model_probe_test.ts', 'model_store_test.ts',
  'login_client.ts', 'deduction_rooms_test.ts', 'mahjong_rooms_test.ts', 'room_presence_test.ts',
  'interaction_rooms_test.ts', 'interaction_room_edge_test.ts', 'poker_rooms_test.ts', 'poker_room_edge_test.ts',
];
const TEST_CONCURRENCY = 4;

/** 所有子任务复用当前 Node 可执行文件，并隔离真实模型测试开关。 */
function run(...args) {
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT, stdio: 'inherit', windowsHide: true,
    env: { ...process.env, AGENT_MATCH_LIVE: '0' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run('scripts/check_doc_links.cjs');
run('scripts/check_modules.cjs');
run('node_modules/typescript/bin/tsc', '--noEmit', '-p', 'server/lilanode/server/scripts/tsconfig.json');
run('node_modules/typescript/bin/tsc', '--noEmit', '-p', 'server/scripts/tsconfig.json');
const tests = readdirSync(path.join(ROOT, TEST_DIRECTORY))
  .filter(name => /\.test\.(js|ts)$/.test(name) || OFFLINE_TESTS.includes(name))
  .map(name => path.join(TEST_DIRECTORY, name));
run('--import', 'tsx', '--test', '--test-concurrency=' + TEST_CONCURRENCY,
  ...tests, ...globSync('server/lilanode/server/scripts/{model_access,sqlite}/*.test.ts', { cwd: ROOT }),
  'server/resources/scripts/common/games/snake01/test/snakeGame.test.js');
