import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptMastraAgent } from '../../lilanode/server/scripts/agent_tools/mastra/runtime.js';

test('Mastra adapter publishes the generation total once', async () => {
  const agent = {
    async stream() {
      return {
        fullStream: (async function* () {
          yield { type: 'step-finish', payload: { totalUsage: { totalTokens: 9 } } };
          yield { type: 'finish', payload: { finishReason: 'stop' } };
        })(),
        totalUsage: Promise.resolve({ totalTokens: 9 }),
        text: Promise.resolve('done'),
        finishReason: Promise.resolve('stop')
      };
    }
  };
  const events: { type: string; data: unknown }[] = [];
  const session = adaptMastraAgent(agent as never);
  const result = await session.generate('test', { onEvent(type, data) { events.push({ type, data }); } });
  assert.equal(result.text, 'done');
  assert.deepEqual(events.filter(event => event.type === 'finish'), [
    { type: 'finish', data: { finishReason: 'stop', totalUsage: { totalTokens: 9 } } }
  ]);
});
