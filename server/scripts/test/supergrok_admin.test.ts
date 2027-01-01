import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text as readText } from 'node:stream/consumers';
import { test } from 'node:test';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import { modelCandidates } from '../../lilanode/server/scripts/model_access/model_routes.js';
import { SuperGrok, SUPERGROK_DEFAULT_MODEL } from '../../lilanode/server/scripts/model_access/supergrok.js';
import { XaiOAuth } from '../../lilanode/server/scripts/model_access/xai_oauth.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { MODEL_ADMIN } from '../../resources/scripts/common/model_admin_protocol.js';
import { LLM_CHAT_API } from '../../resources/scripts/common/llm_chat_protocol.js';
import { LLMChatService } from '../features/llm_chat/llm_chat.js';
import { ModelAdmin } from '../features/model_admin/model_admin.js';
import { ModelProbe } from '../features/model_admin/model_probe.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { initializeUploadManager } from '../utility/upload_manager.js';

const SECRETS = /private-device|private-refresh|private-access|private-key|private-team|private-id/;
const DEVICE = 'https://accounts.x.ai/oauth2/device';

test('管理员设备登录、绑定、探测、聊天、重新授权与删除只使用指定的 SuperGrok 订阅', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'grok-admin-'));
  const filePath = join(directory, 'probes.json');
  initializeSqliteManager(':memory:');
  initializeUploadManager(directory);
  initializeLoginManager();
  const db = getSqliteManager();
  const ai = db.createUser('ai', EUserRole.AIAgent);
  const session = (name: string, role: EUserRole) => {
    const token = randomUUID();
    db.createLoginSession(token, db.createUser(name, role).id);
    return token;
  };
  const admin = session('grok-admin', EUserRole.SuperAdministrator);
  const other = session('grok-other', EUserRole.SuperAdministrator);
  const ordinary = session('grok-user', EUserRole.OrdinaryUser);
  const keyId = db.models.addKey('xai-grok', 'private-key');
  const catalog = await LLMConfig.load();
  const calls: Array<{ url: string; auth: string | null; data: Record<string, any> }> = [];
  let status = 200;
  let allow = Promise.withResolvers<void>();
  let revoked = 0;
  let cancelled = 0;
  const queries: string[] = [];
  // 拦截全部外部请求。测试站点本身只监听回环地址。
  const upstream: typeof fetch = async (input, init) => {
    const url = String(input);
    if (init?.method === 'GET') {
      queries.push(url);
      const auth = new Headers(init.headers).get('authorization');
      if (url === 'https://api.x.ai/v1/models' && auth === 'Bearer private-key') {
        return Response.json({ data: [{ id: 'grok-api-only', owner: 'private-team' }] });
      }
      if (url === 'https://cli-chat-proxy.grok.com/v1/models' && auth === 'Bearer private-access') {
        assert.equal(new Headers(init.headers).get('x-xai-token-auth'), 'xai-grok-cli');
        assert.equal(init.redirect, 'error');
        return Response.json({ data: [{ id: 'grok-sub-only' }, { id: 'other' }, { id: 'grok-sub-only' }] });
      }
      if (url === 'https://api.deepseek.com/models' && auth === 'Bearer private-key-selected') {
        return Response.json({ data: [{ id: 'discovered' }] });
      }
      if (url === 'https://api.deepseek.com/user/balance' && auth === 'Bearer private-key-selected') {
        return Response.json({ balance_infos: [{ total_balance: '0.52', currency: 'CNY' }] });
      }
      if (url === 'https://cli-chat-proxy.grok.com/v1/billing?format=credits' && auth === 'Bearer private-access') {
        return Response.json({ config: { creditUsagePercent: 50, userId: 'private-id' } }, { status });
      }
      return Response.json({ error: 'private-team' }, { status: 403 });
    }
    if (url === 'https://auth.x.ai/oauth2/device/code') {
      return Response.json({ verification_uri: DEVICE, user_code: 'TEST-CODE', device_code: 'private-device', expires_in: 1800 });
    }
    if (url === 'https://auth.x.ai/oauth2/token') {
      if (String(init?.body).includes('grant_type=refresh_token')) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ access_token: 'private-access', refresh_token: 'private-refresh', id_token: 'private-id', expires_in: 3600 });
    }
    if (url === 'https://auth.x.ai/oauth2/revoke') {
      revoked++;
      return new Response(null, { status: 200 });
    }
    calls.push({ url, auth: new Headers(init?.headers).get('authorization'), data: JSON.parse(String(init?.body)) });
    return status === 200 ? Response.json({ choices: [{ message: { content: 'OK' } }] })
      : Response.json({ error: 'private-team' }, { status });
  };
  t.mock.method(globalThis, 'fetch', upstream);
  const oauth = new XaiOAuth({ fetch: upstream, sleep: async (_, signal) => {
    signal.addEventListener('abort', () => { cancelled++; }, { once: true });
    await allow.promise;
  } });
  const grok = new SuperGrok(db.models, oauth, upstream);
  const probe = new ModelProbe(catalog, { filePath, grok });
  const management = new ModelAdmin(catalog, undefined, async () => true, probe, undefined, grok, async id => {
    queries.push(id);
    return [{ label: '5 小时额度', remaining: 80, unit: '%', resetsAt: 2_000_000_000_000 }];
  }, async id => {
    queries.push(id);
    return ['codex-discovered'];
  });
  const chat = new LLMChatService(catalog, db.llmChat, async () => assert.fail('不能用 Grok 登录 Codex'));
  let origin = '';
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, origin);
    const service = url.pathname.startsWith(LLM_CHAT_API.root) ? chat : management;
    const response = await service.handle(req, url);
    res.writeHead(response.statusCode, response.headers).end(response.body);
  });
  t.after(async () => {
    management.stop();
    allow.resolve();
    await new Promise<void>(done => server.close(() => done()));
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  origin = 'http://127.0.0.1:' + address.port;
  async function request(path: string, method = 'GET', body?: object, expected = 200, token = admin) {
    // 本机测试服务器的随机端口可能不在 Fetch 的允许范围。用原生 HTTP 保持与模拟上游完全隔离。
    const url = origin + (path.startsWith(LLM_CHAT_API.root) ? path : MODEL_ADMIN.root + path);
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const req = httpRequest(url, {
        method, headers: { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' },
      }, resolve);
      req.once('error', reject);
      req.end(body && JSON.stringify(body));
    });
    const text = await readText(response);
    assert.equal(response.statusCode, expected, path);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.doesNotMatch(text, SECRETS);
    return JSON.parse(text);
  }

  const login = { provider: 'supergrok', name: '订阅账户' };
  await request('/devices', 'POST', login, 403, ordinary);
  await request('/devices', 'POST', { ...login, apiKey: 'private-key' }, 400);
  const start = async (body: object) => '/devices/' + (await request('/devices', 'POST', body, 202)).task;
  const cancelledPath = await start(login);
  await request(cancelledPath, 'DELETE', undefined, 404, other);
  await request(cancelledPath, 'DELETE');
  assert.equal(cancelled, 1);
  allow.resolve();
  allow = Promise.withResolvers<void>();
  const path = await start(login);
  await request('/devices', 'POST', login, 409);
  await request(path, 'GET', undefined, 404, other);
  const waiting = await request(path);
  assert.equal(waiting.state, 'waiting');
  assert.equal(waiting.url, DEVICE);
  assert.equal(waiting.code, 'TEST-CODE');
  assert.deepEqual(grok.list(), []);
  allow.resolve();
  await request(path, 'GET', undefined, 404, other);
  assert.deepEqual(grok.list(), []);
  assert.deepEqual(await request(path), { state: 'success' });
  await request(path, 'GET', undefined, 404);
  const [account] = grok.list();
  const { provider } = account;
  const route = { provider, model: SUPERGROK_DEFAULT_MODEL };
  const paid = { provider: 'xai-grok', model: route.model };
  const directoryData = await request('');
  assert.deepEqual(directoryData.providers.find((item: {id: string}) => item.id === provider),
    { id: provider, kind: 'supergrok', name: login.name, available: true, subscription: true, defaultModel: route.model });
  assert.deepEqual(directoryData.keys.map((key: {id: number}) => key.id), [keyId]);
  assert.equal(db.models.listSubscriptions().length, 0);
  assert.equal(directoryData.providers.find((row: { id: string }) => row.id === paid.provider).balance.kind, 'dashboard');
  assert.deepEqual(directoryData.providers.find((row: { id: string }) => row.id === 'deepseek').balance, { kind: 'balance' });
  const direct = { provider: 'deepseek', keyId: db.models.addKey('deepseek', 'private-key-first') };
  const selected = { provider: 'deepseek', keyId: db.models.addKey('deepseek', 'private-key-selected') };
  await request('/balance', 'POST', selected, 403, ordinary);
  await request('/balance', 'POST', { ...selected, url: 'https://example.org' }, 400);
  await request('/balance', 'POST', { provider: paid.provider, keyId }, 400);
  await request('/balance', 'POST', { provider: 'deepseek', keyId }, 404);
  await request('/balance', 'POST', { provider, keyId }, 400);
  await request('/balance', 'POST', { provider: 'codex:unknown' }, 404);
  assert.equal(queries.length, 0);
  assert.deepEqual((await request('/balance', 'POST', selected)).items, [{ label: '可用余额', remaining: 0.52, unit: 'CNY' }]);
  await request('/balance', 'POST', direct, 502);
  assert.equal((await request('/balance', 'POST', { provider })).items[0].remaining, 50);
  status = 429;
  await request('/balance', 'POST', { provider }, 502);
  status = 200;
  const codexId = randomUUID();
  db.models.addSubscription(codexId, '测试 Codex');
  assert.equal((await request('/balance', 'POST', { provider: 'codex:' + codexId })).items[0].remaining, 80);
  assert.equal(queries.at(-1), codexId);
  assert.equal(queries.length, 5);
  const listPath = '/' + MODEL_ADMIN.modelList;
  await request(listPath, 'POST', selected, 403, ordinary);
  await request(listPath, 'POST', { ...selected, url: 'https://example.org' }, 400);
  await request(listPath, 'POST', { provider: 'deepseek', keyId }, 404);
  await request(listPath, 'POST', { provider, keyId }, 400);
  await request(listPath, 'POST', { provider: 'codex:unknown' }, 404);
  assert.equal(queries.length, 5);
  await request(listPath, 'POST', direct, 502);
  assert.deepEqual(await request(listPath, 'POST', selected), { models: ['discovered'] });
  assert.deepEqual(await request(listPath, 'POST', { provider: paid.provider, keyId }), { models: ['grok-api-only'] });
  assert.deepEqual(await request(listPath, 'POST', { provider }), { models: ['grok-sub-only'] });
  assert.deepEqual(await request(listPath, 'POST', { provider: 'codex:' + codexId }), { models: ['codex-discovered'] });
  assert.equal(queries.at(-1), codexId);
  assert.equal(queries.length, 10);
  assert.equal(calls.length, 0);
  await request('/keys', 'POST', { provider, apiKey: 'private-key' }, 400);
  await request('/probe', 'POST', { ...route, keyId }, 400);
  assert.equal((await request('/probe', 'POST', route)).ok, true);
  assert.equal(calls.at(-1)?.data.max_completion_tokens, 8);
  const user = '/users/' + ai.id;
  const profile = await request(user);
  const apiProvider = profile.providers.find((entry: {id: string}) => entry.id === selected.provider);
  assert.deepEqual(apiProvider.keyIds, [direct.keyId, selected.keyId]);
  assert.equal(profile.providers.some((entry: {subscription: boolean; keyIds?: number[]}) => entry.subscription && entry.keyIds), false);
  assert.equal(queries.length, 10);
  const custom = { provider: 'xai-grok', model: 'unlisted-custom-model' };
  await request(user, 'PUT', { routes: [custom] });
  for (const runtime of ['chat', 'mastra', 'codex'] as const) {
    assert.deepEqual(modelCandidates(catalog, ai.id, runtime), [{ ...custom, keyId }]);
  }
  assert.equal(queries.length, 10);
  await request(user, 'PUT', { routes: [{ provider, model: 'default' }] }, 400);
  await request(user, 'PUT', { routes: [{ ...route, provider: 'supergrok:missing' }] }, 400);
  await request(user, 'PUT', { routes: [route, paid] });
  const chatRequest = (path = '', body?: object, expected = 200) =>
    request(LLM_CHAT_API.root + path, body ? 'POST' : 'GET', body, expected, ordinary);
  const directoryResult = await chatRequest();
  assert.equal(directoryResult.aiUsers[0].available, true);
  assert.equal(directoryResult.aiUsers[0].supportsCodexSearch, undefined);
  const settings = { aiUserId: ai.id, prompt: '测试指令', maxOutputTokens: 42 };
  const chatPath = '/' + (await chatRequest('', { settings })).chat.id;
  const send = { action: 'send', parentId: null, content: '测试问题', settings };
  const reply = (await chatRequest(chatPath, send)).chat.messages.at(-1);
  assert.equal(reply.provider, provider);
  assert.equal(reply.content, 'OK');
  assert.equal(calls.at(-1)?.data.max_completion_tokens, 42);
  status = 429;
  await chatRequest(chatPath, send, 502);
  assert.equal(calls.length, 3, '限额失败不转向绑定在后面的普通 API');
  assert.ok(calls.every(call => call.auth === 'Bearer private-access' && call.url === 'https://api.x.ai/v1/chat/completions'));
  status = 401;
  assert.equal((await request('/probe', 'POST', route)).ok, false);
  assert.equal(grok.list()[0].available, false);
  assert.doesNotMatch(readFileSync(filePath, 'utf8'), SECRETS);
  await request(user, 'PUT', { routes: [{ ...route, model: 'grok-4.6' }] }, 409);
  const reconnect = await start({ provider: 'supergrok', reconnect: provider });
  assert.equal((await request(reconnect)).state, 'success');
  assert.deepEqual(db.models.listRoutes(ai.id), [route, paid]);
  assert.equal(grok.list()[0].available, true);
  assert.deepEqual(await request('/subscriptions/' + encodeURIComponent(provider), 'DELETE'), { deleted: true, loggedOut: true });
  assert.equal(revoked, 1);
  assert.deepEqual(db.models.listRoutes(ai.id), [paid]);
  assert.equal(db.models.readKey('xai-grok', keyId), 'private-key');
  const last = await start(login);
  db.deleteLoginSession(admin);
  await request(last, 'GET', undefined, 401);
  await request(last, 'GET', undefined, 404, other);
  assert.deepEqual(grok.list(), []);
  management.stop();
  assert.equal(revoked, 2, '停机时应撤销授权成功但管理员无法确认的凭据');
  await request(last, 'GET', undefined, 404, other);
  assert.deepEqual(grok.list(), []);
});
