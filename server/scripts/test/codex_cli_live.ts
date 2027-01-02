import { test } from 'node:test';
import { checkResume, createWorkspace } from './fixtures/codex_thread.js';

const LIVE_TIMEOUT_MS = 120_000;

test('真实账号冒烟测试，验证两轮调用和结构化输出', {
  skip: process.env.CODEX_LIVE_TEST !== '1' && '需显式设置 CODEX_LIVE_TEST=1',
}, async context => {
  const workingDirectory = await createWorkspace(context);
  await checkResume({}, {
    workingDirectory, skipGitRepoCheck: true, webSearchMode: 'disabled', model: process.env.CODEX_TEST_MODEL,
  }, LIVE_TIMEOUT_MS);
});
