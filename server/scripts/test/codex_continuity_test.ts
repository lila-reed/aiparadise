import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, rm } from 'node:fs/promises';
import { test } from 'node:test';
import { createCodexRuntime, codexConversationDirectory } from '../../lilanode/server/scripts/agent_tools/codex/runtime.js';
import type { AgentContext } from '../../lilanode/server/scripts/agent_tools/common/runtime.js';

/** Real SDK and local fake Responses endpoint; no account, credentials, or model is used. */
test('Codex resumes the same thread and context across generate calls', async t => {
  const scope = 'codex-continuity-offline-' + randomUUID();
  const directory = codexConversationDirectory(scope);
  await mkdir(directory, { recursive: true });
  t.after(() => rm(directory, { recursive: true, force: true }));
  const prompts: string[] = [];
  let calls = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { input?: unknown };
    prompts.push(JSON.stringify(body.input));
    calls++;
    const text = calls === 1
      ? JSON.stringify({ next: 'write', params: {}, reply: '' })
      : calls === 2
        ? JSON.stringify({ next: 'final', params: {}, reply: 'first task complete' })
        : JSON.stringify({ next: 'final', params: {}, reply: 'second task complete' });
    const item = { type: 'message', id: 'msg_' + calls, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] };
    const usage = { input_tokens: 20, output_tokens: 5, total_tokens: 25 };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp_' + calls, status: 'completed', output: [item], usage } },
    ]) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
    res.end();
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');

  const ids: string[] = [];
  const control: AgentContext = {
    phase: 'running',
    continuity: { scope, load: () => ids.at(-1), save: id => { ids.push(id); } },
  };
  const runtime = createCodexRuntime({ model: 'offline-test', apiKey: 'fake', baseUrl: `http://127.0.0.1:${address.port}/v1`, turnTimeoutMs: 20_000 });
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
  assert.equal(calls, 3);
  assert.ok(prompts[2].includes('second task'));
  assert.ok(prompts[2].includes('first task'), 'resumed thread should retain prior conversation context');
});

test('Codex uses fallback only when saved thread history is missing', async t => {
  const scope = 'codex-continuity-fallback-' + randomUUID();
  const directory = codexConversationDirectory(scope);
  await mkdir(directory, { recursive: true });
  t.after(() => rm(directory, { recursive: true, force: true }));
  let request = '';
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    request = Buffer.concat(chunks).toString();
    const text = JSON.stringify({ next: 'final', params: {}, reply: 'recovered' });
    const item = { type: 'message', id: 'msg_recovered', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] };
    const usage = { input_tokens: 8, output_tokens: 2, total_tokens: 10 };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp_recovered', status: 'completed', output: [item], usage } },
    ]) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
    res.end();
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const runtime = createCodexRuntime({ model: 'offline-test', apiKey: 'fake', baseUrl: `http://127.0.0.1:${address.port}/v1`, turnTimeoutMs: 20_000 });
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
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    prompts.push(Buffer.concat(chunks).toString());
    const text = JSON.stringify({ next: 'final', params: {}, reply: 'ok' });
    const item = { type: 'message', id: 'msg', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] };
    const usage = { input_tokens: 8, output_tokens: 2, total_tokens: 10 };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp', status: 'completed', output: [item], usage } },
    ]) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
    res.end();
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const saved: string[] = [];
  const runtime = createCodexRuntime({ model: 'offline-test', apiKey: 'fake', baseUrl: `http://127.0.0.1:${address.port}/v1`, turnTimeoutMs: 20_000 });
  runtime.bindContext!({ phase: 'running', continuity: { scope: 'ignored', load: () => 'must-not-load', save: id => saved.push(id) } });
  const session = await runtime.createSession({ id: 'no-continuity', name: 'offline', instructions: 'test' });
  assert.equal(JSON.parse((await session.generate('fresh task')).text).reply, 'ok');
  assert.equal(saved.length, 0);
  assert.ok(!prompts[0].includes('must-not-load'));
});
