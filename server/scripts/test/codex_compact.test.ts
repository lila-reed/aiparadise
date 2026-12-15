import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compactCodexThread } from '../../lilanode/server/scripts/agent_tools/codex/compact.js';

const THREAD_ID = '00000000-0000-4000-8000-000000000001';
const TURN_ID = '00000000-0000-4000-8000-000000000002';

async function fixture(script: string) {
  const dir = await mkdtemp(join(tmpdir(), 'codex-compact-test-'));
  const cli = join(dir, 'app-server.js');
  const log = join(dir, 'protocol.jsonl');
  await writeFile(cli, script, 'utf8');
  return { dir, cli, log, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

const PROTOCOL_STUB = String.raw`
const fs = require('node:fs');
const logPath = process.env.TEST_PROTOCOL_LOG;
let buffer = '';
function send(value) { process.stdout.write(JSON.stringify(value) + '\n'); }
function record(value) { fs.appendFileSync(logPath, JSON.stringify(value) + '\n'); }
record({ event: 'startup', argv: process.argv.slice(2), apiKey: process.env.CODEX_API_KEY, existingEnv: process.env.EXISTING_ENV });
process.stdin.on('data', chunk => {
  buffer += chunk;
  let split;
  while ((split = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, split); buffer = buffer.slice(split + 1);
    if (!line) continue;
    const request = JSON.parse(line); record(request);
    if (request.method === 'initialize') send({ jsonrpc: '2.0', id: request.id, result: {} });
    if (request.method === 'thread/resume') send({ jsonrpc: '2.0', id: request.id, result: { thread: { id: request.params.threadId } } });
    if (request.method === 'thread/compact/start') {
      send({ jsonrpc: '2.0', id: request.id, result: {} });
      if (process.env.TEST_FAILURE) setTimeout(() => send({ jsonrpc: '2.0', method: 'turn/completed', params: {
        threadId: request.params.threadId,
        turn: { id: '00000000-0000-4000-8000-000000000002', status: process.env.TEST_FAILURE, error: { message: 'offline test failure' } },
      } }), 10);
      else if (process.env.TEST_HANG !== '1') setTimeout(() => {
        send({ jsonrpc: '2.0', method: 'item/completed', params: {
          threadId: request.params.threadId, turnId: '00000000-0000-4000-8000-000000000002',
          item: { type: 'contextCompaction', id: 'compaction-1' }, completedAtMs: Date.now(),
        } });
        send({ jsonrpc: '2.0', method: 'turn/completed', params: {
          threadId: request.params.threadId, turn: { id: '00000000-0000-4000-8000-000000000002', status: 'completed' },
        } });
      }, 10);
    }
  }
});
`;

function options(cli: string, log: string) {
  return {
    client: {
      codexPathOverride: cli,
      env: { PATH: process.env.PATH ?? '', TEST_PROTOCOL_LOG: log, EXISTING_ENV: 'kept' },
      apiKey: 'offline-test-key',
      baseUrl: 'https://bridge.invalid/v1',
      config: { model_provider: 'offline', custom: { enabled: true } },
      configOverrides: ['model="config-model"'],
    },
    thread: { model: 'thread-model', sandboxMode: 'read-only' as const, approvalPolicy: 'never' as const },
  };
}

async function waitForCompactRequest(log: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const contents = await readFile(log, 'utf8').catch(() => '');
    if (contents.includes('"method":"thread/compact/start"')) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('offline app-server did not receive compact/start');
}

test('resumes and natively compacts one thread, waiting for contextCompaction item and turn completion', async () => {
  const stub = await fixture(PROTOCOL_STUB);
  try {
    await compactCodexThread(options(stub.cli, stub.log), THREAD_ID, new AbortController().signal);
    const records = (await readFile(stub.log, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line));
    const startup = records[0];
    const requests = records.slice(1);
    assert.deepEqual(requests.map(request => request.method), [
      'initialize', 'initialized', 'thread/resume', 'thread/compact/start',
    ]);
    assert.deepEqual(requests[2].params, {
      threadId: THREAD_ID, model: 'thread-model', approvalPolicy: 'never', sandbox: 'read-only', excludeTurns: true,
    });
    assert.deepEqual(requests[3].params, { threadId: THREAD_ID });

    assert.equal(requests[0].params.clientInfo.name, 'aiparadise_codex_compactor');
    assert.equal(startup.apiKey, 'offline-test-key');
    assert.equal(startup.existingEnv, 'kept');
    assert.ok(startup.argv.includes('openai_base_url="https://bridge.invalid/v1"'));
    assert.ok(startup.argv.includes('model_provider="offline"'));
    assert.ok(startup.argv.includes('model="config-model"'));
  } finally {
    await stub.cleanup();
  }
});

test('rejects an aborted compact request and terminates its app-server child', async () => {
  const stub = await fixture(PROTOCOL_STUB);
  const controller = new AbortController();
  try {
    const base = options(stub.cli, stub.log);
    const compact = compactCodexThread({
      ...base,
      client: { ...base.client, env: { PATH: process.env.PATH ?? '', TEST_PROTOCOL_LOG: stub.log, TEST_HANG: '1' } },
    }, THREAD_ID, controller.signal);
    await waitForCompactRequest(stub.log);
    controller.abort(new Error('offline cancellation'));
    await assert.rejects(compact, /offline cancellation/);
    const requests = (await readFile(stub.log, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line));
    assert.ok(requests.some(request => request.method === 'thread/compact/start'));
  } finally {
    await stub.cleanup();
  }
});

for (const status of ['failed','interrupted']) test('rejects compaction without a context item when turn is '+status, async () => {
  const stub = await fixture(PROTOCOL_STUB);
  try {
    const base = options(stub.cli, stub.log);
    await assert.rejects(compactCodexThread({
      ...base,
      client: { ...base.client, env: { PATH: process.env.PATH ?? '', TEST_PROTOCOL_LOG: stub.log, TEST_FAILURE: status } },
    }, THREAD_ID, AbortSignal.timeout(5000)), /offline test failure/);
    const records = (await readFile(stub.log, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line));
    assert.ok(records.some(record => record.method === 'thread/compact/start'));
  } finally {
    await stub.cleanup();
  }
});

test('rejects invalid thread identifiers before launching app-server', async () => {
  const stub = await fixture(PROTOCOL_STUB);
  try {
    await assert.rejects(compactCodexThread(options(stub.cli, stub.log), '--last', new AbortController().signal), /threadId/);
    await assert.rejects(readFile(stub.log, 'utf8'));
  } finally {
    await stub.cleanup();
  }
});
