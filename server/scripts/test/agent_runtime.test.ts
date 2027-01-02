import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createCodexRuntime, createMastraRuntime, type AgentSession } from '../../lilanode/server/scripts/agent_tools/index.js';
import { openResponsesBridge } from '../../lilanode/server/scripts/agent_tools/codex/responses_bridge.js';
import { editDraftSource, hashSource } from '../features/agent_lab/agent_workspace.js';
import { initializeSqliteManager, getSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';

test('仅允许在对应版本的草稿中编辑一处原文，替换值按字面处理', () => {
  const source = 'abcabc';
  const hash = hashSource(source);
  assert.equal(editDraftSource(source, hash, 'bca', '$&'), 'a$&bc');
  assert.throws(() => editDraftSource(source, hash, 'abc', 'a'), /恰好/);
  assert.throws(() => editDraftSource(source, hash, 'x', 'a'), /恰好/);
  assert.throws(() => editDraftSource(source, hashSource('old'), 'bca', 'a'), /版本/);
});

test('两种后端均拒绝未注册的处理器和错误步数，不启动模型请求', async () => {
  const definition = { id: 'test', name: '测试', instructions: '执行示例任务' };
  const contract = { type: 'object', properties: {} };
  const tools = { unsafe: { handler: 'toString', description: '未授权', inputSchema: contract, outputSchema: contract } };
  for (const runtime of [
    createMastraRuntime({ model: 'openai/test' }),
    createCodexRuntime({ apiKey: 'UNUSED', baseUrl: 'http://127.0.0.1', model: 'test' }),
  ]) {
    await assert.rejects(runtime.createSession({ ...definition, tools }, { handlers: {} }), /未注册/);
    await assert.rejects(runtime.createSession({ ...definition, maxSteps: -1 }), /maxSteps/);
  }
});

test('业务历史可跨实例读取，按用户、角色、线程隔离，失败和并发调用不污染历史', async () => {
  initializeSqliteManager(':memory:');
  const db = getSqliteManager();
  const history = db.agentHistory;
  const scope = { ownerId: db.createUser('owner', EUserRole.OrdinaryUser).id, agentId: 'a', threadId: 'desk' };
  const other = db.createUser('other', EUserRole.OrdinaryUser);
  const echo: AgentSession = { generate: async text => ({ text }) };
  try {
    const pending = history.withHistory(echo, scope).generate('私有内容');
    await assert.rejects(history.withHistory(echo, scope).generate('并发'), /已有任务/);
    await pending;
    await assert.rejects(history.withHistory({ generate: async () => { throw new Error('失败'); } }, scope).generate('无效'), /失败/);
    const next = await history.withHistory(echo, scope).generate('继续');
    assert.match(next.text, /私有内容/);
    assert.doesNotMatch(next.text, /无效|并发/);
    for (const change of [{ ownerId: other.id }, { agentId: 'b' }, { threadId: 'public' }]) {
      assert.equal((await history.withHistory(echo, { ...scope, ...change }).generate('发言')).text, '发言');
    }
    history.clear(scope);
    assert.equal((await history.withHistory(echo, scope).generate('新任务')).text, '新任务');
  } finally {
    db.close();
  }
});

test('Codex 单步只允许一个上游请求，移除原生工具并绑定服务端模型和密钥', async context => {
  const key = randomUUID();
  const requests: unknown[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    requests.push({ authorized: request.headers.authorization === `Bearer ${key}`, body: JSON.parse(body) });
    response.end('done');
  });
  context.after(() => {
    server.close();
    server.closeAllConnections();
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const bridge = await openResponsesBridge({
    model: 'fixed', apiKey: key, baseUrl: `http://127.0.0.1:${address.port}`, maxOutputTokens: 64,
  });
  context.after(() => bridge.close());
  const request = (token: string) => fetch(bridge.baseUrl + '/responses', {
    method: 'POST', headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ model: 'other', tools: [{ name: 'local' }] }),
  });
  bridge.allowStep(AbortSignal.timeout(5000));
  assert.equal((await request('bad')).status, 403);
  assert.equal(await (await request(bridge.apiKey)).text(), 'done');
  assert.equal((await request(bridge.apiKey)).status, 400);
  assert.deepEqual(requests, [{ authorized: true, body: { model: 'fixed', tools: [], tool_choice: 'none', max_output_tokens: 64 } }]);
});
