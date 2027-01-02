import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentContext } from '../../lilanode/server/scripts/agent_tools/common/runtime.js';
import { offlineCodexRuntime } from './fixtures/codex_runtime.js';

const INPUT_TOKENS = 1500;
const SUMMARY = 'summary-placeholder';

for (const manual of [true, false]) {
  test('Codex SDK 原生压缩后继续原工具循环 · ' + (manual ? '手动' : '自动'), async t => {
    const control: AgentContext = { phase: 'running', threshold: manual ? 10_000 : 1000 };
    const phases: string[] = [];
    let resumed = false;
    const runtime = await offlineCodexRuntime(t, (input, step) => {
      phases.push(control.phase);
      if (step === 1) return JSON.stringify({ next: 'read', params: {}, reply: '' });
      if (step === 2) return SUMMARY;
      resumed = input.includes(SUMMARY);
      return JSON.stringify({ next: 'final', params: {}, reply: 'done' });
    }, INPUT_TOKENS);
    runtime.bindContext!(control);
    const schema = { type: 'object', properties: {}, additionalProperties: false };
    const session = await runtime.createSession({
      id: 'offline', name: 'offline', instructions: 'test', maxSteps: 2,
      tools: { read: { handler: 'read', inputSchema: schema, outputSchema: schema, description: 'read' } },
    }, {
      handlers: {
        read: async () => {
          if (manual) control.phase = 'queued';
          return {};
        },
      },
    });
    let steps = 0;
    const result = await session.generate('test', { onEvent(type) {
      if (type === 'step-finish') steps++;
    } });
    assert.equal(steps, 2);
    assert.equal(result.text, 'done');
    assert.deepEqual(phases, ['running', 'compacting', 'running']);
    assert.equal(resumed, true);
    assert.equal(control.result, 'completed');
    assert.equal(control.phase, 'closed');
    assert.equal(control.tokens, INPUT_TOKENS + 5);
  });
}
