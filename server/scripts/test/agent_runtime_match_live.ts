import { test } from 'node:test';
import { checkAgentMatch } from './fixtures/agent_runtime_match.js';

test('Snake01 双席位编程、提交和正式回放（真实模型）', {
  skip: process.env.AGENT_MATCH_LIVE !== '1' && '需显式设置 AGENT_MATCH_LIVE=1',
}, context => {
  const key = process.env.AGENT_MATCH_TEST_KEY;
  if (!key) throw new Error('真实测试需要为测试库提供 AGENT_MATCH_TEST_KEY');
  return checkAgentMatch(context, { key, subscription: process.env.AGENT_MATCH_SUBSCRIPTION });
});
