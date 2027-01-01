import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { MODEL_ADMIN, VOICE_CLONE } from '../../../resources/scripts/common/model_admin_protocol.js';
import { getLoginManager, type HTTPResponse } from '../../login/login_manager.js';
import { getSqliteManager } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../../lilanode/server/scripts/sqlite/user.data.js';
import { DeviceLoginManager } from '../../../lilanode/server/scripts/agent_tools/codex/device_login.js';
import { isChatGptLoggedIn, logoutWebSubscription } from '../../../lilanode/server/scripts/agent_tools/codex/accounts.js';
import { webSubscriptions, SUBSCRIPTION_PREFIX } from '../../../lilanode/server/scripts/model_access/model_routes.js';
import { getSuperGrok, isSuperGrokModel, SUPERGROK_DEFAULT_MODEL, SUPERGROK_PREFIX } from '../../../lilanode/server/scripts/model_access/supergrok.js';
import type { LLMConfig } from '../../../lilanode/server/scripts/llm_apis/config.js';
import { readApiBalance, type BalanceItem } from '../../../lilanode/server/scripts/llm_apis/balance.js';
import { readApiModels } from '../../../lilanode/server/scripts/llm_apis/model_list.js';
import { readCodexModels } from '../../../lilanode/server/scripts/agent_tools/codex/model_list.js';
import { readCodexLimits } from '../../../lilanode/server/scripts/agent_tools/codex/rate_limits.js';
import { probeSearch, searchProbes, SEARCH_PROBES } from '../../../lilanode/server/scripts/agent_tools/search/probe.js';
import { SEARCH_ENTRIES, SEARCH_ENTRY, changeSearchEntry, searchEntries, SEARCH_SETTINGS, saveSearchSettings, searchSettings } from '../../../lilanode/server/scripts/agent_tools/search/settings.js';
import { ModelProbe, ModelProbeRequestError } from './model_probe.js';
import { subscriptionRemovals } from './subscription_removals.js';
import { SuperGrokLogin } from './supergrok_login.js';
import { SpeechAdmin, SPEECH_KEY_PROVIDERS } from './speech_admin.js';
import { ASRAdmin, ASR_INTERNAL_KEY_PROVIDER } from './asr_admin.js';

export const MODEL_ADMIN_ROOT = MODEL_ADMIN.root;
const INTERNAL_KEY_PROVIDERS = new Set([SEARCH_ENTRIES, SEARCH_PROBES, 'internal:search-settings', 'internal:glm-search-key',
  ...Object.values(SPEECH_KEY_PROVIDERS), ASR_INTERNAL_KEY_PROVIDER]);
const SPEECH_RESOURCES = new Set<string>([MODEL_ADMIN.speech, MODEL_ADMIN.speechUsers, MODEL_ADMIN.speechVoices,
  MODEL_ADMIN.speechPreview, MODEL_ADMIN.voiceDesign, MODEL_ADMIN.voiceClone]);
const BODY_LIMIT = 64 * 1024;
// 仅复刻请求需要容纳 Base64 膨胀后的音频、Data URI 头和 JSON 字段。
const CLONE_BODY_LIMIT = Math.ceil(VOICE_CLONE.maxBytes / 3) * 4 + 1024;
const DEVICE_TTL = 16 * 60_000;
const TEXT = z.string().trim().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/);
const ROUTES = z.strictObject({ routes: z.array(z.strictObject({ provider: TEXT, model: TEXT })).max(64) });
const ADD_KEY = z.strictObject({ provider: TEXT, apiKey: z.string().trim().min(1).max(8192).regex(/^[!-~]+$/) });
const ADD_ACCOUNT = z.union([
  z.strictObject({ name: TEXT.max(64) }),
  z.strictObject({ provider: z.literal(MODEL_ADMIN.superGrok), name: TEXT.max(64) }),
  z.strictObject({ provider: z.literal(MODEL_ADMIN.superGrok), reconnect: TEXT.startsWith(SUPERGROK_PREFIX) }),
]);
const PROBE = z.strictObject({ provider: TEXT, keyId: z.number().int().positive().optional(), model: TEXT });
const CONNECTION = PROBE.omit({ model: true });
const ID = /^[1-9]\d*$/;

/** 所有响应禁止缓存；禁止将原始请求、凭据或登录进程输出传给客户端。 */
function reply(statusCode: number, data: object): HTTPResponse {
  return { statusCode, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(data) };
}

/** 只读取有界的同源管理请求。 */
async function readBody(request: IncomingMessage, limit: number): Promise<unknown> {
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of request) {
    bytes += part.length;
    // 超限后只排空剩余字节，避免浏览器上传中途断开而收不到错误响应。
    if (bytes <= limit) parts.push(part);
    else parts.length = 0;
  }
  if (bytes > limit) throw new RangeError();
  return JSON.parse(Buffer.concat(parts, bytes).toString('utf8'));
}

/** 仅在管理员完成设备认证时注册订阅，临时状态不写入数据库。 */
interface PendingAccount {
  /** 专属 CLI 目录标识。 */
  id: string;
  /** 后台显示的订阅别名。 */
  name: string;
  /** 释放无后续轮询任务的计时器。 */
  timer: NodeJS.Timeout;
}

/** 网站共用的模型资源管理，所有接口仅限当前有效管理员。 */
export class ModelAdmin {
  private readonly pending = new Map<string, PendingAccount>();
  private readonly grokLogin: SuperGrokLogin;
  private readonly probes: ModelProbe;
  private readonly speech: SpeechAdmin;
  private readonly asr = new ASRAdmin();

  /** 设备管理器允许离线测试替换。 */
  constructor(private readonly catalog: LLMConfig, private readonly devices = new DeviceLoginManager(),
    private readonly checkLogin = isChatGptLoggedIn, probes?: ModelProbe, speech?: SpeechAdmin,
    private readonly grok = getSuperGrok(), private readonly codexLimits = readCodexLimits,
    private readonly codexModels = readCodexModels) {
    this.grokLogin = new SuperGrokLogin(grok);
    this.probes = probes ?? new ModelProbe(catalog, { checkLogin, grok });
    this.speech = speech ?? new SpeechAdmin();
  }

  /** 停机时终止尚未完成的设备授权。 */
  stop() {
    this.grokLogin.stop();
    this.devices.stop();
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      void logoutWebSubscription(item.id);
    }
    this.pending.clear();
  }

  /** 资料页可按添加顺序选择用于查询和测试的密钥编号。密钥内容不出服务端。 */
  private async providers(includeKeyIds = false) {
    const store = getSqliteManager().models;
    const api = this.catalog.listProviders().map(({ id, definition }) => {
      const keyIds = INTERNAL_KEY_PROVIDERS.has(id) ? [] : store.keyIds(id);
      return {
        id, name: definition.name, defaultModel: definition.default_model, subscription: false, available: !!keyIds.length,
        ...(includeKeyIds ? { keyIds } : {}),
        balance: !definition.balance ? undefined : definition.balance.method === 'dashboard'
          ? { kind: 'dashboard', url: definition.balance.url }
          : { kind: definition.balance.method === 'zai' ? 'quota' : 'balance' },
      };
    });
    const subscriptions = await Promise.all([...webSubscriptions().values()].map(async ({ id, name, configured, defaultModel }) => ({
      id: SUBSCRIPTION_PREFIX + id, name, configured, defaultModel,
      subscription: true, available: await this.checkLogin(id),
    })));
    const grok = this.grok.list().map(({ provider, name, available }) => ({
      id: provider, name, available, defaultModel: SUPERGROK_DEFAULT_MODEL,
      subscription: true, kind: MODEL_ADMIN.superGrok,
    }));
    return [...api, ...subscriptions.filter(account => !account.configured ||
      subscriptionRemovals().visible(account.id.slice(SUBSCRIPTION_PREFIX.length), account.available)), ...grok];
  }

  /** 仅查询指定连接。不选候选模型、不回退其他密钥，也不写入测试记录。 */
  private async queryConnection(resource: typeof MODEL_ADMIN.balance | typeof MODEL_ADMIN.modelList,
    { provider, keyId }: z.infer<typeof CONNECTION>): Promise<HTTPResponse> {
    const list = resource === MODEL_ADMIN.modelList;
    const invalid = () => reply(400, { error: '该连接不支持直接查询，请检查连接类型。' });
    const missing = () => reply(404, { error: '连接已移除或登录已失效，请刷新页面。' });
    const subscription = provider.startsWith(SUBSCRIPTION_PREFIX) || provider.startsWith(SUPERGROK_PREFIX);
    if (subscription !== (keyId === undefined) || INTERNAL_KEY_PROVIDERS.has(provider)) return invalid();
    try {
      let items: BalanceItem[];
      if (provider.startsWith(SUPERGROK_PREFIX)) {
        if (!this.grok.list().some(row => row.provider === provider && row.available)) return missing();
        if (list) return reply(200, { models: await this.grok.listModels(provider) });
        items = await this.grok.limits(provider);
      } else if (provider.startsWith(SUBSCRIPTION_PREFIX)) {
        const id = provider.slice(SUBSCRIPTION_PREFIX.length);
        if (!webSubscriptions().has(id) || !await this.checkLogin(id) || !webSubscriptions().has(id)) return missing();
        if (list) return reply(200, { models: await this.codexModels(id) });
        items = await this.codexLimits(id);
      } else {
        const definition = this.catalog.listProviders().find(row => row.id === provider)?.definition;
        if (!definition || keyId === undefined) return invalid();
        const key = getSqliteManager().models.readKey(provider, keyId);
        if (!key) return missing();
        if (list) return reply(200, { models: await readApiModels(definition, key) });
        if (!definition.balance || definition.balance.method === 'dashboard') return invalid();
        items = await readApiBalance(definition.balance, definition.base_url, key);
      }
      if (!items.length) return reply(502, { error: '服务商未提供可用额度。' });
      return reply(200, { items, at: Date.now() });
    } catch {
      if (list) return reply(502, { error: '无法读取模型列表，请检查连接权限或稍后重试。仍可手动填写模型名。' });
      return reply(502, { error: subscription ? '未能读取订阅额度，请检查登录状态或稍后重试。'
        : '查询失败，请检查密钥权限或前往服务商控制台查看。' });
    }
  }

  /** 处理密钥、AI 用户模型排序与设备登录。 */
  async handle(request: IncomingMessage, url: URL): Promise<HTTPResponse> {
    const login = getLoginManager();
    const principal = login.getAuthenticatedUser(request);
    if (!principal) return reply(401, { error: '请先登录管理后台' });
    if (principal.role !== EUserRole.SuperAdministrator) return reply(403, { error: '仅管理员可管理模型连接' });
    const adminId = principal.user_id;
    const { origin, host, 'sec-fetch-site': site, 'content-type': type } = request.headers;
    if (site === 'cross-site' || (origin && URL.parse(origin)?.host !== host)) return reply(403, { error: '请从本站发起请求' });
    const method = request.method;
    const path = url.pathname.slice(MODEL_ADMIN_ROOT.length);
    const [resource, id, extra, ...rest] = path.slice(1).split('/');
    const invalid = () => reply(400, { error: '请检查服务商、模型名称及请求参数' });
    const missing = () => reply(404, { error: '记录不存在或已失效' });
    if (rest.length || (extra !== undefined && !(resource === 'search' && id === 'entries' && extra))) return missing();
    const db = getSqliteManager();
    const store = db.models;
    try {
      let body: unknown;
      if (method === 'POST' || method === 'PUT') {
        if (type?.split(';')[0] !== 'application/json') return invalid();
        const cloning = method === 'POST' && resource === MODEL_ADMIN.voiceClone && id && ID.test(id);
        try { body = await readBody(request, cloning ? CLONE_BODY_LIMIT : BODY_LIMIT); }
        catch (error) {
          if (cloning && error instanceof RangeError) return reply(413, { error: '参考音频不能超过 10 MB。' });
          return invalid();
        }
        const current = login.getAuthenticatedUser(request);
        if (current?.user_id !== adminId || current.role !== EUserRole.SuperAdministrator) return reply(403, { error: '登录已失效' });
      }
      if (SPEECH_RESOURCES.has(resource)) return await this.speech.handle(method, resource, id, body, adminId);
      if (resource === MODEL_ADMIN.asr) {
        const result = this.asr.handle(method, id, body, adminId);
        return reply(result.status, result.data);
      }
      if (!path && method === 'GET') return reply(200, {
        supportsLocalSubscriptionRemoval: true,
        providers: await this.providers(),
        keys: store.listKeys().filter(key => !INTERNAL_KEY_PROVIDERS.has(key.provider)),
        probes: this.probes.list(),
      });
      const apiIds = this.catalog.listProviders().map(provider => provider.id);
      if (resource === 'search' && id === 'entries') {
        if (method === 'GET' && !extra) return reply(200, searchEntries());
        if ((method === 'POST' && !extra) || (method === 'PUT' && extra)) {
          const value = SEARCH_ENTRY.parse(body);
          const result = changeSearchEntry(adminId, { action: 'save', id: extra, value });
          return result ? reply(extra ? 200 : 201, result) : reply(400, { error: '请检查搜索条目、服务类别和 API Key。' });
        }
        if (method === 'DELETE' && extra) {
          const result = changeSearchEntry(adminId, { action: 'delete', id: extra });
          return result ? reply(200, result) : missing();
        }
        return missing();
      }
      if (resource === 'search' && id === 'activate' && method === 'POST') {
        const data = z.strictObject({ id: TEXT.nullable() }).parse(body);
        const result = changeSearchEntry(adminId, { action: 'activate', id: data.id });
        return result ? reply(200, result) : invalid();
      }
      if (resource === 'search' && id==='probe') {
        if (method==='GET') return reply(200,{probes:searchProbes()});
        if (method!=='POST') return missing();
        const data=z.strictObject({provider:z.enum(['glm','codex']),entryId:TEXT.optional(),accountId:TEXT.optional(),model:TEXT.optional()}).parse(body);
        const entry = data.entryId && searchEntries().entries.find(item => item.id === data.entryId);
        if (data.entryId && (!entry || entry.settings.provider !== data.provider)) return missing();
        const settings = entry ? { ...entry.settings, entryId: entry.id } : searchSettings();
        if (data.provider==='glm') {
          if (!settings.hasKey) return reply(400,{error:'请先保存 GLM 搜索密钥。'});
          return reply(200,await probeSearch(adminId,'glm',undefined,settings));
        }
        const {accountId,model}=data;
        if (!accountId || !model || !webSubscriptions().has(accountId) || !await this.checkLogin(accountId)) return invalid();
        return reply(200,await probeSearch(adminId,'codex',{accountId,model},settings));
      }
      if (resource === 'search' && !id) {
        if (method === 'GET') return reply(200, searchSettings());
        if (method === 'PUT') {
          if (store.keyIds(SEARCH_ENTRIES).length) return reply(409, { error: '已使用多条搜索配置，请刷新管理页面。' });
          const data = SEARCH_SETTINGS.parse(body);
          const { apiKey, clearKey, ...settings } = data;
          return reply(200, saveSearchSettings(settings, { apiKey, clearKey, adminId }));
        }
      }
      if ((resource === MODEL_ADMIN.balance || resource === MODEL_ADMIN.modelList) && !id && method === 'POST') {
        const result = await this.queryConnection(resource, CONNECTION.parse(body));
        const current = login.getAuthenticatedUser(request);
        if (current?.user_id !== adminId || current.role !== EUserRole.SuperAdministrator) return reply(403, { error: '登录已失效' });
        return result;
      }
      if (resource === 'probe' && !id && method === 'POST') {
        const data = PROBE.parse(body);
        try {
          return reply(200, await this.probes.probe(data));
        } catch (error) {
          if (error instanceof ModelProbeRequestError) return reply(error.statusCode, { error: error.message });
          throw error;
        }
      }
      if (resource === MODEL_ADMIN.keys) {
        if (!id && method === 'POST') {
          const data = ADD_KEY.parse(body);
          if (!apiIds.includes(data.provider)) return invalid();
          return reply(201, { id: store.addKey(data.provider, data.apiKey, adminId) });
        }
        if (method === 'DELETE' && ID.test(id)) {
          if (store.listKeys().some(key => key.id === Number(id) && INTERNAL_KEY_PROVIDERS.has(key.provider))) return missing();
          return store.deleteKey(Number(id)) ? reply(200, { deleted: true }) : missing();
        }
      }
      if (resource === MODEL_ADMIN.users && ID.test(id)) {
        const user = db.findUserById(Number(id));
        if (user?.role !== EUserRole.AIAgent) return missing();
        if (method === 'GET') return reply(200, { providers: await this.providers(true), routes: store.listRoutes(user.id) });
        if (method === 'PUT') {
          const { routes } = ROUTES.parse(body);
          if (new Set(routes.map(route => JSON.stringify(route))).size !== routes.length) return invalid();
          const previous = store.listRoutes(user.id);
          const subscriptions = webSubscriptions();
          const added = new Set<string>();
          for (const route of routes) {
            if (route.provider.startsWith(SUPERGROK_PREFIX)) {
              if (!isSuperGrokModel(route.model)) return reply(400, { error: '请填写 Grok 模型名，例如 ' + SUPERGROK_DEFAULT_MODEL });
              continue;
            }
            if (!route.provider.startsWith(SUBSCRIPTION_PREFIX)) {
              if (!apiIds.includes(route.provider)) return invalid();
              continue;
            }
            const accountId = route.provider.slice(SUBSCRIPTION_PREFIX.length);
            if (!subscriptions.has(accountId)) return invalid();
            // 失效连接可保留、调序或移除，新增绑定需重新检查。
            if (!previous.some(old => old.provider === route.provider && old.model === route.model)) added.add(accountId);
          }
          if (added.size) {
            const loggedIn = await Promise.all([...added].map(accountId => this.checkLogin(accountId)));
            const current = login.getAuthenticatedUser(request);
            if (current?.user_id !== adminId || current.role !== EUserRole.SuperAdministrator) return reply(403, { error: '登录已失效' });
            if (db.findUserById(user.id)?.role !== EUserRole.AIAgent) return missing();
            const latest = webSubscriptions();
            if (routes.some(route => route.provider.startsWith(SUBSCRIPTION_PREFIX) &&
              !latest.has(route.provider.slice(SUBSCRIPTION_PREFIX.length)))) return missing();
            if (loggedIn.includes(false)) return reply(409, { error: 'Codex 订阅未登录或登录已失效，请登录后刷新页面。' });
          }
          // 在异步检查 Codex 后复核 OAuth 条目。失效时可调序或移除，不能新增绑定。
          const grokRoutes = routes.filter(route => route.provider.startsWith(SUPERGROK_PREFIX));
          if (grokRoutes.length) {
            const accounts = this.grok.list();
            for (const route of grokRoutes) {
              const account = accounts.find(item => item.provider === route.provider);
              if (!account) return invalid();
              if (!account.available && !previous.some(old => old.provider === route.provider && old.model === route.model)) {
                return reply(409, { error: 'SuperGrok 登录已失效，请先重新授权。' });
              }
            }
          }
          store.setRoutes(user.id, routes);
          return reply(200, { routes });
        }
      }
      if (resource === MODEL_ADMIN.devices) {
        if (!id && method === 'POST') {
          const data = ADD_ACCOUNT.parse(body);
          if ('provider' in data) {
            if ('reconnect' in data && !this.grok.list().some(row => row.provider === data.reconnect && !row.available)) return invalid();
            const task = this.grokLogin.start(adminId, 'reconnect' in data ? { provider: data.reconnect } : { name: data.name });
            return task ? reply(202, { task }) : reply(409, { error: '已有 SuperGrok 登录任务，请先完成或取消。若已关闭原页面，请等两分钟后重试。' });
          }
          const { name } = data;
          const accountId = randomUUID();
          const task = this.devices.start(adminId, accountId);
          const timer = setTimeout(() => {
            if (this.pending.delete(task)) void logoutWebSubscription(accountId);
          }, DEVICE_TTL).unref();
          this.pending.set(task, { id: accountId, name, timer });
          return reply(202, { task });
        }
        if (method === 'DELETE' && this.grokLogin.cancel(adminId, id)) return reply(200, { cancelled: true });
        if (method === 'GET') {
          const grokStatus = this.grokLogin.status(adminId, id);
          if (grokStatus) return reply(200, grokStatus);
        }
        const pending = this.pending.get(id);
        const status = this.devices.status(adminId, id);
        if (!pending || !status) return missing();
        if (method === 'DELETE') {
          this.devices.cancel(adminId, id);
          clearTimeout(pending.timer);
          this.pending.delete(id);
          await logoutWebSubscription(pending.id);
          return reply(200, { cancelled: true });
        }
        if (method === 'GET') {
          if (status.state === 'success') store.addSubscription(pending.id, pending.name);
          if (status.state === 'failed') void logoutWebSubscription(pending.id);
          if (status.state === 'success' || status.state === 'failed') {
            clearTimeout(pending.timer);
            this.pending.delete(id);
          }
          return reply(200, status);
        }
      }
      if (resource === MODEL_ADMIN.subscriptions && method === 'DELETE' && id) {
        let provider: string;
        try { provider = decodeURIComponent(id); }
        catch { return invalid(); }
        if (provider.startsWith(SUPERGROK_PREFIX)) return reply(200, await this.grok.disconnect(provider));
        const account = webSubscriptions().get(id);
        if (!account) return reply(200, { deleted: false });
        if (account.configured) {
          if (await this.checkLogin(id)) return reply(409, { error: '本机订阅已登录，不能删除。' });
          const current = login.getAuthenticatedUser(request);
          if (current?.user_id !== adminId || current.role !== EUserRole.SuperAdministrator) return reply(403, { error: '登录已失效' });
          subscriptionRemovals().remove(id);
          return reply(200, { deleted: true });
        }
        if (!store.deleteSubscription(id)) return missing();
        return reply(200, { deleted: true, loggedOut: await logoutWebSubscription(id) });
      }
      return missing();
    } catch (error) {
      if (error instanceof z.ZodError) return invalid();
      return reply(500, { error: '连接配置操作失败，请检查服务状态' });
    }
  }
}
