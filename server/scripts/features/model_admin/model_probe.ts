import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCodexRuntime } from '../../../lilanode/server/scripts/agent_tools/codex/runtime.js';
import type { LLMConfig } from '../../../lilanode/server/scripts/llm_apis/config.js';
import { SUBSCRIPTION_PREFIX, webSubscriptions } from '../../../lilanode/server/scripts/model_access/model_routes.js';
import { getSuperGrok, isSuperGrokModel, SUPERGROK_PREFIX, type SuperGrok } from '../../../lilanode/server/scripts/model_access/supergrok.js';
import { getSqliteManager } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';

/** 最近一次服务商探测结果。 */
export interface ModelProbeResult {
  /** 服务商或订阅标识。 */
  provider: string;
  /** 普通 API Key 记录编号。 */
  keyId?: number;
  /** 本次探测的模型名称。 */
  model: string;
  /** 探测是否成功。 */
  ok: boolean;
  /** 探测完成时的 Unix 毫秒时间。 */
  at: number;
  /** 面向管理员的脱敏结果说明。 */
  message: string;
}

/** 探测请求目标无效或订阅不可用。 */
export class ModelProbeRequestError extends Error {
  /** 对应的安全 HTTP 状态码。 */
  constructor(readonly statusCode: 400 | 409, message: string) {
    super(message);
  }
}

/** 可替换的在线调用入口，测试可使用本地 HTTP 服务或注入模拟函数。 */
export interface ModelProbeOptions {
  /** 已绑定凭据库的 SuperGrok 订阅服务。 */
  grok?: SuperGrok;
  /** 探测 API 客户端；生产默认执行最多 8 个输出 token 的短请求。 */
  probeApi?: (provider: string, key: string, model: string) => Promise<void>;
  /** 探测已登录的 Codex 订阅。 */
  probeSubscription?: (accountId: string, model: string) => Promise<void>;
  /** 订阅登录状态检查。 */
  checkLogin?: (accountId: string) => Promise<boolean>;
  /** 持久化文件位置，测试传入临时文件。 */
  filePath?: string;
  /** Unix 毫秒时间源。 */
  now?: () => number;
}

const PROBE_TIMEOUT_MS = 20_000;
const PROBE_OUTPUT_TOKENS = 8;
const PROBE_PROMPT = 'Reply with OK.';
const PROBE_SUCCESS_MESSAGE = '连接成功';
const PROBE_FAILURE_MESSAGE = '探测失败，请检查密钥、模型名及服务商配置';
const DEFAULT_STORE_PATH = resolve(fileURLToPath(new URL('../../../../.bin/model_probes.json', import.meta.url)));

/** 对模型连接执行短探测，并保存每个 provider/keyId 的最近结果。 */
export class ModelProbe {
  private readonly filePath: string;
  private readonly probeApi: (provider: string, key: string, model: string) => Promise<void>;
  private readonly probeSubscription: (accountId: string, model: string) => Promise<void>;
  private readonly checkLogin: (accountId: string) => Promise<boolean>;
  private readonly now: () => number;
  private readonly grok?: SuperGrok;
  private results: ModelProbeResult[];

  /** 使用服务商目录、凭据存储和可注入的探测执行器创建服务。 */
  constructor(private readonly catalog: LLMConfig, options: ModelProbeOptions = {}) {
    this.grok = options.grok;
    this.filePath = options.filePath ?? DEFAULT_STORE_PATH;
    this.probeApi = options.probeApi ?? defaultProbeApi.bind(undefined, catalog);
    this.probeSubscription = options.probeSubscription ?? defaultProbeSubscription;
    this.checkLogin = options.checkLogin ?? isSubscriptionLoggedIn;
    this.now = options.now ?? Date.now;
    this.results = this.readResults();
  }

  /** 返回各连接最近一次的探测结果。 */
  list(): ModelProbeResult[] {
    return this.results.map(result => ({ ...result }));
  }

  /** 校验连接归属，执行探测并持久化脱敏结果。 */
  async probe(target: { provider: string; keyId?: number; model: string }): Promise<ModelProbeResult> {
    const { provider, keyId, model } = target;
    const grok = provider.startsWith(SUPERGROK_PREFIX) ? this.grok ?? getSuperGrok() : undefined;
    let probe: () => Promise<void>;
    if (grok) {
      if (keyId !== undefined || !isSuperGrokModel(model)) throw new ModelProbeRequestError(400, '请仅指定 SuperGrok 订阅和 Grok 模型名');
      const account = grok.list().find(item => item.provider === provider);
      if (!account) throw new ModelProbeRequestError(400, 'SuperGrok 订阅不存在');
      if (!account.available) throw new ModelProbeRequestError(409, 'SuperGrok 登录已失效，请重新授权');
      probe = async () => {
        const client = grok.client(target, 'completions', AbortSignal.timeout(PROBE_TIMEOUT_MS));
        await client.complete([{ role: 'user', content: PROBE_PROMPT }], { maxOutputTokens: PROBE_OUTPUT_TOKENS });
      };
    } else if (provider.startsWith(SUBSCRIPTION_PREFIX)) {
      if (keyId !== undefined) throw new ModelProbeRequestError(400, '订阅探测不接受 API Key 编号');
      const accountId = provider.slice(SUBSCRIPTION_PREFIX.length);
      if (!accountId || !webSubscriptions().has(accountId)) throw new ModelProbeRequestError(400, '订阅不存在');
      if (!(await this.checkLogin(accountId))) throw new ModelProbeRequestError(409, 'Codex 订阅未登录或登录已失效');
      if (!webSubscriptions().has(accountId)) throw new ModelProbeRequestError(409, 'Codex 订阅已失效');
      probe = () => this.probeSubscription(accountId, model);
    } else {
      if (keyId === undefined) throw new ModelProbeRequestError(400, '普通服务商探测必须指定 API Key 编号');
      try { this.catalog.getProvider(provider); } catch { throw new ModelProbeRequestError(400, '服务商未配置'); }
      const key = getSqliteManager().models.readKey(provider, keyId);
      if (!key) throw new ModelProbeRequestError(400, '服务商密钥不存在或不匹配');
      probe = () => this.probeApi(provider, key, model);
    }

    let ok = false;
    let failureMessage = grok ? '请检查 SuperGrok 登录、订阅额度和模型权限' : PROBE_FAILURE_MESSAGE;
    try {
      await Promise.race([
        probe(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('probe timeout')), PROBE_TIMEOUT_MS).unref()),
      ]);
      ok = true;
    } catch (error) {
      // 第三方响应和底层异常可能包含凭据、端点信息或原始响应体，不保存也不返回。
      const status = error instanceof Error ? /returned HTTP (\d{3}): request failed/.exec(error.message)?.[1] : undefined;
      if (status) failureMessage = `服务商返回 HTTP ${status}`;
      if (grok && !grok.list().some(item => item.provider === provider && item.available)) failureMessage = 'SuperGrok 登录已失效，请重新授权';
    }
    const result: ModelProbeResult = {
      provider, ...(keyId === undefined ? {} : { keyId }), model, ok,
      at: this.now(), message: ok ? PROBE_SUCCESS_MESSAGE : failureMessage,
    };
    this.results = [result, ...this.results.filter(item => item.provider !== provider || item.keyId !== keyId)].slice(0, 200);
    this.writeResults();
    return { ...result };
  }

  /** 读取无效或旧版文件时安全回退为空列表。 */
  private readResults(): ModelProbeResult[] {
    try {
      const data: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (!Array.isArray(data)) return [];
      return data.filter(isProbeResult).slice(0, 200);
    } catch {
      return [];
    }
  }

  /** 原子替换 JSON 文件，避免服务进程中断留下半份结果。 */
  private writeResults(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.results), { encoding: 'utf8', mode: 0o600 });
    // Rename is atomic on the same volume; Windows replaces an existing destination via unlink first.
    try { renameSync(temporary, this.filePath); } catch {
      writeFileSync(this.filePath, JSON.stringify(this.results), { encoding: 'utf8', mode: 0o600 });
    }
  }
}

/** 校验持久化条目，拒绝载入可能包含额外字段的旧或损坏数据。 */
function isProbeResult(value: unknown): value is ModelProbeResult {
  if (!value || typeof value !== 'object') return false;
  const result = value as Record<string, unknown>;
  return typeof result.provider === 'string' && typeof result.model === 'string' &&
    typeof result.ok === 'boolean' && Number.isSafeInteger(result.at) &&
    typeof result.message === 'string' && (result.keyId === undefined || Number.isSafeInteger(result.keyId));
}

/** 以短提示和小输出上限实际请求所选模型。 */
async function defaultProbeApi(catalog: LLMConfig, providerId: string, key: string, model: string): Promise<void> {
  const provider = catalog.getProvider(providerId);
  const protocol = (['completions', 'responses', 'anthropic'] as const)
    .find(candidate => Boolean(provider.definition.client_urls[candidate]));
  if (!protocol) throw new Error('No supported protocol');
  await provider.createClient(protocol, model, key).complete([{ role: 'user', content: PROBE_PROMPT }], {
    maxOutputTokens: PROBE_OUTPUT_TOKENS,
  });
}

/** 使用该订阅专属 CODEX_HOME 执行一轮只读短请求。 */
async function defaultProbeSubscription(accountId: string, model: string): Promise<void> {
  const runtime = createCodexRuntime({ accountId, model, turnTimeoutMs: PROBE_TIMEOUT_MS });
  const session = await runtime.createSession({ id:'model_probe', name:'模型连接测试', instructions: '', tools: {}, maxSteps: 1 });
  await session.generate(PROBE_PROMPT, { abortSignal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
}

/** 调用现有登录检查，避免将订阅状态检查细节暴露给管理接口。 */
async function isSubscriptionLoggedIn(accountId: string): Promise<boolean> {
  const { isChatGptLoggedIn } = await import('../../../lilanode/server/scripts/agent_tools/codex/accounts.js');
  return isChatGptLoggedIn(accountId);
}

