import assert from 'node:assert/strict';
import { modelCandidates } from '../../lilanode/server/scripts/model_access/model_routes.js';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MODEL_ADMIN } from '../../resources/scripts/common/model_admin_protocol.js';
import { DeviceLoginManager, type DeviceLoginStatus } from '../../lilanode/server/scripts/agent_tools/codex/device_login.js';
import { LLMConfig, type LLMProviderDefinition } from '../../lilanode/server/scripts/llm_apis/config.js';
import { ModelAdmin } from '../features/model_admin/model_admin.js';
import { glmSearch } from '../../lilanode/server/scripts/agent_tools/search/glm.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { initializeUploadManager } from '../utility/upload_manager.js';

const TEST = {
  host: '127.0.0.1',
  port: 0,
  provider: 'offline-provider',
  model: 'model-zeta',
  secondModel: 'model-alpha',
  apiKey: 'offline-secret-key',
} as const;

/** 离线设备登录任务的所有者、隔离目录及模拟状态。 */
interface FakeDeviceTask {
  /** 发起任务的管理员用户编号。 */
  adminId: number;
  /** 随机隔离目录编号。 */
  accountId: string;
  /** 对外可查询的登录状态。 */
  status: DeviceLoginStatus;
}

/** 不启动 CLI、不访问真实账号目录的设备管理器替身。 */
class FakeDeviceManager {
  /** 按任务编号保存的离线设备登录任务。 */
  private readonly tasks = new Map<string, FakeDeviceTask>();
  /** 最近创建的任务编号，供测试完成授权。 */
  public latestTaskId = '';
  /** 最近创建的临时订阅编号。 */
  public latestAccountId = '';

  /** 登记一个等待授权的离线设备任务。 */
  public start(adminId: number, accountId: string): string {
    const taskId = `offline-task-${randomUUID()}`;
    this.latestTaskId = taskId;
    this.latestAccountId = accountId;
    this.tasks.set(taskId, { adminId, accountId, status: { state: 'starting' } });
    return taskId;
  }

  /** 只允许创建任务的管理员读取状态。 */
  public status(adminId: number, taskId: string): DeviceLoginStatus | undefined {
    const task = this.tasks.get(taskId);
    return task?.adminId === adminId ? { ...task.status } : undefined;
  }

  /** 只允许创建任务的管理员取消任务。 */
  public cancel(adminId: number, taskId: string): boolean {
    const task = this.tasks.get(taskId);
    if (!task || task.adminId !== adminId) return false;
    task.status = { state: 'failed' };
    return true;
  }

  /** 停止模拟设备管理器。 */
  public stop(): void {
    this.tasks.clear();
  }

  /** 将任务标记为设备授权成功。 */
  public complete(taskId: string): void {
    const task = this.tasks.get(taskId);
    assert.ok(task);
    task.status = { state: 'success' };
  }
}

/** 创建仅供本测试的服务商目录，不依赖外部配置或联网服务。 */
function createCatalog(): LLMConfig {
  const provider: LLMProviderDefinition = {
    id: TEST.provider,
    name: 'Offline provider',
    base_url: 'http://127.0.0.1/offline',
    default_model: TEST.model,
    client_urls: { completions: 'http://127.0.0.1/offline/chat/completions', responses: '', anthropic: '' },
    client_config: { completions: { headers: {}, default_request: {} }, responses: { headers: {}, default_request: {} }, anthropic: { headers: {}, default_request: {} } },
  };
  return new LLMConfig([provider]);
}

test('ModelAdmin enforces admin, origin and ownership while managing keys, routes and confirmed subscriptions', async () => {
  const uploadDirectory = mkdtempSync(join(tmpdir(), 'aiparadise-model-admin-'));
  initializeSqliteManager(':memory:');
  initializeUploadManager(uploadDirectory);
  initializeLoginManager();
  const sqlite = getSqliteManager();
  const adminOne = sqlite.createUser(`model-admin-one-${randomUUID()}`, EUserRole.SuperAdministrator);
  const adminTwo = sqlite.createUser(`model-admin-two-${randomUUID()}`, EUserRole.SuperAdministrator);
  const ordinaryUser = sqlite.createUser(`model-admin-user-${randomUUID()}`, EUserRole.OrdinaryUser);
  const aiUser = sqlite.createUser(`model-admin-ai-${randomUUID()}`, EUserRole.AIAgent, { nickname: 'Offline AI', avatarPath: '/image/ai/offline.png' });
  const tokens = {
    adminOne: randomUUID(),
    adminTwo: randomUUID(),
    ordinary: randomUUID(),
  };
  sqlite.createLoginSession(tokens.adminOne, adminOne.id);
  sqlite.createLoginSession(tokens.adminTwo, adminTwo.id);
  sqlite.createLoginSession(tokens.ordinary, ordinaryUser.id);

  const devices = new FakeDeviceManager();
  const catalog = createCatalog();
  let loggedIn = true;
  const service = new ModelAdmin(catalog, devices as unknown as DeviceLoginManager, async id => id !== 'personal' || loggedIn);
  let origin = '';
  const server = createServer(async (request, response) => {
    const result = await service.handle(request, new URL(request.url ?? '/', origin));
    response.writeHead(result.statusCode, result.headers).end(result.body);
  });

  try {
    await once(server.listen(TEST.port, TEST.host), 'listening');
    origin = `http://${TEST.host}:${(server.address() as AddressInfo).port}`;
    /** 向本地 HTTP 服务发送请求并附带指定的登录会话与来源。 */
    const request = async (path = '', options: {
      method?: string;
      token?: string;
      body?: object;
      origin?: string;
    } = {}) => fetch(origin + MODEL_ADMIN.root + path, {
      method: options.method ?? 'GET',
      headers: {
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.origin ? { Origin: options.origin } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    /** 解码 HTTP 响应中的 JSON 对象。 */
    const json = async (response: Response): Promise<Record<string, any>> => response.json();
    const adminHeaders = { token: tokens.adminOne, origin };

    assert.equal((await request('', { origin })).status, 401, 'unauthenticated requests are rejected');
    assert.equal((await request('', { token: tokens.ordinary, origin })).status, 403, 'ordinary users are rejected');
    assert.equal((await request('', { ...adminHeaders, origin: 'http://attacker.invalid' })).status, 403, 'cross-origin requests are rejected');

    const defaults = {maxCalls:2,engine:'search_std',recency:'noLimit',domain:'',intent:false,codexCount:5,codexContextSize:'medium'};
    const searchPath = '/search';
    const initialSearchSettings = await json(await request(searchPath, adminHeaders));
    assert.deepEqual(initialSearchSettings, { ...defaults, provider: 'codex', cached: true, hasKey: false, count: 5 });
    const configOnly = await request(searchPath, { method: 'PUT', ...adminHeaders, body: { provider: 'glm', cached: false, count: 9 } });
    assert.equal(configOnly.status, 200, 'search settings can be saved without a key');
    assert.deepEqual(await json(configOnly), { ...defaults, provider: 'glm', cached: false, hasKey: false, count: 9 });
    const savedSearchKey = 'search-secret-do-not-return';
    const withKey = await request(searchPath, { method: 'PUT', ...adminHeaders, body: { provider: 'glm', cached: true, count: 4, apiKey: savedSearchKey } });
    assert.deepEqual(await json(withKey), { ...defaults, provider: 'glm', cached: true, hasKey: true, count: 4 });
    assert.equal(JSON.stringify(await json(await request(searchPath, adminHeaders))).includes(savedSearchKey), false, 'search settings never reveal stored API keys');
    const publicKeys = (await json(await request('', adminHeaders))).keys as Array<{ provider: string }>;
    assert.equal(publicKeys.some(key => key.provider.startsWith('internal:')), false, 'internal encrypted search records stay out of the model-key listing');
    const protectedSearchKeyId = sqlite.models.keyIds('internal:glm-search-key')[0];
    assert.equal((await request(`/${MODEL_ADMIN.keys}/${protectedSearchKeyId}`, { method: 'DELETE', ...adminHeaders })).status, 404, 'search keys cannot be deleted through the model-key endpoint');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input, init) => {
      assert.equal(input, 'https://open.bigmodel.cn/api/paas/v4/web_search');
      assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${savedSearchKey}`);
      const payload = JSON.parse(String(init?.body));
      assert.equal(payload.count, 4);
      assert.equal(payload.search_query, 'offline mapping check');
      assert.equal(init?.redirect, 'error');
      return new Response(JSON.stringify({ search_result: [{ title: 'Offline result', link: 'https://example.test/', content: '摘要' }] }), { status: 200 });
    }) as typeof fetch;
    try {
      assert.deepEqual(await glmSearch('offline mapping check', new AbortController().signal), [
        { title: 'Offline result', url: 'https://example.test/', content: '摘要' },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
    const extra={provider:'glm',cached:true,count:20,maxCalls:3,engine:'search_pro_sogou',domain:'example.com',recency:'oneWeek',intent:true,codexCount:4,codexContextSize:'high'};
    assert.equal((await request(searchPath,{method:'PUT',...adminHeaders,body:extra})).status,200);
    assert.deepEqual(await json(await request(searchPath,adminHeaders)),{...extra,hasKey:true});
    for(const body of [{...extra,codexContextSize:'invalid'},{...extra,count:13},{...extra,maxCalls:0},{...extra,domain:'https://example.com'}])
      assert.equal((await request(searchPath,{method:'PUT',...adminHeaders,body})).status,400);
    globalThis.fetch = (async (input, init) => {
      if (!String(input).includes('open.bigmodel.cn')) return originalFetch(input,init);
      const body=JSON.parse(String(init?.body));
      assert.equal(body.search_engine,'search_pro_sogou');
      assert.equal(body.search_domain_filter,'example.com');
      assert.equal(body.search_recency_filter,'oneWeek');
      assert.equal(body.search_intent,true);
      assert.equal(body.count,undefined);
      return Response.json({search_result:[{title:'Test',content:'Example',link:'https://example.com/'}]});
    }) as typeof fetch;
    try {
      const probe=await json(await request('/search/probe',{method:'POST',...adminHeaders,body:{provider:'glm'}}));
      assert.equal(probe.ok,true);
      assert.deepEqual((await json(await request('/search/probe',adminHeaders))).probes,[probe]);
    } finally { globalThis.fetch=originalFetch; }
    const clearSearchKey = await request(searchPath, { method: 'PUT', ...adminHeaders, body: { provider: 'off', cached: true, count: 5, clearKey: true } });
    assert.deepEqual(await json(clearSearchKey), { ...defaults, provider: 'off', cached: true, hasKey: false, count: 5 });
    await assert.rejects(glmSearch('offline check', new AbortController().signal), /尚未配置 API Key/, 'GLM request fails locally when no key is configured');
    assert.equal((await request(searchPath, { method: 'PUT', ...adminHeaders, body: { provider: 'glm', cached: true, count: 51 } })).status, 400, 'search result count is range checked');

    // 旧版关闭状态也可能保留已保存的密钥，迁移时不能丢失或自动启用。
    const legacySecret = 'offline-migration-secret';
    assert.equal((await request(searchPath, { method: 'PUT', ...adminHeaders,
      body: { provider: 'off', cached: true, count: 6, apiKey: legacySecret } })).status, 200);
    const originalEntries = (await json(await request('/search/entries', adminHeaders))).entries;
    const legacy = originalEntries.find((item: { settings: { provider: string } }) => item.settings.provider === 'glm');
    assert.equal(legacy.settings.hasKey, true);
    assert.equal(legacy.settings.count, 6);
    const entrySettings = (count: number) => ({ provider: 'glm', cached: true, count });
    const createSearchEntry = async (name: string, count: number, apiKey: string) => {
      const response = await request('/search/entries', {
        method: 'POST', ...adminHeaders, body: { name, settings: { ...entrySettings(count), apiKey } },
      });
      assert.equal(response.status, 201, 'search entries can be created');
      return (await json(response)).entries.at(-1);
    };
    const entryOneKey = 'offline-glm-entry-one-secret';
    const entryTwoKey = 'offline-glm-entry-two-secret';
    const entryOne = await createSearchEntry('GLM One', 3, entryOneKey);
    const entryTwo = await createSearchEntry('GLM Two', 8, entryTwoKey);
    assert.notEqual(entryOne.id, entryTwo.id, 'each search entry has its own id');
    assert.deepEqual(entryOne.settings, { ...defaults, ...entrySettings(3), hasKey: true });
    assert.deepEqual(entryTwo.settings, { ...defaults, ...entrySettings(8), hasKey: true });
    const entriesListing = await json(await request('/search/entries', adminHeaders));
    assert.deepEqual(entriesListing.entries.slice(-2).map((entry: Record<string, any>) => entry.id), [entryOne.id, entryTwo.id]);
    assert.equal(entriesListing.activeId, null);
    assert.equal(JSON.stringify(entriesListing).includes(legacySecret), false);
    assert.equal(sqlite.models.keyIds('internal:glm-search-key').length, 0);
    const encryptedEntriesId = sqlite.models.keyIds('internal:search-entries')[0];
    assert.equal((await request('/keys/' + encryptedEntriesId, { method: 'DELETE', ...adminHeaders })).status, 404);
    assert.equal(JSON.stringify(entriesListing).includes(entryOneKey), false, 'entry listing never reveals API keys');
    assert.equal(JSON.stringify(entriesListing).includes(entryTwoKey), false, 'entry listing never reveals API keys');
    assert.equal((await request('/search/entries', { token: tokens.ordinary, origin })).status, 403, 'ordinary users cannot read search entries');

    const updatedEntry = await request(`/search/entries/${entryOne.id}`, {
      method: 'PUT', ...adminHeaders, body: { name: 'GLM One Updated', settings: entrySettings(4) },
    });
    assert.equal(updatedEntry.status, 200, 'entry edits retain an omitted existing key');
    assert.deepEqual((await json(updatedEntry)).entries.at(-2).settings, { ...defaults, ...entrySettings(4), hasKey: true });
    const afterUpdate = await json(await request('/search/entries', adminHeaders));
    assert.equal(afterUpdate.entries.at(-2).name, 'GLM One Updated');
    assert.equal(afterUpdate.entries.at(-2).settings.count, 4);
    assert.equal(afterUpdate.entries.at(-2).settings.hasKey, true);

    const originalFetchForEntries = globalThis.fetch;
    const observedEntryCalls: Array<{ authorization: string | null; body: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input, init) => {
      if (String(input).startsWith(origin + '/')) return originalFetchForEntries(input, init);
      assert.equal(input, 'https://open.bigmodel.cn/api/paas/v4/web_search');
      observedEntryCalls.push({
        authorization: new Headers(init?.headers).get('authorization'),
        body: JSON.parse(String(init?.body)),
      });
      return Response.json({ search_result: [{ title: 'Entry result', content: 'Offline', link: 'https://example.test/' }] });
    }) as typeof fetch;
    try {
      assert.equal((await request('/search/activate', { method: 'POST', ...adminHeaders, body: { id: legacy.id } })).status, 200);
      await glmSearch('migration query', new AbortController().signal);
      assert.equal(observedEntryCalls.at(-1)?.authorization, 'Bearer ' + legacySecret);
      assert.equal(observedEntryCalls.at(-1)?.body.count, 6);
      assert.equal((await request('/search/activate', { method: 'POST', ...adminHeaders, body: { id: entryTwo.id } })).status, 200);
      assert.deepEqual(await glmSearch('entry two query', new AbortController().signal), [
        { title: 'Entry result', url: 'https://example.test/', content: 'Offline' },
      ]);
      assert.equal(observedEntryCalls.at(-1)?.authorization, `Bearer ${entryTwoKey}`);
      assert.equal(observedEntryCalls.at(-1)?.body.count, 8, 'active entry supplies its own search parameters');
      assert.equal((await request('/search/activate', { method: 'POST', ...adminHeaders, body: { id: entryOne.id } })).status, 200);
      await glmSearch('entry one query', new AbortController().signal);
      assert.equal(observedEntryCalls.at(-1)?.authorization, `Bearer ${entryOneKey}`);
      assert.equal(observedEntryCalls.at(-1)?.body.count, 4, 'edited entry parameters remain independent');

      const probe = await json(await request('/search/probe', {
        method: 'POST', ...adminHeaders, body: { provider: 'glm', entryId: entryTwo.id },
      }));
      assert.equal(probe.ok, true, 'probe can target a selected entry');
      assert.equal(observedEntryCalls.at(-1)?.authorization, `Bearer ${entryTwoKey}`, 'probe uses the selected entry key');
      assert.equal(observedEntryCalls.at(-1)?.body.count, 8, 'probe uses selected entry parameters');
      assert.equal((await json(await request('/search/entries', adminHeaders))).activeId, entryOne.id);
      await request('/search/activate', { method: 'POST', ...adminHeaders, body: { id: entryTwo.id } });
    } finally {
      globalThis.fetch = originalFetchForEntries;
    }
    assert.equal(JSON.stringify(await json(await request('', adminHeaders))).includes(entryOneKey), false, 'model listing does not expose search entry keys');
    assert.equal(JSON.stringify(await json(await request('', adminHeaders))).includes(entryTwoKey), false, 'model listing does not expose search entry keys');

    assert.equal((await request(`/search/entries/${entryOne.id}`, { method: 'DELETE', ...adminHeaders })).status, 200);
    assert.equal((await json(await request('/search/entries', adminHeaders))).activeId, entryTwo.id, 'deleting an inactive entry preserves active selection');
    assert.equal((await request(`/search/entries/${entryTwo.id}`, { method: 'DELETE', ...adminHeaders })).status, 200);
    const entriesAfterDelete = await json(await request('/search/entries', adminHeaders));
    assert.deepEqual(entriesAfterDelete.entries, originalEntries);
    assert.equal(entriesAfterDelete.activeId, null, 'deleting the active entry clears activation');
    await assert.rejects(glmSearch('after deletion', new AbortController().signal), /尚未配置 API Key/, 'search stays off after deleting the active entry');

    const added = await request(`/${MODEL_ADMIN.keys}`, {
      method: 'POST', ...adminHeaders, body: { provider: TEST.provider, apiKey: TEST.apiKey },
    });
    assert.equal(added.status, 201);
    const keyRecord = await json(added);
    assert.equal(typeof keyRecord.id, 'number');
    assert.equal(JSON.stringify(keyRecord).includes(TEST.apiKey), false, 'key creation never echoes the secret');
    assert.equal((await request(`/${MODEL_ADMIN.keys}`, {
      method: 'POST', ...adminHeaders, body: { provider: 'forged-provider', apiKey: 'other-secret' },
    })).status, 400, 'keys cannot introduce an unconfigured provider');

    const listedByCreator = await request('', adminHeaders);
    assert.equal(listedByCreator.status, 200);
    const firstListing = await json(listedByCreator);
    assert.equal(firstListing.supportsLocalSubscriptionRemoval, true);
    assert.deepEqual(firstListing.keys, [{ id: keyRecord.id, provider: TEST.provider, createdAt: (firstListing.keys as Array<Record<string, unknown>>)[0].createdAt, adminId: adminOne.id }]);
    assert.equal(JSON.stringify(firstListing).includes(TEST.apiKey), false, 'provider listing never reveals a secret');
    const listedBySecondAdmin = await json(await request('', { token: tokens.adminTwo, origin }));
    assert.deepEqual((listedBySecondAdmin.keys as Array<Record<string, unknown>>).map(({ id, adminId }) => ({ id, adminId })), [{ id: keyRecord.id, adminId: adminOne.id }]);
    assert.equal((await request(`/${MODEL_ADMIN.keys}/${keyRecord.id}`, { method: 'PUT', ...adminHeaders, body: { apiKey: 'edited-secret' } })).status, 404, 'keys have no edit endpoint');
    assert.equal((await request(`/${MODEL_ADMIN.keys}/${keyRecord.id}`, { method: 'DELETE', ...adminHeaders })).status, 200);
    assert.deepEqual((await json(await request('', adminHeaders))).keys, []);

    const routePath = `/${MODEL_ADMIN.users}/${aiUser.id}`;
    const routes = [{ provider: TEST.provider, model: TEST.model }, { provider: TEST.provider, model: TEST.secondModel }];
    const savedRoutes = await request(routePath, { method: 'PUT', ...adminHeaders, body: { routes } });
    assert.equal(savedRoutes.status, 200);
    assert.deepEqual((await json(savedRoutes)).routes, routes);
    assert.deepEqual(sqlite.models.listRoutes(aiUser.id), routes, 'route order is stored in the database');
    assert.equal((await request(routePath, { method: 'PUT', ...adminHeaders, body: { routes: [{ provider: 'forged-provider', model: TEST.model }] } })).status, 400);
    assert.deepEqual(sqlite.models.listRoutes(aiUser.id), routes, 'rejected providers do not replace existing routes');
    assert.equal((await request(`/${MODEL_ADMIN.users}/${ordinaryUser.id}`, { method: 'PUT', ...adminHeaders, body: { routes } })).status, 404);

    const personal = { provider: 'codex:personal', model: 'gpt-6.1-terra' };
    const getPersonal = async () => (await json(await request(routePath, adminHeaders))).providers
      .find((item: { id: string }) => item.id === personal.provider);
    assert.equal((await getPersonal()).available, true);
    assert.equal((await getPersonal()).defaultModel, personal.model);
    const bind = () => request(routePath, { method: 'PUT', ...adminHeaders, body: { routes: [personal] } });
    loggedIn = false;
    assert.equal((await getPersonal()).available, false);
    assert.equal((await bind()).status, 409);
    assert.deepEqual(sqlite.models.listRoutes(aiUser.id), routes);
    loggedIn = true;
    assert.equal((await bind()).status, 200);
    assert.deepEqual(modelCandidates(catalog, aiUser.id, 'chat'), []);
    assert.deepEqual(modelCandidates(catalog, aiUser.id, 'mastra'), []);
    const [candidate] = modelCandidates(catalog, aiUser.id, 'codex');
    assert.equal(candidate.subscription?.id, 'personal');
    assert.equal(candidate.keyId, undefined);
    assert.equal((await request('/' + MODEL_ADMIN.subscriptions + '/personal', { method:'DELETE', ...adminHeaders })).status, 409);
    loggedIn = false;
    assert.equal((await bind()).status, 200, 'existing offline subscriptions may be retained');
    loggedIn = true;
    const started = await request(`/${MODEL_ADMIN.devices}`, {
      method: 'POST', ...adminHeaders, body: { name: 'Offline subscription' },
    });
    assert.equal(started.status, 202);
    const taskId = (await json(started)).task as string;
    const subscriptionId = devices.latestAccountId;
    assert.equal(sqlite.models.listSubscriptions().length, 0, 'starting device login does not create a subscription');
    assert.equal((await request(`/${MODEL_ADMIN.devices}/${taskId}`, { token: tokens.adminTwo, origin })).status, 404, 'another administrator cannot query the task');
    assert.equal((await json(await request(`/${MODEL_ADMIN.devices}/${taskId}`, adminHeaders))).state, 'starting');
    assert.equal(sqlite.models.listSubscriptions().length, 0, 'a pending login cannot be bound');

    devices.complete(taskId);
    assert.equal((await json(await request(`/${MODEL_ADMIN.devices}/${taskId}`, adminHeaders))).state, 'success');
    assert.deepEqual(sqlite.models.listSubscriptions(), [{ id: subscriptionId, name: 'Offline subscription' }], 'confirmed device login creates the subscription');

    const subscriptionRoute = { provider: `codex:${subscriptionId}`, model: 'default' };
    const bound = await request(routePath, { method: 'PUT', ...adminHeaders, body: { routes: [...routes, personal, subscriptionRoute] } });
    assert.equal(bound.status, 200, 'a confirmed subscription can be bound to an AI user');
    loggedIn = false;
    assert.equal((await request('/' + MODEL_ADMIN.subscriptions + '/personal', { method: 'DELETE', ...adminHeaders })).status, 200);
    assert.equal(await getPersonal(), undefined);
    const remaining = (await json(await request('', adminHeaders))).providers.filter((item: { subscription: boolean }) => item.subscription);
    assert.deepEqual(remaining.map((item: { id: string }) => item.id), [subscriptionRoute.provider]);
    assert.equal(remaining[0].available, true);
    loggedIn = true;
    assert.equal((await getPersonal()).available, true);
    assert.deepEqual(sqlite.models.listRoutes(aiUser.id), [...routes, subscriptionRoute]);
    const removed = await request(`/${MODEL_ADMIN.subscriptions}/${subscriptionId}`, { method: 'DELETE', ...adminHeaders });
    assert.equal(removed.status, 200);
    assert.deepEqual(await json(removed), { deleted: true, loggedOut: true });
    const repeated = await request(`/${MODEL_ADMIN.subscriptions}/${subscriptionId}`, { method: 'DELETE', ...adminHeaders });
    assert.equal(repeated.status, 200);
    assert.deepEqual(await json(repeated), { deleted: false });
    assert.deepEqual(sqlite.models.listSubscriptions(), []);
    assert.deepEqual(sqlite.models.listRoutes(aiUser.id), routes, 'deleting a subscription removes every associated route');
  } finally {
    service.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    sqlite.close();
    try { rmSync(uploadDirectory, { recursive: true, force: true }); } catch { /* 上传管理器可能保留 Windows 目录句柄。 */ }
  }
});
