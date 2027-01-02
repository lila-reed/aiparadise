import test from 'node:test';
import assert from 'node:assert/strict';
import { programMetrics } from '../features/agent_lab/program_metrics.js';

const event = (type: string, data: object, time = '2026-01-02 03:04:05') =>
  ({ type, data: JSON.stringify(data), created_at: time });

test('Mastra cumulative usage is counted once per generation', () => {
  const result = programMetrics([
    event('running', { runtime: 'mastra' }),
    event('step-finish', { totalUsage: { totalTokens: 10 } }),
    event('step-finish', { totalUsage: { totalTokens: 25 } }),
    event('finish', { totalUsage: { totalTokens: 25 } }),
    event('model-retry', {}),
    event('step-finish', { totalUsage: { inputTokens: 4, outputTokens: 3 } }),
    event('finish', { totalUsage: { totalTokens: 7 } })
  ]);
  assert.equal(result.tokens, 32);
});
test('Codex steps, tool calls, inherited submissions and rollback', () => {
  const result = programMetrics([
    event('running', { runtime: 'codex' }),
    event('step-finish', { step: 1, totalUsage: { input_tokens: 10, output_tokens: 2 } }),
    event('step-finish', { step: 2, totalUsage: { input_tokens: 20, output_tokens: 3 } }),
    event('tool-call', { toolName: 'save', toolCallId: 'a' }),
    event('tool-call', { toolName: 'save', toolCallId: 'a' }),
    event('submission', { restored: true, inherited: true, lines: 3 }),
    event('submission', { restored: false, lines: 7 }),
    event('submission', { restored: true, lines: 3 }),
    event('finalized', {}, '2026-01-02T03:05:00Z')
  ]);
  assert.equal(result.tokens, 35);
  assert.deepEqual(result.tools, { save: 1 });
  assert.equal(result.submissions, 1);
  assert.equal(result.lines, 3);
  assert.equal(result.submittedAt, '2026-01-02T03:05:00.000Z');
  assert.equal(result.startedAt, '2026-01-02T03:04:05.000Z');
  assert.equal(result.finalized, true);
});
test('missing usage and source stay unknown', () => {
  const result = programMetrics([event('step-finish', {}), event('submission', {})]);
  assert.equal(result.tokens, null);
  assert.equal(result.lines, null);
  assert.equal(programMetrics([], 'a\nb\n').lines, 2);
});

test('a later successful generation cannot replace missing usage across retries', () => {
  const result = programMetrics([
    event('running', {}), event('tool-call', { toolName: 'test_bot', toolCallId: 'call1' }),
    event('step-finish', {}), event('model-retry', {}),
    event('tool-call', { toolName: 'test_bot', toolCallId: 'call1' }),
    event('finish', { totalUsage: { totalTokens: 12 } }),
  ]);
  assert.equal(result.tokens, null);
  assert.deepEqual(result.tools, { test_bot: 2 });
});
