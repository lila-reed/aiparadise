import { createChatSearch } from './chat_search.js';
import { searchEntries, SEARCH_OPTIONS } from '../../../lilanode/server/scripts/agent_tools/search/settings.js';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { HTTP_METHOD, HTTP_STATUS, JSON_MEDIA_TYPE } from '../../../resources/scripts/common/http_protocol.js';
import { LLM_CHAT_API, LLM_CHAT_LIMITS } from '../../../resources/scripts/common/llm_chat_protocol.js';
import { getLoginManager, type HTTPResponse } from '../../login/login_manager.js';
import { getSqliteManager } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../../lilanode/server/scripts/sqlite/user.data.js';
import type { LLMChat, LLMChatMessage, LLMChatSettings, LLMChatStore } from '../../../lilanode/server/scripts/sqlite/llm_chat_store.js';
import { getLogManager } from '../../../lilanode/server/scripts/utility/log_manager.js';
import type { UnifiedMessage } from '../../../lilanode/server/scripts/llm_apis/chat.js';
import type { LLMConfig, LLMProtocol, LLMProviderConfig } from '../../../lilanode/server/scripts/llm_apis/config.js';
import { routeCandidates, resolveCandidateKey, DEFAULT_SUBSCRIPTION_MODEL } from '../../../lilanode/server/scripts/model_access/model_routes.js';
import { getSuperGrok, SUPERGROK_PREFIX } from '../../../lilanode/server/scripts/model_access/supergrok.js';
import { isChatGptLoggedIn } from '../../../lilanode/server/scripts/agent_tools/codex/accounts.js';
import { createCodexRuntime } from '../../../lilanode/server/scripts/agent_tools/codex/runtime.js';

const LOG_SOURCE = 'llm_chat.ts';
const MAX_BODY_BYTES = 192 * 1024;
const MAX_CHAT_ACTION_BYTES = 2 * 1024 * 1024;
const PROVIDER_TIMEOUT_MS = 120_000;
const REQUEST_HEADERS = { 'Content-Type': `${JSON_MEDIA_TYPE}; charset=utf-8`, 'Cache-Control': 'no-store' };
const SUPPORTED_PROTOCOLS = ['completions', 'responses', 'anthropic'] as const;
const HTTP_UPSTREAM_ERROR = 502;
const HTTP_UPSTREAM_TIMEOUT = 504;
const MESSAGE_ID = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const SETTINGS = z.strictObject({
  aiUserId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  webSearch: z.boolean().optional(),
  searchEntryId: z.string().min(1).max(64).optional(),
  searchMaxCalls: SEARCH_OPTIONS.shape.maxCalls.removeDefault().optional(),
  prompt: z.string().max(LLM_CHAT_LIMITS.promptLength),
  temperature: z.number().min(0).max(LLM_CHAT_LIMITS.temperature).optional(),
  topP: z.number().min(0).max(LLM_CHAT_LIMITS.topP).optional(),
  maxOutputTokens: z.number().int().positive().max(LLM_CHAT_LIMITS.outputTokens).optional(),
});
const CREATE_CHAT = z.strictObject({ settings: SETTINGS.optional() });
const ACTION = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal(LLM_CHAT_API.settings), settings: SETTINGS }),
  z.strictObject({ action: z.literal(LLM_CHAT_API.select), leafId: MESSAGE_ID }),
  z.strictObject({ action: z.literal(LLM_CHAT_API.send), parentId: MESSAGE_ID.nullable(),
    content: z.string().trim().min(1).max(LLM_CHAT_LIMITS.messageLength), settings: SETTINGS }),
  z.strictObject({ action: z.literal(LLM_CHAT_API.reply), parentId: MESSAGE_ID, settings: SETTINGS }),
  z.strictObject({ action: z.literal(LLM_CHAT_API.edit), messageId: MESSAGE_ID,
    content: z.string().refine((content) => content.trim().length > 0) }),
  z.strictObject({ action: z.literal(LLM_CHAT_API.fork), messageId: MESSAGE_ID, settings: SETTINGS.optional() }),
  z.strictObject({ action: z.literal(LLM_CHAT_API.deleteMessage), messageId: MESSAGE_ID }),
  z.strictObject({ action: z.literal(LLM_CHAT_API.deleteChat) }),
]);

/** 新增用户消息或为已有用户消息生成下一条回复。 */
type GenerateAction = Extract<z.infer<typeof ACTION>, { action: 'send' | 'reply' }>;

/** 可直接展示在聊天页面中的请求错误。 */
class ChatRequestError extends Error {
  /** 保存 HTTP 状态和用户可读的消息。 */
  constructor(readonly status: number, message: string) { super(message); }
}

/** 返回私有、不可缓存的聊天数据。 */
function json(statusCode: number, payload: object): HTTPResponse {
  return { statusCode, headers: REQUEST_HEADERS, body: JSON.stringify(payload) };
}

/** 读取来自同源页面的有界 JSON 请求。 */
async function parseBody<T>(request: IncomingMessage, schema: z.ZodType<T>, maxBytes = MAX_BODY_BYTES): Promise<T> {
  const { origin, host, 'sec-fetch-site': site, 'content-type': contentType } = request.headers;
  if (site === 'cross-site' || (origin && URL.parse(origin)?.host !== host)) {
    throw new ChatRequestError(HTTP_STATUS.forbidden, '请从本站页面发起聊天请求。');
  }
  if (contentType?.split(';', 1)[0].trim().toLowerCase() !== JSON_MEDIA_TYPE) {
    throw new ChatRequestError(HTTP_STATUS.unsupportedMediaType, '聊天请求需要使用 JSON。');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes) {
      request.resume();
      throw new ChatRequestError(HTTP_STATUS.payloadTooLarge, '聊天请求过大。');
    }
    chunks.push(bytes);
  }
  let body: unknown;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new ChatRequestError(HTTP_STATUS.badRequest, '聊天请求的 JSON 无效。'); }
  const result = schema.safeParse(body);
  if (!result.success) throw new ChatRequestError(HTTP_STATUS.badRequest, '请检查消息、模型选择或生成参数。');
  return result.data;
}

/** 返回供应商首选的文本生成协议。 */
function selectProtocol({ definition }: LLMProviderConfig): LLMProtocol | undefined {
  return SUPPORTED_PROTOCOLS.find((protocol) => definition.client_urls[protocol]);
}

/** 沿父节点读取当前分支路径，包含目标消息。 */
function pathFor(chat: LLMChat, leafId: number | null): LLMChatMessage[] {
  const byId = new Map(chat.messages.map((message) => [message.id, message]));
  const result: LLMChatMessage[] = [];
  for (let id = leafId; id !== null;) {
    const message = byId.get(id);
    if (!message) throw new ChatRequestError(HTTP_STATUS.badRequest, '该消息不在当前对话中。');
    result.push(message);
    id = message.parentId;
  }
  return result.reverse();
}

/** 查找属于当前对话的目标消息。 */
function findMessage(chat: LLMChat, id: number): LLMChatMessage {
  const message = chat.messages.find((item) => item.id === id);
  if (!message) throw new ChatRequestError(HTTP_STATUS.badRequest, '该消息不在当前对话中。');
  return message;
}

/** 每轮仅传入当前分支，不在不同对话或分支间复用 SDK 会话。 */
async function subscriptionReply(accountId: string, model: string, context: UnifiedMessage[], signal: AbortSignal) {
  const runtime = createCodexRuntime({
    accountId, model: model === DEFAULT_SUBSCRIPTION_MODEL ? undefined : model, turnTimeoutMs: PROVIDER_TIMEOUT_MS,
  });
  const session = await runtime.createSession({
    id: 'llm_chat', name: 'LLM 聊天', tools: {}, maxSteps: 1,
    instructions: '输入是按时间排列的 JSON 聊天记录。请根据上下文直接回复最后一条用户消息。\n' +
      (context[0]?.role === 'system' ? context[0].content : ''),
  });
  const history = context.filter(message => message.role !== 'system');
  return (await session.generate(JSON.stringify(history), { abortSignal: signal })).text;
}

/** 处理已登录用户的聊天、模型选择和分支切换。 */
export class LLMChatService {
  /** 每个对话只同时接收一次生成，历史读取和分支切换可继续进行。 */
  private readonly generating = new Set<string>();

  /** 使用应用配置的模型连接和用户数据库。 */
  constructor(private readonly catalog: LLMConfig, private readonly store: LLMChatStore,
    private readonly checkLogin = isChatGptLoggedIn, private readonly replyWithSubscription = subscriptionReply) {}

  /** 根据 HTTP 请求读取或更新当前账户下的对话。 */
  async handle(request: IncomingMessage, url: URL): Promise<HTTPResponse> {
    const user = getLoginManager().getAuthenticatedUser(request);
    if (!user) return json(HTTP_STATUS.unauthorized, { error: '登录后即可开启和继续对话。' });
    const ownerId = user.user_id;

    try {
      const path = url.pathname.slice(LLM_CHAT_API.root.length);
      if (!path) {
        if (request.method === HTTP_METHOD.get) {
          const aiUsers = await this.listAiUsers();
          const defaultSettings = this.defaultSettings(aiUsers);
          const directory = searchEntries();
          const entries = directory.entries.filter(({ settings }) => settings.provider === 'glm'
            ? settings.hasKey : aiUsers.some(user => user.supportsCodexSearch));
          return json(HTTP_STATUS.ok, {
            user: { nickname: user.nickname, avatarPath: user.avatar_path },
            searchEntries: entries.map(({ id, name, settings }) => ({
              id, name, provider: settings.provider, maxCalls: settings.maxCalls,
            })),
            defaultSearchId: directory.activeId,
            aiUsers, defaultSettings, chats: this.store.list(ownerId),
          });
        }
        if (request.method === HTTP_METHOD.post) {
          const body = await parseBody(request, CREATE_CHAT);
          const settings = body.settings ?? this.defaultSettings(await this.listAiUsers());
          if (!settings) throw new ChatRequestError(HTTP_STATUS.serviceUnavailable, '没有配置可用的 AI 用户。');
          if (body.settings) await this.requireCandidates(settings);
          const id = randomUUID();
          this.store.create(ownerId, id, settings);
          return this.chatResponse(ownerId, id);
        }
      } else if (/^\/[\da-f-]{36}$/.test(path)) {
        const id = path.slice(1);
        if (request.method === HTTP_METHOD.get) return json(HTTP_STATUS.ok, { chat: this.findChat(ownerId, id) });
        if (request.method === HTTP_METHOD.post) {
          const action = await parseBody(request, ACTION, MAX_CHAT_ACTION_BYTES);
          const chat = this.findChat(ownerId, id);
          switch (action.action) {
            case LLM_CHAT_API.settings:
              await this.requireCandidates(action.settings);
              this.store.updateSettings(id, action.settings);
              return this.chatResponse(ownerId, id);
            case LLM_CHAT_API.select:
              if (!chat.messages.some((message) => message.id === action.leafId)) {
                throw new ChatRequestError(HTTP_STATUS.badRequest, '该分支不在当前对话中。');
              }
              this.store.select(id, action.leafId);
              return this.chatResponse(ownerId, id);
            case LLM_CHAT_API.edit:
              this.requireIdle(id);
              this.store.editMessage(chat, findMessage(chat, action.messageId), action.content);
              return this.chatResponse(ownerId, id);
            case LLM_CHAT_API.fork: {
              if (action.settings) await this.requireCandidates(action.settings);
              const newId = randomUUID();
              this.store.fork(ownerId, newId, pathFor(chat, action.messageId), action.settings ?? chat.settings);
              return this.chatResponse(ownerId, newId);
            }
            case LLM_CHAT_API.deleteMessage:
              this.requireIdle(id);
              this.store.deleteMessage(chat, findMessage(chat, action.messageId));
              return this.chatResponse(ownerId, id);
            case LLM_CHAT_API.deleteChat:
              this.requireIdle(id);
              this.store.deleteChat(ownerId, id);
              return json(HTTP_STATUS.ok, { chat: null, chats: this.store.list(ownerId) });
            default:
              return await this.generate(ownerId, chat, action);
          }
        }
      } else {
        throw new ChatRequestError(HTTP_STATUS.notFound, '未找到该对话。');
      }
      return { ...json(HTTP_STATUS.methodNotAllowed, { error: '不支持该请求方法。' }), headers: { ...REQUEST_HEADERS, Allow: 'GET, POST' } };
    } catch (error) {
      if (error instanceof ChatRequestError) return json(error.status, { error: error.message });
      throw error;
    }
  }

  /** 返回数据库中 AI 用户及其当前是否至少有一个可用模型路由。 */
  private listAiUsers() {
    const checks = new Map<string, Promise<boolean>>();
    return Promise.all(getSqliteManager().listUsers().filter(({ role }) => role === EUserRole.AIAgent).map(async (user) => {
      const candidates = await this.candidates(user.id, checks);
      return {
        id: user.id, name: user.nickname, avatarPath: user.avatar_path, available: candidates.length > 0,
        ...(candidates.some(item => item.subscription) && { supportsCodexSearch: true }),
      };
    }));
  }

  /** 默认选择列表中首个可用 AI 用户。 */
  private defaultSettings(aiUsers: Awaited<ReturnType<LLMChatService['listAiUsers']>>): LLMChatSettings | null {
    const first = aiUsers.find(({ available }) => available);
    return first ? { aiUserId: first.id, prompt: '' } : null;
  }

  /** 按管理员顺序混排 API 和订阅，同一请求只检查一次各账户的登录状态。 */
  private async candidates(userId: number, checks = new Map<string, Promise<boolean>>()) {
    const db = getSqliteManager();
    if (db.findUserById(userId)?.role !== EUserRole.AIAgent) return [];
    const candidates = routeCandidates(this.catalog, db.models.listRoutes(userId), 'chat', { includeCodexChat: true });
    const available = await Promise.all(candidates.map(({ subscription }) => {
      if (!subscription) return true;
      const check = checks.get(subscription.id) ?? this.checkLogin(subscription.id);
      checks.set(subscription.id, check);
      return check;
    }));
    return candidates.filter((candidate, index) => available[index] && db.models.hasRoute(userId, candidate));
  }

  /** 校验 AI 用户具有至少一个可用候选模型。 */
  private async requireCandidates(settings: LLMChatSettings) {
    const candidates = await this.candidates(settings.aiUserId);
    if (!candidates.length) throw new ChatRequestError(HTTP_STATUS.badRequest, '所选 AI 用户没有可用模型。');
    return candidates;
  }

  /** 读取账户内的对话，统一处理无权限或不存在的情况。 */
  private findChat(ownerId: number, id: string): LLMChat {
    const chat = this.store.get(ownerId, id);
    if (!chat) throw new ChatRequestError(HTTP_STATUS.notFound, '未找到该对话。');
    return chat;
  }

  /** 返回最新对话状态与列表，以保持页面两处视图同步。 */
  private chatResponse(ownerId: number, id: string, status: number = HTTP_STATUS.ok, error?: string): HTTPResponse {
    return json(status, { chat: this.findChat(ownerId, id), chats: this.store.list(ownerId), error });
  }

  /** 等待当前生成结束后再修改请求使用的历史记录。 */
  private requireIdle(id: string): void {
    if (this.generating.has(id)) throw new ChatRequestError(HTTP_STATUS.conflict, '该对话正在等待模型回复。');
  }

  /** 显式选择失效时不切换到其他计费连接。 */
  private resolveSearch(settings: LLMChatSettings) {
    const { entries, activeId } = searchEntries();
    const entry = entries.find(item => item.id === (settings.searchEntryId ?? activeId));
    if (!entry) throw new ChatRequestError(HTTP_STATUS.badRequest, '请重新选择可用的搜索连接或关闭联网搜索。');
    return { ...entry.settings, entryId: entry.id, maxCalls: settings.searchMaxCalls ?? entry.settings.maxCalls };
  }

  /** 使用目标分支生成一条回复，保留所有已有的分支。 */
  private async generate(ownerId: number, chat: LLMChat, action: GenerateAction): Promise<HTTPResponse> {
    const { settings, parentId } = action;
    const candidates = await this.requireCandidates(settings);
    chat = this.findChat(ownerId, chat.id);
    this.requireIdle(chat.id);
    const context: UnifiedMessage[] = pathFor(chat, parentId).map(({ role, content }) => ({ role, content }));
    const isSend = action.action === LLM_CHAT_API.send;
    const parent = context.at(-1);
    if (isSend ? parent && parent.role !== 'assistant' : parent?.role !== 'user') {
      throw new ChatRequestError(HTTP_STATUS.badRequest, '请选择该对话中正确的消息分支。');
    }
    const search = settings.webSearch ? this.resolveSearch(settings) : undefined;
    const subscription = candidates.find(item => item.subscription);
    if (search?.provider === 'glm' && !search.hasKey) {
      throw new ChatRequestError(HTTP_STATUS.serviceUnavailable, '网络搜索未配置，请关闭联网搜索或联系管理员。');
    }
    if (search?.provider === 'codex' && !subscription) {
      throw new ChatRequestError(HTTP_STATUS.badRequest, '当前搜索服务需要此 AI 用户绑定有效的 Codex 订阅。请切换聊天对象或关闭联网搜索。');
    }
    const withSearch = search && createChatSearch(search, settings.aiUserId, subscription);
    this.generating.add(chat.id);
    try {
      const { prompt } = settings;
      const parameters = {
        temperature: settings.temperature,
        topP: settings.topP,
        maxOutputTokens: settings.maxOutputTokens,
      };
      if (prompt.trim()) context.unshift({ role: 'system', content: prompt });
      let previousLeafId = chat.activeLeafId;
      let replyTo: number;
      if (isSend) {
        replyTo = this.store.appendUser(chat, action.parentId, action.content, settings);
        previousLeafId = replyTo;
        context.push({ role: 'user', content: action.content });
      } else {
        replyTo = action.parentId;
        this.store.updateSettings(chat.id, settings);
      }
      const aiUser = getSqliteManager().findUserById(settings.aiUserId);
      if (!aiUser || aiUser.role !== EUserRole.AIAgent) {
        throw new ChatRequestError(HTTP_STATUS.badRequest, '所选 AI 用户已不可用。');
      }
      let content: string | undefined;
      let used: { provider: string; model: string } | undefined;
      let lastTimedOut = false;
      for (const candidate of candidates) {
        if (!getSqliteManager().models.hasRoute(settings.aiUserId, candidate)) continue;
        const signal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
        try {
          let complete: (messages: UnifiedMessage[]) => Promise<string>;
          const account = candidate.subscription;
          if (account) {
            complete = messages => this.replyWithSubscription(account.id, candidate.model, messages, signal);
          } else if (candidate.provider.startsWith(SUPERGROK_PREFIX)) {
            const client = getSuperGrok().client(candidate, 'completions', signal, settings.aiUserId);
            complete = messages => client.complete(messages, parameters);
          } else {
            const provider = this.catalog.listProviders().find(({ id }) => id === candidate.provider);
            if (!provider) continue;
            const protocol = selectProtocol(provider);
            if (!protocol) continue;
            const apiKey = resolveCandidateKey(candidate);
            const client = provider.createClient(protocol, candidate.model, apiKey,
              (input, init) => fetch(input, { ...init, signal }));
            complete = messages => client.complete(messages, parameters);
          }
          const response = withSearch ? await withSearch(context, complete, signal) : await complete(context);
          if (!response.trim()) throw new Error('Empty LLM reply');
          content = response;
          used = candidate;
          break;
        } catch (error) {
          lastTimedOut = signal.aborted;
          const upstreamStatus = error instanceof Error ? / returned HTTP (\d{3}):/.exec(error.message)?.[1] : undefined;
          getLogManager().warn(LOG_SOURCE, '聊天模型候选生成失败，继续尝试后续候选', {
            chatId: chat.id, aiUserId: settings.aiUserId, provider: candidate.provider, model: candidate.model,
            statusCode: signal.aborted ? HTTP_UPSTREAM_TIMEOUT : HTTP_UPSTREAM_ERROR, upstreamStatus,
          });
        }
      }
      if (content === undefined || !used) {
        const statusCode = lastTimedOut ? HTTP_UPSTREAM_TIMEOUT : HTTP_UPSTREAM_ERROR;
        const message = lastTimedOut ? '模型回复超时，可以重试。' : '未能取得模型回复，可以重试。';
        return this.chatResponse(ownerId, chat.id, statusCode, message);
      }
      this.findChat(ownerId, chat.id);
      this.store.appendReply(chat.id, replyTo, content, used.provider, used.model, settings.aiUserId, aiUser.nickname, previousLeafId);
      return this.chatResponse(ownerId, chat.id);
    } finally {
      this.generating.delete(chat.id);
    }
  }
}
