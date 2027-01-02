import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getCodexChoices } from '../../lilanode/server/scripts/agent_tools/codex/accounts.js';
import { createCodexRuntime } from '../../lilanode/server/scripts/agent_tools/codex/runtime.js';

const LIVE_ACCOUNT = process.env.CODEX_SUBSCRIPTION_TEST;
const LIVE_OWNER = Number(process.env.CODEX_SUBSCRIPTION_OWNER);
test('使用已授权订阅账户通过统一接口完成一次真实请求', {
  skip: !LIVE_ACCOUNT && '需要指定 CODEX_SUBSCRIPTION_TEST 和 CODEX_SUBSCRIPTION_OWNER',
}, async () => {
  const [account] = await getCodexChoices(LIVE_OWNER, new Set([LIVE_ACCOUNT!]));
  assert.ok(account?.loggedIn, '请检查账户授权和 ChatGPT 登录');
  const runtime = createCodexRuntime({ accountId: account.id, model: account.model });
  const session = await runtime.createSession({ id: 'test', name: '登录测试', instructions: '只回复用户指定的文本。' });
  const answer = await session.generate('请只回复 OK');
  assert.equal(answer.text.trim(), 'OK');
});
