import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { offlineCodexRuntime } from './fixtures/codex_runtime.js';
import { mkdir, rm } from 'node:fs/promises';
import { test } from 'node:test';
import { codexConversationDirectory } from '../../lilanode/server/scripts/agent_tools/codex/runtime.js';
import type { AgentContext } from '../../lilanode/server/scripts/agent_tools/common/runtime.js';

/** Real SDK and local fake Responses endpoint; no account, credentials, or model is used. */
test('Codex resumes the same thread and context across generate calls', async t => {
  const scope = 'codex-continuity-offline-' + randomUUID();
  const directory = codexConversationDirectory(scope);
  await mkdir(directory, { recursive: true });
  t.after(() => rm(directory, { recursive: true, force: true }));
  const prompts: string[] = [];
  const runtime = await offlineCodexRuntime(t, (input, step) => {
    prompts.push(input);
    if (step === 1) return JSON.stringify({ next: 'write', params: {}, reply: '' });
    const reply = step === 2 ? 'first task complete' : 'second task complete';
    return JSON.stringify({ next: 'final', params: {}, reply });
  });

  const ids: string[] = [];
  const control: AgentContext = {
    phase: 'running',
    continuity: { scope, load: () => ids.at(-1), save: id => { ids.push(id); } },
  };
  runtime.bindContext!(control);
  let writes = 0;
  const empty = { type: 'object', properties: {}, additionalProperties: false };
  const session = await runtime.createSession({
    id: 'continuity-test', name: 'offline', instructions: 'test', resumeConversation: true,
    tools: { write: { handler: 'write', inputSchema: empty, outputSchema: empty, description: 'write once' } },
  }, { handlers: { write: async () => { writes++; return {}; } } });

  assert.equal((await session.generate('first task')).text, 'first task complete');
  let previousTokens: number | undefined;
  assert.equal((await session.generate('second task', { onEvent(type) {
    if (type === 'step-start') previousTokens = control.tokens;
  } })).text, 'second task complete');
  assert.equal(writes, 1, 'completed tool calls must not be replayed by the host');
  assert.equal(new Set(ids).size, 1, 'both generate calls must use the same native Codex thread');
  assert.equal(ids.length, 2, 'a successfully resumed thread refreshes its saved watermark once');
  assert.equal(previousTokens, 25, 'the next task starts from the real previous token sample');
  assert.equal(prompts.length, 3);
  assert.ok(prompts[2].includes('second task'));
  assert.ok(prompts[2].includes('first task'), 'resumed thread should retain prior conversation context');
});

test('Codex uses fallback only when saved thread history is missing', async t => {
  const scope = 'codex-continuity-fallback-' + randomUUID();
  const directory = codexConversationDirectory(scope);
  await mkdir(directory, { recursive: true });
  t.after(() => rm(directory, { recursive: true, force: true }));
  let request = '';
  const runtime = await offlineCodexRuntime(t, input => {
    request = input;
    return JSON.stringify({ next: 'final', params: {}, reply: 'recovered' });
  });
  runtime.bindContext!({
    phase: 'running',
    continuity: {
      scope, load: () => 'thread-history-lost', save: () => {},
      fallback: () => 'Previous task completed: write operation result was accepted.',
    },
  });
  const session = await runtime.createSession({ id: 'fallback-test', name: 'offline', instructions: 'test', resumeConversation: true });
  assert.equal(JSON.parse((await session.generate('continue safely')).text).reply, 'recovered');
  assert.match(request, /Previous task completed/);
  assert.match(request, /continue safely/);
});

test('Codex does not resume unless definition explicitly opts in', async t => {
  const prompts: string[] = [];
  const runtime = await offlineCodexRuntime(t, input => {
    prompts.push(input);
    return JSON.stringify({ next: 'final', params: {}, reply: 'ok' });
  });
  const saved: string[] = [];
  runtime.bindContext!({ phase: 'running', continuity: { scope: 'ignored', load: () => 'must-not-load', save: id => saved.push(id) } });
  const session = await runtime.createSession({ id: 'no-continuity', name: 'offline', instructions: 'test' });
  assert.equal(JSON.parse((await session.generate('fresh task')).text).reply, 'ok');
  assert.equal(saved.length, 0);
  assert.ok(!prompts[0].includes('must-not-load'));
});
