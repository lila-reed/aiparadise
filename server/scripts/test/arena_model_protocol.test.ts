import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { getAgentManager, initializeAgentManager, type GameAgentInput } from '../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { LLMConfig, type LLMProviderDefinition } from '../../lilanode/server/scripts/llm_apis/config.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { readSnakeSpec } from '../features/agent_lab/snake_simulation.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';

interface CapturedRequest {
  path: string;
  authorization: string | null;
  body: Record<string, unknown>;
}

const SPEC_HANDLER = 'read_game_spec';
const TOKEN_LIMIT = 6500;

function responseEvent(response: ServerResponse, event: Record<string, unknown>) {
  response.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
}

function responsesToolStream(response: ServerResponse) {
  const item = { id: 'fc_offline', type: 'function_call', call_id: 'call_offline', name: 'get_game_spec',
    arguments: '{}', status: 'completed' };
  responseEvent(response, { type: 'response.created', response: { id: 'resp_tool', created_at: 1, model: 'offline-model' } });
  responseEvent(response, { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress' } });
  responseEvent(response, { type: 'response.function_call_arguments.delta', item_id: item.id, output_index: 0, delta: '{}' });
  responseEvent(response, { type: 'response.function_call_arguments.done', item_id: item.id, output_index: 0,
    arguments: '{}', name: item.name });
  responseEvent(response, { type: 'response.output_item.done', output_index: 0, item });
  responseEvent(response, { type: 'response.completed', response: { id: 'resp_tool', created_at: 1, model: 'offline-model',
    status: 'completed', output: [item], usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 } } });
  response.end();
}

function responsesTextStream(response: ServerResponse) {
  const item = { id: 'msg_offline', type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: '读取完成。' }] };
  responseEvent(response, { type: 'response.created', response: { id: 'resp_final', created_at: 1, model: 'offline-model' } });
  responseEvent(response, { type: 'response.output_item.added', output_index: 0,
    item: { id: item.id, type: 'message', role: 'assistant', status: 'in_progress', content: [] } });
  responseEvent(response, { type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0,
    part: { type: 'output_text', text: '' } });
  responseEvent(response, { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: '读取完成。' });
  responseEvent(response, { type: 'response.output_text.done', item_id: item.id, output_index: 0, content_index: 0, text: '读取完成。' });
  responseEvent(response, { type: 'response.content_part.done', item_id: item.id, output_index: 0, content_index: 0,
    part: item.content[0] });
  responseEvent(response, { type: 'response.output_item.done', output_index: 0, item });
  responseEvent(response, { type: 'response.completed', response: { id: 'resp_final', created_at: 1, model: 'offline-model',
    status: 'completed', output: [item], usage: { input_tokens: 6, output_tokens: 2, total_tokens: 8 } } });
  response.end();
}

function chatTextStream(response: ServerResponse) {
  response.write('data: ' + JSON.stringify({ id: 'chat_offline', object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: null }] }) + '\n\n');
  response.write('data: ' + JSON.stringify({ id: 'chat_offline', object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
  response.end('data: [DONE]\n\n');
}

function provider(id: string, baseUrl: string, options: {
  toolsApi?: 'responses';
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
} = {}): LLMProviderDefinition {
  return {
    id, name: id, base_url: baseUrl, default_model: 'offline-model',
    ...(options.toolsApi && { mastra_tools_api: options.toolsApi }),
    client_urls: {
      completions: baseUrl + '/chat/completions', responses: baseUrl + '/responses', anthropic: '',
    },
    client_config: {
      completions: { headers: {}, max_tokens_field: options.maxTokensField },
      responses: { headers: {} },
      anthropic: { headers: {} },
    },
  };
}

test('Mastra 游戏工具走声明的 Responses 或 Chat Token 字段，且工具只调用本地规格 handler', { timeout: 30_000 }, async t => {
  initializeSqliteManager(':memory:');
  const db = getSqliteManager();
  const aiUser = db.createUser('arena-model-protocol-offline', EUserRole.AIAgent);
  const requests: CapturedRequest[] = [];
  let responsesCalls = 0;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      requests.push({ path: new URL(request.url ?? '/', 'http://127.0.0.1').pathname,
        authorization: request.headers.authorization ?? null, body });
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'close' });
      if (request.url?.endsWith('/responses')) {
        responsesCalls++;
        if (responsesCalls === 1) responsesToolStream(response);
        else responsesTextStream(response);
      } else chatTextStream(response);
    });
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = server.address() as AddressInfo;
  const baseUrl = 'http://127.0.0.1:' + address.port + '/v1';
  let managerStopped = false;
  t.after(async () => {
    server.close();
    if (!managerStopped) await getAgentManager().stop();
    db.close();
  });

  const llm = new LLMConfig([
    provider('offline-responses', baseUrl, { toolsApi: 'responses' }),
    provider('offline-chat-new-limit', baseUrl, { maxTokensField: 'max_completion_tokens' }),
    provider('offline-chat-legacy-limit', baseUrl, { maxTokensField: 'max_tokens' }),
  ]);
  await initializeAgentManager({ storageDirectory: ':memory:', llmConfig: llm });
  const manager = getAgentManager();
  const fakeKey = 'local-only-test-key';
  for (const modelProvider of llm.listProviders()) db.models.addKey(modelProvider.id, fakeKey);

  const makeInput = (providerId: string): GameAgentInput => manager.getGameAgentInput('snake01', {
    id: 'offline-' + providerId, name: '离线测试席位', provider: providerId, model: 'offline-model',
    runtime: 'mastra', aiUserId: aiUser.id,
  }, 'standard');
  const responsesInput = makeInput('offline-responses');
  assert.equal(responsesInput.defaultOptions.modelSettings.maxOutputTokens, TOKEN_LIMIT);
  assert.ok(responsesInput.tools.get_game_spec);
  const readSpecs: string[] = [];
  const handlers = Object.fromEntries(Object.values(responsesInput.tools).map(tool => [tool.handler,
    tool.handler === SPEC_HANDLER ? async () => {
      const spec = await readSnakeSpec();
      readSpecs.push(spec.rules);
      return spec;
    } : () => ({})]));
  const responseSession = await manager.createGameSession(responsesInput, { handlers },
    db.models.keyIds('offline-responses')[0]);
  const responseResult = await responseSession.generate('先用 get_game_spec 查看规则，再用中文确认完成。', {
    abortSignal: AbortSignal.timeout(15_000),
  });
  assert.match(responseResult.text, /读取完成/);
  assert.equal(readSpecs.length, 1);
  assert.match(readSpecs[0], /Snake|蛇|生命|棋盘/i);
  const responseRequests = requests.filter(request => request.path.endsWith('/responses'));
  assert.equal(responseRequests.length, 2, '一次工具调用及一次最终回复都应走 Responses');
  for (const request of responseRequests) {
    assert.equal(request.authorization, 'Bearer ' + fakeKey);
    assert.equal(request.body.model, 'offline-model');
    assert.equal(request.body.max_output_tokens, TOKEN_LIMIT);
    assert.equal(request.body.store, false);
    assert.equal(request.body.max_tokens, undefined);
    assert.equal(request.body.max_completion_tokens, undefined);
    assert.ok(Array.isArray(request.body.tools));
  }
  assert.equal((responseRequests[0].body.tools as Array<{ name: string }>).some(tool => tool.name === 'get_game_spec'), true);
  assert.match(JSON.stringify(responseRequests[1].body.input), /iSnakeGameBot\.js/,
    'the local read_game_spec tool result is sent back into the next model step');
  assert.doesNotMatch(JSON.stringify(responseRequests[1].body), /local-only-test-key/);

  for (const [providerId, field] of [
    ['offline-chat-new-limit', 'max_completion_tokens'],
    ['offline-chat-legacy-limit', 'max_tokens'],
  ] as const) {
    const input = makeInput(providerId);
    const session = await manager.createGameSession(input, { handlers }, db.models.keyIds(providerId)[0]);
    const result = await session.generate('直接确认完成。', { abortSignal: AbortSignal.timeout(15_000) });
    assert.equal(result.text, 'OK');
    const request = requests.filter(item => item.path.endsWith('/chat/completions')).at(-1);
    assert.ok(request);
    assert.equal(request.authorization, 'Bearer ' + fakeKey);
    assert.equal(request.body[field], TOKEN_LIMIT);
    assert.equal(request.body[field === 'max_tokens' ? 'max_completion_tokens' : 'max_tokens'], undefined);
    assert.equal(request.body.model, 'offline-model');
  }

  await manager.stop();
  managerStopped = true;
});
