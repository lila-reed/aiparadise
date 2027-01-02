import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getAgentManager, initializeAgentManager } from '../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import { modelCandidates, resolveCandidateKey } from '../../lilanode/server/scripts/model_access/model_routes.js';
import { getSuperGrok, SUPERGROK_DEFAULT_MODEL } from '../../lilanode/server/scripts/model_access/supergrok.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';

const API = 'xai-grok';
const MODEL = SUPERGROK_DEFAULT_MODEL;
const CHAT = 'https://api.x.ai/v1/chat/completions';
const RESPONSES = 'https://api.x.ai/v1/responses';
const SECRET = /oauth-secret|refresh-secret|ordinary-key/;

/** 第一轮请求工具，第二轮回复。模型服务完全由内存流模拟，CLI 只接触回环转发器。 */
function modelStream(codex: boolean, final: boolean) {
  let stream = '';
  if (!codex) {
    const delta = final ? { role: 'assistant', content: 'OK' } : {
      role: 'assistant', tool_calls: [{ id: 'call_check', index: 0, type: 'function', function: { name: 'check', arguments: '{}' } }],
    };
    for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: final ? 'stop' : 'tool_calls' }]) {
      stream += 'data: ' + JSON.stringify({ id: 'chatcmpl_offline', object: 'chat.completion.chunk', choices: [choice] }) + '\n\n';
    }
    stream += 'data: [DONE]\n\n';
  } else {
    const text = JSON.stringify({ next: final ? 'final' : 'check', params: {}, reply: final ? 'OK' : '' });
    const item = { type: 'message', role: 'assistant', id: 'msg_offline', status: 'completed', content: [{ type: 'output_text', text }] };
    const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
    for (const event of [
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp_offline', status: 'completed', output: [item], usage } },
    ]) stream += 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n';
  }
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

test('SuperGrok 在 Mastra 与 Codex 逐步授权，工具、凭据和计费来源隔离', { timeout: 45_000 }, async t => {
  initializeSqliteManager(':memory:');
  const db = getSqliteManager();
  const ai = db.createUser('grok-runtime', EUserRole.AIAgent);
  const catalog = await LLMConfig.load();
  const provider = catalog.getProvider(API).definition;
  // 普通连接支持自定义网关，该网关不能接收订阅令牌。
  provider.client_urls = { completions: 'https://gateway.invalid/chat/completions', responses: 'https://gateway.invalid/responses', anthropic: '' };
  const apiRoute = { provider: API, model: MODEL };
  const keyId = db.models.addKey(API, 'ordinary-key');
  const requests: Array<{ url: string; auth: string | null; body: Record<string, any> }> = [];
  let rotation = 0;
  let gameStep = false;
  t.mock.method(globalThis, 'fetch', async (url: string | URL, init: RequestInit) => {
    if (String(url) === 'https://auth.x.ai/oauth2/token') {
      const form = new URLSearchParams(String(init.body));
      assert.equal(form.get('grant_type'), 'refresh_token');
      assert.equal(form.get('refresh_token'), 'refresh-secret-' + rotation);
      rotation++;
      return Response.json({ access_token: 'oauth-secret-' + rotation, refresh_token: 'refresh-secret-' + rotation, expires_in: 3600 });
    }
    const auth = new Headers(init.headers).get('authorization');
    const body = JSON.parse(String(init.body));
    requests.push({ url: String(url), auth, body });
    return modelStream(String(url) === RESPONSES, gameStep || requests.length === 2);
  });
  const route = { provider: getSuperGrok().connect({ name: '测试' }, {
    accessToken: 'oauth-secret-0', refreshToken: 'refresh-secret-0', expiresAt: Date.now() + 3_600_000,
  }), model: MODEL };
  assert.throws(() => new LLMConfig([{ ...provider, id: route.provider }]), /保留前缀/);
  await initializeAgentManager({ storageDirectory: ':memory:', llmConfig: catalog });
  const manager = getAgentManager();
  t.after(async () => { await manager.stop(); db.close(); });

  db.models.setRoutes(ai.id, [apiRoute, route]);
  for (const backend of ['chat', 'mastra', 'codex'] as const) {
    assert.deepEqual(modelCandidates(catalog, ai.id, backend), [{ ...apiRoute, keyId }, route]);
  }
  db.models.setRoutes(ai.id, [route, apiRoute]);
  const schema = { type: 'object', properties: {}, additionalProperties: false };
  for (const runtime of ['mastra', 'codex'] as const) {
    const before = rotation;
    const candidates = manager.candidates(ai.id, runtime);
    assert.deepEqual(candidates, [route]);
    assert.throws(() => resolveCandidateKey(candidates[0]));
    assert.throws(() => manager.createRuntime({ ...route, runtime, aiUserId: ai.id, keyId }));
    const profile = manager.profile(ai.id, runtime, candidates[0]);
    assert.equal(profile.codexAccount, undefined);
    const game = manager.getGameAgentInput('snake01', { ...profile, id: 'grok-test', name: 'Grok' }, 'standard');
    assert.doesNotMatch(JSON.stringify(game), SECRET);
    assert.throws(() => manager.createGameSession({ ...game, codexAccount: { id: 'wrong', name: 'wrong' } }, {}), /不接受/);
    const agent = manager.createRuntime(profile);
    assert.equal(agent.webSearch, undefined);
    const tools = { check: { handler: 'check', description: '本地检查', inputSchema: schema, outputSchema: schema } };
    let calls = 0;
    const session = await agent.createSession({ id: 'grok-tool', name: '测试', instructions: '先检查，再回复。', maxSteps: 2, tools },
      { handlers: { check: () => {
        calls++;
        // 模拟同一 Agent 的两个模型步骤之间令牌过期，要求下一步重新读取并轮换。
        const row = db.models.readOAuthSubscription(route.provider)!;
        const tokens = JSON.parse(row.credential!);
        db.models.updateOAuthSubscription(route.provider, row.revision, JSON.stringify({ ...tokens, expiresAt: 1 }));
        return {};
      } } });
    requests.length = 0;
    const result = await session.generate('开始', { abortSignal: AbortSignal.timeout(20_000) });
    assert.equal(result.text, 'OK');
    assert.equal(calls, 1);
    assert.equal(requests.length, 2);
    assert.equal(rotation, before + 1);
    for (const [step, request] of requests.entries()) {
      assert.equal(request.url, runtime === 'codex' ? RESPONSES : CHAT);
      assert.equal(request.auth, 'Bearer oauth-secret-' + (before + step));
      assert.equal(request.body.model, MODEL);
      assert.equal(request.body.stream, true);
      assert.doesNotMatch(JSON.stringify(request.body), SECRET);
      if (runtime === 'codex') {
        assert.equal(request.body.store, false);
        assert.match(request.body.input[0].content, /先检查，再回复/);
        assert.doesNotMatch(JSON.stringify(request.body), /environment_context|skills_instructions|client_metadata|prompt_cache_key|reasoning.encrypted_content/);
        assert.match(request.body.input.at(-1).content[0].text, request === requests[0] ? /开始/ : /"toolName":"check"/);
        // SuperGrok 的宿主决策请求不发送 CLI 工具或空工具选择参数。
        assert.equal(Object.hasOwn(request.body, 'tools'), false);
        assert.equal(Object.hasOwn(request.body, 'tool_choice'), false);
        assert.equal(request.body.text.format.type, 'json_schema');
      } else assert.equal(request.body.tools[0].function.name, 'check');
    }
    // 走实际游戏会话的配置、工具和预算装配，不能因无普通服务商条目而回落到 API。
    gameStep = true;
    requests.length = 0;
    const handlers = Object.fromEntries(Object.values(game.tools).map(tool => [tool.handler, () => assert.fail('无需执行游戏工具')]));
    const seat = await manager.createGameSession({
      ...game, defaultOptions: { ...game.defaultOptions, modelSettings: { maxOutputTokens: 512 } },
    }, { handlers });
    const turn = await seat.generate('直接回复 OK', { abortSignal: AbortSignal.timeout(20_000) });
    assert.equal(turn.text, 'OK');
    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.equal(request.url, runtime === 'codex' ? RESPONSES : CHAT);
    assert.equal(request.auth, 'Bearer oauth-secret-' + rotation);
    assert.equal(request.body[runtime === 'codex' ? 'max_output_tokens' : 'max_completion_tokens'], 512);
    assert.equal(request.body.max_tokens, undefined);
    assert.doesNotMatch(JSON.stringify(request.body), SECRET);
    gameStep = false;
  }
  const revision = db.models.readOAuthSubscription(route.provider)!.revision;
  db.models.updateOAuthSubscription(route.provider, revision, null);
  for (const backend of ['chat', 'mastra', 'codex'] as const) assert.deepEqual(modelCandidates(catalog, ai.id, backend), []);
});
