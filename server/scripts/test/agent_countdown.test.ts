import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentCountdown } from '../../lilanode/server/scripts/agent_tools/mastra/agent_countdown.js';
import { compareSubmissionSources } from '../features/agent_lab/submission_diff.js';

test('各席位独立计时，重叠的工具调用共同暂停计时', () => {
  let now = 0;
  const first = new AgentCountdown(2, () => now);
  now = 250;
  const second = new AgentCountdown(2, () => now);
  assert.equal(first.beginTool(false), true);
  assert.equal(first.beginTool(false), true);
  now = 3_000;
  assert.deepEqual(first.snapshot(), { remainingMs: 1_750, paused: true });
  assert.deepEqual(second.snapshot(), { remainingMs: 0, paused: false });
  first.finishTool();
  now = 4_000;
  assert.deepEqual(first.snapshot(), { remainingMs: 1_750, paused: true });
  first.finishTool();
  now = 4_500;
  assert.deepEqual(first.stop(), { remainingMs: 1_250, paused: false });
  now = 5_000;
  assert.equal(first.snapshot().remainingMs, 1_250);
});

test('到期后只允许配置的工具，时限为零时始终不限时', () => {
  let now = 0;
  const limited = new AgentCountdown(1, () => now);
  const unlimited = new AgentCountdown(0, () => now);
  now = 1_000;
  assert.equal(limited.beginTool(false), false);
  assert.equal(limited.beginTool(true), true);
  assert.equal(limited.snapshot().remainingMs, 0);
  limited.finishTool();
  assert.equal(limited.beginTool(false), false);
  assert.equal(unlimited.beginTool(false), true);
  assert.equal(unlimited.snapshot().remainingMs, null);
  unlimited.finishTool();
});

test('对比提交保留新旧行号及换行方式', () => {
  assert.deepEqual(compareSubmissionSources('same\nold\r\nlast', 'same\nnew\nlast'), {
    changes: '-2 "old\\r\\n"\n+2 "new\\n"', truncated: false, exact: true,
  });
  const largeChange = compareSubmissionSources('old line\n'.repeat(2_000), 'new line\n'.repeat(2_000));
  assert.equal(largeChange.exact, false);
  assert.equal(largeChange.truncated, true);
});
