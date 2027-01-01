import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { test } from 'node:test';
import { queryCodexModels } from '../../lilanode/server/scripts/agent_tools/codex/model_list.js';

function mockChild(respond: (method: string, params: Record<string, unknown> | undefined) => unknown) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stdin: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, signalCode: null, killed: false,
    kill() { this.killed = true; return true; },
  });
  const methods: string[] = [];
  child.stdin.on('data', chunk => {
    for (const line of String(chunk).split('\n').filter(Boolean)) {
      const message = JSON.parse(line);
      if (!message.id) continue;
      methods.push(message.method);
      child.stdout.write(JSON.stringify({ id: message.id, result: respond(message.method, message.params) }) + '\n');
    }
  });
  return { child: child as unknown as ChildProcessWithoutNullStreams, methods };
}

test('model/list follows every cursor, excludes hidden entries, deduplicates model names', async () => {
  const { child, methods } = mockChild((method, params) => {
    if (method !== 'model/list') return {};
    if (params?.cursor === undefined) return { data: [
      { model: 'gpt-alpha', hidden: false }, { model: 'gpt-hidden', hidden: true },
    ], nextCursor: 'opaque/page two' };
    assert.equal(params.cursor, 'opaque/page two');
    return { data: [
      { model: 'gpt-alpha', hidden: false }, { model: 'gpt-beta', hidden: false },
    ], nextCursor: null };
  });
  assert.deepEqual(await queryCodexModels(child, 500), ['gpt-alpha', 'gpt-beta']);
  assert.deepEqual(methods, ['initialize', 'model/list', 'model/list']);
});

test('model/list fails safely on a repeated cursor', async () => {
  const { child } = mockChild(method => method === 'model/list'
    ? { data: [{ model: 'gpt-alpha', hidden: false }], nextCursor: 'same' }
    : {});
  await assert.rejects(queryCodexModels(child, 500), /^Error: Codex 模型列表读取失败$/);
});

test('model/list fails safely when app-server returns malformed data', async () => {
  const { child } = mockChild(method => method === 'model/list' ? { data: 'private response details' } : {});
  await assert.rejects(queryCodexModels(child, 500), /^Error: Codex 模型列表读取失败$/);
});
