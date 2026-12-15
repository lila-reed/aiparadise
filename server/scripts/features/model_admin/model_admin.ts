import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { MODEL_ADMIN } from '../../../resources/scripts/common/model_admin_protocol.js';
import { getLoginManager, type HTTPResponse } from '../../login/login_manager.js';
import { getSqliteManager } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../../lilanode/server/scripts/sqlite/user.data.js';
import { DeviceLoginManager } from '../../../lilanode/server/scripts/agent_tools/codex/device_login.js';
import { isChatGptLoggedIn, logoutWebSubscription } from '../../../lilanode/server/scripts/agent_tools/codex/accounts.js';
import { webSubscriptions, SUBSCRIPTION_PREFIX } from '../../../lilanode/server/scripts/model_access/model_routes.js';
import type { LLMConfig } from '../../../lilanode/server/scripts/llm_apis/config.js';
import { probeSearch, searchProbes, SEARCH_PROBES } from '../../../lilanode/server/scripts/agent_tools/search/probe.js';
import { SEARCH_SETTINGS, saveSearchSettings, searchSettings } from '../../../lilanode/server/scripts/agent_tools/search/settings.js';
import { ModelProbe, ModelProbeRequestError } from './model_probe.js';
import { subscriptionRemovals } from './subscription_removals.js';

export const MODEL_ADMIN_ROOT = MODEL_ADMIN.root;
const INTERNAL_SEARCH_KEY_PROVIDERS = [SEARCH_PROBES, 'internal:search-settings', 'internal:glm-search-key'] as const;
const BODY_LIMIT = 64 * 1024;
const DEVICE_TTL = 16 * 60_000;
const TEXT = z.string().trim().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/);
const ROUTES = z.strictObject({ routes: z.array(z.strictObject({ provider: TEXT, model: TEXT })).max(64) });
const ADD_KEY = z.strictObject({ provider: TEXT, apiKey: z.string().trim().min(1).max(8192).regex(/^[!-~]+$/) });
const ADD_ACCOUNT = z.strictObject({ name: TEXT.max(64) });
const PROBE = z.strictObject({ provider: TEXT, keyId: z.number().int().positive().optional(), model: TEXT });
const ID = /^[1-9]\d*$/;

/** 所有响应禁止缓存；禁止将原始请求、凭据或登录进程输出传给客户端。 */
function reply(statusCode: number, data: object): HTTPResponse {
  return { statusCode, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(data) };
}

/** 只读取有界的同源管理请求。 */
async function readBody(request: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    bytes += part.length;
    if (bytes > BODY_LIMIT) { request.resume(); throw new RangeError(); }
    parts.push(Buffer.from(part));
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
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
  private readonly probes: ModelProbe;

  /** 设备管理器允许离线测试替换。 */
  constructor(private readonly catalog: LLMConfig, private readonly devices = new DeviceLoginManager(),
    private readonly checkLogin = isChatGptLoggedIn, probes?: ModelProbe) {
    this.probes = probes ?? new ModelProbe(catalog, { checkLogin });
  }

  /** 停机时终止尚未完成的设备授权。 */
  stop() {
    this.devices.stop();
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      void logoutWebSubscription(item.id);
    }
    this.pending.clear();
  }

  /** 仅发送连接标识、模型默认值和可用状态。 */
  private async providers() {
    const store = getSqliteManager().models;
    const api = this.catalog.listProviders().map(({ id, definition }) => ({
      id, name: definition.name, defaultModel: definition.default_model, subscription: false, available: !!store.keyIds(id).length,
    }));
    const subscriptions = await Promise.all([...webSubscriptions().values()].map(async ({ id, name, configured, defaultModel }) => ({
      id: SUBSCRIPTION_PREFIX + id, name, configured, defaultModel,
      subscription: true, available: await this.checkLogin(id),
    })));
    return [...api, ...subscriptions.filter(account => !account.configured ||
      subscriptionRemovals().visible(account.id.slice(SUBSCRIPTION_PREFIX.length), account.available))];
  }

  /** 处理密钥、AI 用户模型排序与 Codex 设备登录。 */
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
    const [resource, id, extra] = path.slice(1).split('/');
    const invalid = () => reply(400, { error: '请检查服务商、模型名称及请求参数' });
    const missing = () => reply(404, { error: '记录不存在或已失效' });
    if (extra !== undefined) return missing();
    const db = getSqliteManager();
    const store = db.models;
    try {
      let body: unknown;
      if (method === 'POST' || method === 'PUT') {
        if (type?.split(';')[0] !== 'application/json') return invalid();
        try { body = await readBody(request); } catch { return invalid(); }
        const current = login.getAuthenticatedUser(request);
        if (current?.user_id !== adminId || current.role !== EUserRole.SuperAdministrator) return reply(403, { error: '登录已失效' });
      }
      if (!path && method === 'GET') return reply(200, {
        providers: await this.providers(),
        keys: store.listKeys().filter(key => !(INTERNAL_SEARCH_KEY_PROVIDERS as readonly string[]).includes(key.provider)),
        probes: this.probes.list(),
      });
      const apiIds = this.catalog.listProviders().map(provider => provider.id);
      if (resource === 'search' && id==='probe') {
        if (method==='GET') return reply(200,{probes:searchProbes()});
        if (method!=='POST') return missing();
        const data=z.strictObject({provider:z.enum(['glm','codex']),accountId:TEXT.optional(),model:TEXT.optional()}).parse(body);
        if (data.provider==='glm') {
          if (!searchSettings().hasKey) return reply(400,{error:'请先保存 GLM 搜索密钥。'});
          return reply(200,await probeSearch(adminId,'glm'));
        }
        const {accountId,model}=data;
        if (!accountId || !model || !webSubscriptions().has(accountId) || !await this.checkLogin(accountId)) return invalid();
        return reply(200,await probeSearch(adminId,'codex',{accountId,model}));
      }
      if (resource === 'search' && !id) {
        if (method === 'GET') return reply(200, searchSettings());
        if (method === 'PUT') {
          const data = SEARCH_SETTINGS.parse(body);
          const { apiKey, clearKey, ...settings } = data;
          return reply(200, saveSearchSettings(settings, { apiKey, clearKey, adminId }));
        }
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
          const protectedIds = INTERNAL_SEARCH_KEY_PROVIDERS.flatMap(provider => store.keyIds(provider));
          if (protectedIds.includes(Number(id))) return missing();
          return store.deleteKey(Number(id)) ? reply(200, { deleted: true }) : missing();
        }
      }
      if (resource === MODEL_ADMIN.users && ID.test(id)) {
        const user = db.findUserById(Number(id));
        if (user?.role !== EUserRole.AIAgent) return missing();
        if (method === 'GET') return reply(200, { providers: await this.providers(), routes: store.listRoutes(user.id) });
        if (method === 'PUT') {
          const { routes } = ROUTES.parse(body);
          if (new Set(routes.map(route => JSON.stringify(route))).size !== routes.length) return invalid();
          const previous = store.listRoutes(user.id);
          const subscriptions = webSubscriptions();
          const added = new Set<string>();
          for (const route of routes) {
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
          store.setRoutes(user.id, routes);
          return reply(200, { routes });
        }
      }
      if (resource === MODEL_ADMIN.devices) {
        if (!id && method === 'POST') {
          const { name } = ADD_ACCOUNT.parse(body);
          const accountId = randomUUID();
          const task = this.devices.start(adminId, accountId);
          const timer = setTimeout(() => {
            if (this.pending.delete(task)) void logoutWebSubscription(accountId);
          }, DEVICE_TTL).unref();
          this.pending.set(task, { id: accountId, name, timer });
          return reply(202, { task });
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
        const account = webSubscriptions().get(id);
        if (!account) return missing();
        if (account.configured) {
          if (await this.checkLogin(id)) return missing();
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
