import { randomInt, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import toolFeedback from '../../../lilanode/server/config/agents/tool_feedback.json' with { type: 'json' };
import { AGENT_EVENT, AGENT_LAB_API, AGENT_RUN_STATUS, AGENT_RUNTIME, COMPETITION_STATUS, HTTP_METHOD, HTTP_STATUS, JSON_MEDIA_TYPE,
  MAX_MATCH_SEED, MAX_REPLAY_PLAYERS, SNAKE01_MATCH } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { getLoginManager, type HTTPResponse } from '../../login/login_manager.js';
import { getSqliteManager } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import type { AgentRunRow } from '../../../lilanode/server/scripts/sqlite/agent_run_store.js';
import { EUserRole, type UserRow } from '../../../lilanode/server/scripts/sqlite/user.data.js';
import { bindLogRequestId, getLogManager } from '../../../lilanode/server/scripts/utility/log_manager.js';
import { LLM_CONSTANTS } from '../../../lilanode/server/scripts/llm_apis/constants.js';
import type { ToolHandler } from '../../../lilanode/server/scripts/agent_tools/common/runtime.js';
import { getAgentManager, type GameAgentInput } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { selectGameConfiguration, type GameDefinition } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_configuration.js';
import { AGENT_ID_PATTERN, AGENT_TOOL, FILE_NOT_FOUND, MILLISECONDS_PER_SECOND, SOURCE_HASH_PATTERN, UNLIMITED_AGENT_LIMIT, UTF8_ENCODING } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_constants.js';
import { AgentCountdown, type AgentCountdownSnapshot } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_countdown.js';
import { renderAgentText } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_text.js';
import { AgentWorkspace, editDraftSource, hashSource, isArtifactId } from './agent_workspace.js';
import { createSnakeRuntime } from './snake_simulation.js';
import type { BenchmarkResult, MatchPlayerIdentity } from './simulation_worker.js';
import { MatchArchive, type MatchRecord, type CompetitionGame } from './match_archive.js';
import { matchHistory } from './match_history.js';
import { TANK_GAME } from '../../../resources/scripts/common/games/tank/tank_protocol.js';
import { registerTankAgent } from './tank_configuration.js';
import { createTankRuntime } from './tank_simulation.js';
import { classifyAgentRequestFailure } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_request_failure.js';
import { compareSubmissionSources } from './submission_diff.js';

const LOG_SOURCE = 'agent_lab.ts';
const API_ROOT = AGENT_LAB_API.root;
const MODEL_ID_SEPARATOR = '/';
const JSON_HEADERS = { [LLM_CONSTANTS.http.contentTypeHeader]: `${JSON_MEDIA_TYPE}; charset=utf-8`, 'Cache-Control': 'no-store' };
const CROSS_SITE_REQUEST = 'cross-site';
const MAX_GAME_ID_LENGTH = 64;
const MATCH_SEED_RANGE = MAX_MATCH_SEED + 1;
const MODEL_RETRY_DELAY_MS = 1000;
const MAX_MODEL_RETRY_DELAY_MS = 10000;
const START_SCHEMA = z.strictObject({ runtime: z.enum(AGENT_RUNTIME).optional(), aiUserId: z.int().positive(), game: z.string().max(MAX_GAME_ID_LENGTH) });
const MATCH_SCHEMA = z.strictObject({ mode: z.string(), seed: z.int().nonnegative().max(MAX_MATCH_SEED).optional() });
/** 浏览器只选择身份与后端，不能覆盖管理员配置的连接。 */
const SEAT_SCHEMA = z.strictObject({ aiUserId: z.int().positive(), runtime: z.enum(AGENT_RUNTIME) });
/** 每个席位可以选择的后端。 */
type SeatRuntime = z.infer<typeof SEAT_SCHEMA>['runtime'];
const COMPETITION_SCHEMA = z.strictObject({
  configId: z.string().regex(AGENT_ID_PATTERN).optional(),
  rules: z.record(z.string(), z.unknown()).optional(),
  aiUserIds: z.array(z.int().positive()).min(1).max(MAX_REPLAY_PLAYERS).optional(),
  seats: z.array(SEAT_SCHEMA).min(1).max(MAX_REPLAY_PLAYERS).optional(),
  baseMatchId: z.string().refine(isArtifactId).optional(),
}).refine(({ aiUserIds, seats }) => Boolean(aiUserIds) !== Boolean(seats));
const WRITE_SCHEMA = z.object({ source: z.string(), summary: z.string() });
const SUMMARY_SCHEMA = z.object({ summary: z.string() });
const HASH_SCHEMA = z.string().regex(SOURCE_HASH_PATTERN);
const EDIT_SCHEMA = z.object({ hash: HASH_SCHEMA, before: z.string().min(1), after: z.string(), summary: z.string() });
const SUBMISSION_SCHEMA = z.object({ hash: HASH_SCHEMA });
const SUBMISSION_COMPARISON_SCHEMA = z.object({ fromHash: HASH_SCHEMA, toHash: HASH_SCHEMA });
const SUBMISSION_LIST_SCHEMA = z.object({ offset: z.int().nonnegative().default(0) });
const SUBMISSIONS_PER_PAGE = 10;
/** 任务与接口返回的业务提示。 */
const AGENT_LAB_MESSAGE = {
  originRejected: '请求来源无效',
  jsonRequired: '请提交 JSON',
  requestTooLarge: '请求内容过长',
  invalidJson: '请求 JSON 无效',
  loginRequired: '请先登录',
  unknownRoute: '未知操作',
  unsupportedMethod: '不支持此请求方法',
  invalidOffset: '任务分页参数无效',
  invalidCursor: '事件游标无效',
  runNotFound: '任务不存在',
  inputUnavailable: '该历史任务未保存参数，当前配置也无法重建。',
  replayNotFound: '对局不存在',
  invalidParams: '提交的游戏、AI 用户或测试参数无效',
  requestFailed: 'Agent 实验台处理请求失败',
  missingProfile: 'AI 用户未关联唯一的基础资料，请通过管理页面创建相应角色',
  stopping: '服务器正在停止',
  activeRun: '你已有正在运行的 Agent 任务',
  runsFull: '运行任务已满',
  unknownGame: '未配置所选游戏',
  unknownGameConfiguration: '所选游戏规则已不可用，请重新选择。',
  unknownAiUser: '数据库中没有该 AI 用户',
  stopped: '服务器正在停止，Agent 任务已中断',
  timedOutWithoutSubmission: 'Agent 工作时间已用完，尚未形成有效提交',
  noSubmission: 'Agent 已停止，尚未提交 Bot',
  noPassedSubmission: 'Agent 已停止，尚未提交通过对照的 Bot',
  executionFailed: 'Agent 执行失败，请查看工作记录',
  noTestedSubmission: '测试额度已用完，且未提交通过测试的 Bot',
  activeTest: '你已有正在模拟的对局',
  noExecutor: '当前游戏没有已配置的对局执行器',
  matchNotFound: '比赛不存在',
  duplicatePlayers: '同一位 AI 选手只能报名一次',
  activeMatch: '你已有正在编写 Bot 的比赛',
  matchNotReady: '所有选手提交 Bot 后才能模拟比赛',
  matchCancelled: '比赛已取消，无法模拟。可沿用规则和选手重新比赛。',
} as const;

/** 一个游戏的工作区资料及对局执行能力。 */
type GameRuntime = ReturnType<typeof createSnakeRuntime> | ReturnType<typeof createTankRuntime>;
/** 在启动时已校验规则并绑定执行器的单项游戏配置。 */
type ConfiguredGame = Pick<GameDefinition, 'id' | 'name' | 'matchesPerTest'> & {
  /** 正式比赛的预设规则。 */
  rules: object;
  /** 对应的评测环境和模拟执行器。 */
  runtime: GameRuntime;
};
/** 沿用贪吃蛇既有路径，按游戏分开处理查询和归档。 */
const MATCH_ROUTES = new Map<string, CompetitionGame>([
  [AGENT_LAB_API.matches, SNAKE01_MATCH.gameId], [AGENT_LAB_API.tankMatches, TANK_GAME],
]);
/** 按游戏配置选择相应的可信适配器。 */
const GAME_FACTORIES = new Map<string, (settings: unknown) => GameRuntime>([
  [SNAKE01_MATCH.gameId, createSnakeRuntime], [TANK_GAME, createTankRuntime],
]);

/** 为任务保存一条可追溯的 Agent 操作记录。 */
type RecordAgentEvent = (type: string, data: object) => void | Promise<void>;

/** 一份已持久化的有效提交及其说明。 */
interface BotSubmission {
  /** 指向当前工作区中的不可变源码快照。 */
  hash: string;
  /** 提交者说明该版本的策略和表现。 */
  summary: string;
}

/** 同场 Agent 共用的取消信号。 */
interface MatchExecution {
  /** 比赛编号，用于标记终止原因。 */
  id: string;
  /** 一个席位无法提交时通知其余席位。 */
  controller: AbortController;
}

/** 报名后的待执行席位。 */
interface PendingMatchRun {
  /** 所属比赛。 */
  match: MatchExecution;
  /** 在公共并发额度内启动，取消时仅记录终态。 */
  launch: () => void;
}

/** 根据任务状态汇总比赛可用性。 */
function competitionStatus(activeCount: number, failedCount: number) {
  if (failedCount) return COMPETITION_STATUS.cancelled;
  return activeCount ? COMPETITION_STATUS.running : COMPETITION_STATUS.ready;
}

/** 将工作记录投影为比赛页日常查看的自然语言和工具步骤。 */
function summarizeAgentEvent(event: { id: number; type: string; created_at: string; data: Record<string, unknown> }) {
  const { type, id, created_at, data } = event;
  const summary = { id, type, created_at };
  const text = (value: unknown) => typeof value === 'string' && value ? { ...summary, text: value } : undefined;
  switch (type) {
    case AGENT_EVENT.textDelta:
    case AGENT_EVENT.reasoningDelta: return text(data.text ?? data.textDelta);
    case AGENT_EVENT.toolCall: return typeof data.toolName === 'string' ? { ...summary, toolName: data.toolName } : undefined;
    case AGENT_EVENT.modelRetry:
    case AGENT_EVENT.status: return text(data.message);
    case AGENT_EVENT.final: return text(data.error || data.message || (data.status === AGENT_RUN_STATUS.completed ? '选手已完成提交。' : '任务结束。'));
    case AGENT_EVENT.submission: return text(data.restored ? '已回滚到历史提交。'
      : data.tested === false ? '已保存提交。' : '已保存通过测试的提交。');
    case AGENT_EVENT.finalized: return text('选手已确认交卷。');
  }
}

/** 带 HTTP 状态的业务错误，消息可安全发给发起者。 */
class AgentLabError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** 将对象编码成统一的私有 API 响应。 */
function response(statusCode: number, payload: object): HTTPResponse {
  return { statusCode, headers: JSON_HEADERS, body: JSON.stringify(payload) };
}

/** 对 POST 请求检查来源、类型和体积。 */
async function readJsonBody(request: IncomingMessage, maxRequestBytes: number): Promise<unknown> {
  const { origin, host, 'sec-fetch-site': fetchSite, 'content-type': contentType } = request.headers;
  if (fetchSite === CROSS_SITE_REQUEST || (origin && URL.parse(origin)?.host !== host)) {
    throw new AgentLabError(HTTP_STATUS.forbidden, AGENT_LAB_MESSAGE.originRejected);
  }
  if (contentType?.split(';', 1)[0].trim().toLowerCase() !== JSON_MEDIA_TYPE) {
    throw new AgentLabError(HTTP_STATUS.unsupportedMediaType, AGENT_LAB_MESSAGE.jsonRequired);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxRequestBytes) {
      request.resume();
      throw new AgentLabError(HTTP_STATUS.payloadTooLarge, AGENT_LAB_MESSAGE.requestTooLarge);
    }
    chunks.push(bytes);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString(UTF8_ENCODING)); }
  catch { throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.invalidJson); }
}

/** 管理网页任务、工作区、日志和模拟回放。 */
class AgentLab {
  private readonly agents = getAgentManager();
  private readonly catalog = this.agents.getGameCatalog();
  private readonly sqlite = getSqliteManager();
  private readonly logger = getLogManager();
  private readonly activeRuns = new Map<string, { task: Promise<void>; controller: AbortController; countdown: AgentCountdown }>();
  private readonly labOwners = new Set<number>();
  private readonly matchOwners = new Set<number>();
  private readonly pendingRuns: PendingMatchRun[] = [];
  private readonly shutdownSignal = new AbortController();
  private readonly games = new Map<string, Map<string, ConfiguredGame>>();
  private readonly manualTests = new Set<number>();
  /** 固定对照逐个执行，以免模型同时到达评测步骤时互相影响单回合限时。 */
  private benchmarkTail = Promise.resolve();
  private activeTests = 0;
  private shuttingDown = false;

  /** 检查各游戏的执行器，并为进程中断的历史任务保留终态。 */
  public constructor() {
    registerTankAgent(this.catalog);
    for (const [gameId, entries] of this.catalog.games) {
      const factory = GAME_FACTORIES.get(gameId);
      if (!factory) throw new Error(`缺少 ${gameId} 的 Agent 对局执行器`);
      const configurations = new Map<string, ConfiguredGame>();
      for (const { id, name, matchesPerTest, rules: rawRules, simulation } of entries.values()) {
        const runtime = factory(simulation);
        const rules = runtime.readRules(rawRules);
        const issue = runtime.rosterError(rules);
        if (issue) throw new Error(`游戏规则 ${gameId}/${id} 无效：${issue}`);
        configurations.set(id, { id, name, matchesPerTest, rules, runtime });
      }
      this.games.set(gameId, configurations);
    }
    this.sqlite.agentRuns.interruptAgentRuns();
  }

  /** 校验登录状态并分发当前用户的任务操作。 */
  public async handle(request: IncomingMessage, url: URL): Promise<HTTPResponse> {
    const principal = getLoginManager().getAuthenticatedUser(request);
    if (!principal) return response(HTTP_STATUS.unauthorized, { error: AGENT_LAB_MESSAGE.loginRequired });
    const { maxRequestBytes, runPageSize } = this.catalog.settings.http;
    try {
      const parts = url.pathname.slice(API_ROOT.length + 1).split('/');
      if (request.method === HTTP_METHOD.get && parts.length === 1 && parts[0] === AGENT_LAB_API.options) {
        return response(HTTP_STATUS.ok, this.options());
      }
      const game = MATCH_ROUTES.get(parts[0]);
      if (game) return await this.handleMatch(game, principal.user_id, request, url, parts);
      if (parts[0] !== AGENT_LAB_API.runs) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.unknownRoute);
      if (parts.length === 1) {
        if (request.method === HTTP_METHOD.get) {
          const offset = Number(url.searchParams.get(AGENT_LAB_API.offsetParam) ?? 0);
          if (!Number.isSafeInteger(offset) || offset < 0) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.invalidOffset);
          const runs = this.sqlite.agentRuns.listAgentRuns(principal.user_id, offset, runPageSize + 1);
          return response(HTTP_STATUS.ok, { runs: runs.slice(0, runPageSize), hasMore: runs.length > runPageSize });
        }
        if (request.method === HTTP_METHOD.post) {
          const params = START_SCHEMA.parse(await readJsonBody(request, maxRequestBytes));
          return response(HTTP_STATUS.accepted, this.startRun(principal.user_id, params));
        }
        throw new AgentLabError(HTTP_STATUS.methodNotAllowed, AGENT_LAB_MESSAGE.unsupportedMethod);
      }

      const run = this.sqlite.agentRuns.findAgentRun(parts[1], principal.user_id);
      if (!run) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.runNotFound);
      if (parts.length === 2 && request.method === HTTP_METHOD.get) {
        return response(HTTP_STATUS.ok, { run, ...this.readRunEvents(run.id, url) });
      }
      if (parts.length === 3 && parts[2] === AGENT_LAB_API.input && request.method === HTTP_METHOD.get) {
        return response(HTTP_STATUS.ok, this.readAgentInput(run));
      }
      if (parts.length === 3 && parts[2] === AGENT_LAB_API.source && request.method === HTTP_METHOD.get) {
        const { source } = await this.readSubmission(run);
        return response(HTTP_STATUS.ok, { source, hash: run.source_hash });
      }
      if (parts[2] === AGENT_LAB_API.tests) {
        if (parts.length === 3 && request.method === HTTP_METHOD.post) {
          const params = MATCH_SCHEMA.parse(await readJsonBody(request, maxRequestBytes));
          return response(HTTP_STATUS.ok, await this.runManualTest(run, params.mode, params.seed));
        }
        if (parts.length === 4 && request.method === HTTP_METHOD.get && isArtifactId(parts[3])) {
          const workspace = await this.openWorkspace(run.id);
          try {
            const json = await workspace.readReplay(parts[3]);
            const runtime = selectGameConfiguration(this.games.get(run.game))?.runtime;
            const body = runtime ? runtime.addReplayIdentity(json, this.getReplayIdentity(run)) : json;
            return { statusCode: HTTP_STATUS.ok, headers: JSON_HEADERS, body };
          }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code === FILE_NOT_FOUND) {
              throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.replayNotFound);
            }
            throw error;
          }
        }
      }
      throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.unknownRoute);
    } catch (error) {
      if (error instanceof z.ZodError) return response(HTTP_STATUS.badRequest, { error: AGENT_LAB_MESSAGE.invalidParams });
      if (error instanceof AgentLabError) return response(error.status, { error: error.message });
      this.logger.error(LOG_SOURCE, 'Agent 实验台请求失败', { ownerId: principal.user_id, method: request.method, error });
      return response(HTTP_STATUS.internalServerError, { error: AGENT_LAB_MESSAGE.requestFailed });
    }
  }

  /** 停止模型调用与测试，并等待记录落库。 */
  public async stop(): Promise<void> {
    this.shuttingDown = true;
    this.logger.info(LOG_SOURCE, 'Agent 工作台开始停机', {
      queuedRunCount: this.pendingRuns.length, activeRunCount: this.activeRuns.size, activeTestCount: this.activeTests,
    });
    this.shutdownSignal.abort();
    for (const { launch } of this.pendingRuns.splice(0)) launch();
    for (const { controller } of this.activeRuns.values()) controller.abort();
    await Promise.allSettled([...this.activeRuns.values()].map(({ task }) => task));
    this.logger.info(LOG_SOURCE, 'Agent 工作台停机处理已完成');
  }

  /** 实验台与比赛只展示每个后端首个可用的模型。 */
  private options() {
    const aiUsers = this.sqlite.listUsers().filter(user => user.role === EUserRole.AIAgent).map(user => {
      const models: Partial<Record<SeatRuntime, string>> = {};
      const subscriptionRuntimes: SeatRuntime[] = [];
      for (const backend of Object.values(AGENT_RUNTIME)) {
        const candidate = this.agents.candidates(user.id, backend)[0];
        if (candidate?.subscription) subscriptionRuntimes.push(backend);
        if (candidate) models[backend] = candidate.subscription ? 'Codex 订阅 · ' + candidate.model : candidate.model;
      }
      const runtime = this.preferredRuntime(user, models);
      const model = models[runtime];
      return { id: user.id, name: user.nickname, avatarPath: user.avatar_path, models, subscriptionRuntimes, runtime, model,
        available: Boolean(model), reason: model ? undefined : '请管理员配置模型和凭据' };
    });
    const games = [...this.games].map(([id, configurations]) => {
      const { name, matchesPerTest } = configurations.values().next().value!;
      return { id, name, matchesPerTest };
    });
    return { aiUsers, games };
  }

  /** 兼容旧的默认后端设置，未配置时优先 Mastra。 */
  private preferredRuntime(user: UserRow, models: Partial<Record<SeatRuntime, unknown>>) {
    const defaults = this.catalog.settings.agentRuntimes;
    const preferred = Object.hasOwn(defaults, user.username) ? defaults[user.username] : AGENT_RUNTIME.mastra;
    return models[preferred] ? preferred : models.mastra ? AGENT_RUNTIME.mastra : AGENT_RUNTIME.codex;
  }

  /** 查询一页工作记录，游标在实验台和比赛中行为一致。 */
  private readRunEvents(runId: string, url: URL) {
    const after = Number(url.searchParams.get(AGENT_LAB_API.afterParam) ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.invalidCursor);
    const { eventPageSize } = this.catalog.settings.http;
    const entries = this.sqlite.agentRuns.listAgentEvents(runId, after, eventPageSize + 1);
    const page = entries.slice(0, eventPageSize);
    return {
      hasMore: entries.length > eventPageSize, nextAfter: page.at(-1)?.id ?? after,
      events: page.map((event) => ({ ...event, data: JSON.parse(event.data) }))
    };
  }

  /** 登录用户只能查询或模拟自己发起的比赛。 */
  private async handleMatch(game: CompetitionGame, owner: number, request: IncomingMessage, url: URL, parts: string[]): Promise<HTTPResponse> {
    const configurations = this.games.get(game);
    const defaultConfig = selectGameConfiguration(configurations);
    if (!configurations || !defaultConfig) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.noExecutor);
    const { http: { maxRequestBytes } } = this.catalog.settings;
    if (parts.length === 1) {
      if (request.method === HTTP_METHOD.get) {
        return response(HTTP_STATUS.ok, {
          game, defaults: defaultConfig.rules, maxTurns: defaultConfig.runtime.maxTurns,
          configurations: [...configurations.values()].map(({ id, name, rules, runtime }) => ({ id, name, rules, maxTurns: runtime.maxTurns })),
          aiUsers: this.options().aiUsers.filter(item => item.available),
        });
      }
      if (request.method === HTTP_METHOD.post) {
        const params = COMPETITION_SCHEMA.parse(await readJsonBody(request, maxRequestBytes));
        const base = params.baseMatchId ? (await this.openOwnedMatch(game, params.baseMatchId, owner)).record : undefined;
        const config = selectGameConfiguration(configurations, params.configId ?? base?.configuration?.id);
        if (!config) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.unknownGameConfiguration);
        const originalMatch = params.configId === undefined || params.configId === base?.configuration?.id ? base : undefined;
        const rules = config.runtime.readRules(params.rules ?? originalMatch?.rules ?? config.rules);
        const maxTurns = originalMatch?.maxTurns ?? config.runtime.maxTurns;
        const ids = params.aiUserIds ?? params.seats!.map(seat => seat.aiUserId);
        return response(HTTP_STATUS.accepted, await this.startMatch(game, owner, config, rules, ids, maxTurns, params.seats));
      }
    }
    const [, id, collection, artifactId] = parts;
    if (parts.length === 2 && id === AGENT_LAB_API.history && request.method === HTTP_METHOD.get) {
      const offset = Number(url.searchParams.get(AGENT_LAB_API.offsetParam) ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.invalidOffset);
      const { runPageSize } = this.catalog.settings.http;
      const page = matchHistory().list(owner, game, offset, runPageSize + 1);
      const matches = page.slice(0, runPageSize).map(({ activeCount, failedCount, ...entry }) =>
      ({ ...entry, status: competitionStatus(activeCount, failedCount) }));
      return response(HTTP_STATUS.ok, { matches, hasMore: page.length > runPageSize });
    }
    if (!id || !isArtifactId(id)) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.matchNotFound);
    try {
      const archive = await this.openOwnedMatch(game, id, owner);
      if (parts.length === 2 && request.method === HTTP_METHOD.get) {
        const { rules, maxTurns, createdAt, players, configuration } = archive.record;
        const participants = players.map(({ input, ...profile }) => {
          const run = this.sqlite.agentRuns.findAgentRun(input.id, owner, id);
          return {
            ...profile, runtime: input.runtime ?? 'mastra', model: run?.model.slice(run.model.indexOf(MODEL_ID_SEPARATOR) + 1) ?? input.model.name,
            subscription: run?.model.startsWith('codex:') ?? Boolean(input.codexAccount),
            runId: input.id, status: run?.status ?? AGENT_RUN_STATUS.interrupted, error: run?.error,
            countdown: this.readCountdown(input, run),
          };
        });
        const failure = participants.find(({ status }) => status === AGENT_RUN_STATUS.failed)
          ?? participants.find(({ status }) => status === AGENT_RUN_STATUS.interrupted);
        const active = participants.some(({ status }) => status === AGENT_RUN_STATUS.running || status === AGENT_RUN_STATUS.queued);
        return response(HTTP_STATUS.ok, {
          game, id, rules, maxTurns, createdAt, players: participants,
          configuration: configuration ? { id: configuration.id, name: configuration.name } : null,
          status: competitionStatus(Number(active), Number(Boolean(failure))),
          cancellation: failure ? { player: failure.name, message: failure.error ?? AGENT_LAB_MESSAGE.executionFailed } : null,
          simulation: await archive.readLatestSimulation()
        });
      }
      if (parts.length === 5 && collection === AGENT_LAB_API.players && parts[4] === AGENT_LAB_API.source
        && request.method === HTTP_METHOD.get && isArtifactId(artifactId)) {
        const run = this.sqlite.agentRuns.findAgentRun(artifactId, owner, id);
        if (!run || run.game !== game) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.runNotFound);
        if (run.status !== AGENT_RUN_STATUS.completed || !run.source_hash) {
          throw new AgentLabError(HTTP_STATUS.conflict, toolFeedback.lab.missingSubmission);
        }
        const workspace = await archive.openPlayer(run.id);
        return response(HTTP_STATUS.ok, { source: await workspace.readFinal(run.source_hash), hash: run.source_hash });
      }
      const rawEvents = parts.length === 5 && parts[4] === AGENT_LAB_API.events;
      if ((parts.length === 4 || rawEvents) && collection === AGENT_LAB_API.players && request.method === HTTP_METHOD.get) {
        const run = this.sqlite.agentRuns.findAgentRun(artifactId, owner, id);
        if (!run) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.runNotFound);
        const { events, ...page } = this.readRunEvents(run.id, url);
        return response(HTTP_STATUS.ok, {
          status: run.status, ...page,
          events: rawEvents ? events : events.map(summarizeAgentEvent).filter(Boolean)
        });
      }
      if (collection === AGENT_LAB_API.replays) {
        if (parts.length === 3 && request.method === HTTP_METHOD.post) {
          const body = await readJsonBody(request, maxRequestBytes);
          const { configuration, players } = archive.record;
          const runtime = configuration ? GAME_FACTORIES.get(game)!(configuration.simulation) : defaultConfig.runtime;
          const requestOptions = runtime.readRematch(body);
          const rules = runtime.readRules(requestOptions.rules ?? archive.record.rules);
          const issue = runtime.rosterError(rules, players.length);
          if (issue) throw new AgentLabError(HTTP_STATUS.badRequest, issue);
          return response(HTTP_STATUS.ok, await this.runCompetition(archive, runtime, rules, requestOptions.seed));
        }
        if (parts.length === 4 && isArtifactId(artifactId) && request.method === HTTP_METHOD.get) {
          return { statusCode: HTTP_STATUS.ok, headers: JSON_HEADERS, body: await archive.readReplay(artifactId) };
        }
        if (defaultConfig.runtime.keepHistory && parts.length === 5 && parts[4] === AGENT_LAB_API.summary
          && isArtifactId(artifactId) && request.method === HTTP_METHOD.get) {
          const simulation = await archive.readSimulation(artifactId);
          if (!simulation.summary) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.replayNotFound);
          return response(HTTP_STATUS.ok, simulation);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === FILE_NOT_FOUND) {
        throw new AgentLabError(HTTP_STATUS.notFound, collection === AGENT_LAB_API.replays ? AGENT_LAB_MESSAGE.replayNotFound : AGENT_LAB_MESSAGE.matchNotFound);
      }
      throw error;
    }
    throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.unknownRoute);
  }

  /** 排队时返回原始额度，执行时读取独立时钟，终态使用已冻结的读数。 */
  private readCountdown(input: GameAgentInput, run?: AgentRunRow): AgentCountdownSnapshot | undefined {
    const { timeLimitSeconds } = input.runOptions;
    if (!timeLimitSeconds) return undefined;
    const active = this.activeRuns.get(input.id);
    if (active) return active.countdown.snapshot();
    const remainingMs = run?.status === AGENT_RUN_STATUS.queued ? timeLimitSeconds * MILLISECONDS_PER_SECOND : run?.remaining_ms;
    return remainingMs == null ? undefined : { remainingMs, paused: false };
  }

  /** 打开比赛并按账号核对归档归属。 */
  private async openOwnedMatch(game: CompetitionGame, id: string, owner: number) {
    try {
      const match = await MatchArchive.open(game, id, this.catalog.settings.maxSourceBytes);
      if (match.record.owner === owner && match.record.players.every(player => player.input.game === game)) return match;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== FILE_NOT_FOUND) throw error;
    }
    throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.matchNotFound);
  }

  /** 固定一场比赛的规则和参赛人。各席位随后按照公共运行额度编写 Bot。 */
  private async startMatch(game: CompetitionGame, owner: number, config: ConfiguredGame, rules: object, aiUserIds: number[], maxTurns: number,
    seats?: z.infer<typeof SEAT_SCHEMA>[]) {
    const { runtime } = config;
    if (this.shuttingDown) throw new AgentLabError(HTTP_STATUS.serviceUnavailable, AGENT_LAB_MESSAGE.stopping);
    if (this.matchOwners.has(owner)) throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.activeMatch);
    if (this.matchOwners.size >= this.catalog.settings.maxConcurrentRuns) throw new AgentLabError(HTTP_STATUS.tooManyRequests, AGENT_LAB_MESSAGE.runsFull);
    if (new Set(aiUserIds).size !== aiUserIds.length) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.duplicatePlayers);
    const issue = runtime.rosterError(rules, aiUserIds.length);
    if (issue) throw new AgentLabError(HTTP_STATUS.badRequest, issue);

    const competitionPrompt = this.catalog.settings.prompts.competition;
    const record: MatchRecord = {
      id: randomUUID(), owner, createdAt: new Date().toISOString(), rules, maxTurns,
      configuration: { id: config.id, name: config.name, simulation: runtime.simulation },
      players: aiUserIds.map((aiUserId, index) => {
        const user = this.requireAiUser(aiUserId);
        const seat = seats?.[index];
        const profile = this.selectProfile(user, seat?.runtime);
        const input = this.agents.getGameAgentInput(game, { id: randomUUID(), name: user.nickname, ...profile }, config.id);
        const prompt = runtime.competitionPrompt(rules, aiUserIds.length, index, maxTurns, competitionPrompt);
        input.runOptions.taskPrompt = [input.runOptions.taskPrompt, prompt].join(LLM_CONSTANTS.text.separator);
        return { id: aiUserId, username: user.username, name: user.nickname, avatarPath: user.avatar_path, input };
      }),
    };
    this.matchOwners.add(owner);
    try {
      const { agents } = await MatchArchive.create(game, record, this.catalog.settings.maxSourceBytes);
      const queued = record.players.map(({ id, input }) => ({ game: input.game, aiUserId: id, ...input.model, task: input.runOptions.taskPrompt }));
      await Promise.all(agents.map((workspace, index) => workspace.appendWorkEvent({ type: AGENT_EVENT.queued, data: queued[index], created_at: record.createdAt })));
      if (this.shuttingDown) throw new AgentLabError(HTTP_STATUS.serviceUnavailable, AGENT_LAB_MESSAGE.stopping);
      this.sqlite.agentRuns.createAgentRuns(record.players.map(({ id, name, username, input }) =>
        [input.id, owner, id, name, input.game, [input.model.provider, input.model.name].join(MODEL_ID_SEPARATOR), username, JSON.stringify(input), record.id]), queued);
      const match = { id: record.id, controller: new AbortController() };
      const jobs = record.players.map(({ input }, index) => new Promise<void>((resolve, reject) => {
        const launch = bindLogRequestId(() => {
          void this.launchAgent(input, runtime, agents[index], match).then(resolve, reject);
        });
        this.pendingRuns.push({ match, launch });
      }));
      void Promise.allSettled(jobs).then(() => this.matchOwners.delete(owner));
      this.logger.info(LOG_SOURCE, '编程比赛已创建', { game, matchId: record.id, ownerId: owner, playerCount: record.players.length });
      this.launchPendingRuns();
      return { id: record.id };
    } catch (error) {
      this.matchOwners.delete(owner);
      throw error;
    }
  }

  /** 读取每个席位的提交，在可信执行器中模拟并持久化录像。 */
  private async runCompetition(archive: MatchArchive, runtime: GameRuntime, rules: object, seed = randomInt(MATCH_SEED_RANGE)) {
    const { id, owner, maxTurns, players } = archive.record;
    if (this.manualTests.has(owner)) throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.activeTest);
    const runs = players.map(({ input }) => this.sqlite.agentRuns.findAgentRun(input.id, owner, id));
    if (runs.some((run) => !run || run.status === AGENT_RUN_STATUS.failed || run.status === AGENT_RUN_STATUS.interrupted)) {
      throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.matchCancelled);
    }
    if (runs.some((run) => run?.status !== AGENT_RUN_STATUS.completed || !run.source_hash)) {
      throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.matchNotReady);
    }
    this.manualTests.add(owner);
    try {
      return await this.withTestSlot(async () => {
        const simulation = await archive.createSimulation(runtime.keepHistory);
        const { botInterface } = await runtime.readSpec();
        let result;
        try {
          const bots = await Promise.all(players.map(async ({ input, username, name }, index) => {
            const workspace = await archive.openPlayer(input.id);
            const source = await workspace.readFinal(runs[index]!.source_hash!);
            return { playerId: input.id, username, nickname: name, source };
          }));
          const signal = AbortSignal.any([this.shutdownSignal.signal, AbortSignal.timeout(this.catalog.settings.runTimeoutMs)]);
          result = await runtime.simulateMatch(bots, botInterface, rules, maxTurns, seed, signal);
        } catch (cause) {
          const error = cause instanceof Error ? cause : new Error(String(cause));
          await simulation.finish(seed, error);
          this.logger.warn(LOG_SOURCE, '编程比赛模拟失败', { matchId: id, simulationId: simulation.id, error: error.message });
          throw new AgentLabError(HTTP_STATUS.unprocessableContent, error.message);
        }
        return simulation.finish(seed, result);
      });
    } finally {
      this.manualTests.delete(owner);
    }
  }

  /** 从该 AI 用户的有序连接中挑选第一个兼容项。 */
  private selectProfile(user: UserRow, requested?: SeatRuntime) {
    const first = { mastra: this.agents.candidates(user.id, 'mastra')[0], codex: this.agents.candidates(user.id, 'codex')[0] };
    const runtime = requested ?? this.preferredRuntime(user, first);
    const candidate = first[runtime];
    if (!candidate) throw new AgentLabError(HTTP_STATUS.badRequest, '该 AI 用户没有适用于所选后端的模型连接');
    return this.agents.profile(user.id, runtime, candidate);
  }

  /** 读取创建时的参数，对尚无快照的旧任务提供当前配置。 */
  private readAgentInput(run: AgentRunRow) {
    const saved = this.sqlite.agentRuns.findAgentRunInput(run.id, run.owner_id);
    if (saved) return { input: JSON.parse(saved) as GameAgentInput, recorded: true };
    const separator = run.model.indexOf(MODEL_ID_SEPARATOR);
    if (separator <= 0) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.inputUnavailable);
    const identity = {
      id: run.id,
      name: run.ai_name,
      provider: run.model.slice(0, separator),
      model: run.model.slice(separator + MODEL_ID_SEPARATOR.length),
    };
    try { return { input: this.agents.getGameAgentInput(run.game, identity), recorded: false }; }
    catch { throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.inputUnavailable); }
  }

  /** 保留提交记录后立即返回任务 ID，模型调用在后台继续。 */
  private startRun(owner: number, { aiUserId, game, runtime }: z.infer<typeof START_SCHEMA>) {
    if (this.shuttingDown) throw new AgentLabError(HTTP_STATUS.serviceUnavailable, AGENT_LAB_MESSAGE.stopping);
    if (this.labOwners.has(owner)) throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.activeRun);
    if (this.activeRuns.size >= this.catalog.settings.maxConcurrentRuns) throw new AgentLabError(HTTP_STATUS.tooManyRequests, AGENT_LAB_MESSAGE.runsFull);
    const config = selectGameConfiguration(this.games.get(game));
    if (!config) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.unknownGame);
    const user = this.requireAiUser(aiUserId);
    const profile = this.selectProfile(user, runtime);
    const id = randomUUID();
    const input = this.agents.getGameAgentInput(game, { id, name: user.nickname, ...profile });
    const model = [profile.provider, profile.model].join(MODEL_ID_SEPARATOR);
    this.sqlite.agentRuns.createAgentRun(id, owner, user.id, user.nickname, game, model, user.username, JSON.stringify(input));
    this.sqlite.agentRuns.appendAgentEvent(id, AGENT_EVENT.queued, { game, ...profile, task: input.runOptions.taskPrompt });
    this.labOwners.add(owner);
    this.logger.info(LOG_SOURCE, 'Agent 任务已创建', { runId: id, ownerId: owner, game, ...profile });
    void this.launchAgent(input, config.runtime).finally(() => this.labOwners.delete(owner));
    return { id };
  }

  /** 校验报名账号的系统角色。 */
  private requireAiUser(id: number) {
    const user = this.sqlite.findUserById(id);
    if (!user || user.role !== EUserRole.AIAgent) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.unknownAiUser);
    return user;
  }

  /** 启动一项已登记的任务。比赛可指定独立工作区。 */
  private launchAgent(input: GameAgentInput, runtime: GameRuntime, workspace?: AgentWorkspace, match?: MatchExecution): Promise<void> {
    const { id } = input;
    const controller = new AbortController();
    const countdown = new AgentCountdown(input.runOptions.timeLimitSeconds);
    if (this.shuttingDown) controller.abort();
    const task = this.runAgent(input, runtime, countdown, controller.signal, workspace, match?.controller.signal)
      .then((outcome) => {
        if (match && outcome.status === AGENT_RUN_STATUS.failed) this.cancelMatch(match, input.name, outcome.failure);
      })
      .catch((error) => {
        this.logger.error(LOG_SOURCE, '记录 Agent 任务终态失败', { runId: id, error });
        const status = this.shuttingDown ? AGENT_RUN_STATUS.interrupted : AGENT_RUN_STATUS.failed;
        this.sqlite.agentRuns.finishAgentRun(id, status, null, null, AGENT_LAB_MESSAGE.executionFailed, countdown.stop().remainingMs);
        if (match && status === AGENT_RUN_STATUS.failed) this.cancelMatch(match, input.name, AGENT_LAB_MESSAGE.executionFailed);
      })
      .finally(() => {
        this.activeRuns.delete(id);
        this.launchPendingRuns();
      });
    this.activeRuns.set(id, { task, controller, countdown });
    return task;
  }

  /** 按公共的并发额度启动已排队的比赛席位。 */
  private launchPendingRuns(): void {
    while (!this.shuttingDown && this.activeRuns.size < this.catalog.settings.maxConcurrentRuns && this.pendingRuns.length) {
      this.pendingRuns.shift()!.launch();
    }
  }

  /** 保留首个无法继续的原因，并停止同场已启动及排队的 Agent。 */
  private cancelMatch(match: MatchExecution, player: string, failure: string | null) {
    if (match.controller.signal.aborted) return;
    const message = `比赛已取消：${player} 无法完成提交。${failure ?? ''}`;
    this.logger.warn(LOG_SOURCE, '编程比赛已取消', { matchId: match.id, player, reason: failure });
    match.controller.abort(new Error(message));
    for (let index = this.pendingRuns.length - 1; index >= 0; index--) {
      if (this.pendingRuns[index].match === match) this.pendingRuns.splice(index, 1)[0].launch();
    }
  }

  /** 运行 Agent 并保存流式工具、消息和终态。 */
  private async runAgent(input: GameAgentInput, runtime: GameRuntime, countdown: AgentCountdown,
    shutdownSignal: AbortSignal, matchWorkspace?: AgentWorkspace,
    matchSignal?: AbortSignal) {
    const { id, runOptions } = input;
    const { taskPrompt, matchesPerTest } = runOptions;
    const testsEnabled = matchesPerTest >= 1;
    const signal = matchSignal ? AbortSignal.any([shutdownSignal, matchSignal]) : shutdownSignal;
    const configuredTools = Object.entries(input.tools);
    const toolsAfterTimeout = configuredTools.filter(([, tool]) => tool.allowAfterTimeout).map(([id]) => id);
    const submitToolId = configuredTools.find(([, tool]) => tool.handler === AGENT_TOOL.submitBot)?.[0];
    const finalizeToolId = configuredTools.find(([, tool]) => tool.handler === AGENT_TOOL.finalizeBot)?.[0];
    let submitted: BotSubmission | undefined;
    let finalText = '';
    let failure: string | null = null;
    let usedLastSubmission = false;
    let archiveWrites = Promise.resolve();
    const recordEvent: RecordAgentEvent = (type, data) => {
      if (!matchWorkspace) return this.sqlite.agentRuns.appendAgentEvent(id, type, data);
      const write = archiveWrites.then(async () => {
        await matchWorkspace.appendWorkEvent({ type, data, created_at: new Date().toISOString() });
        this.sqlite.agentRuns.appendAgentEvent(id, type, data);
      });
      archiveWrites = write.catch(() => undefined);
      return write;
    };
    try {
      signal.throwIfAborted();
      this.sqlite.agentRuns.startAgentRun(id);
      await recordEvent(AGENT_EVENT.running, { runtime: input.runtime ?? 'mastra' });
      const workspace = matchWorkspace ?? await this.openWorkspace(id, true);
      const tools = this.createTools(id, runtime, workspace, runOptions, countdown, signal,
        (value) => {
          this.sqlite.agentRuns.saveAgentSubmission(id, value.hash, value.summary);
          submitted = value;
        }, recordEvent);
      // 由这一层统一处理重试，同一个工作区、提交和测试计数跨模型请求保留。
      const candidates = this.agents.candidates(input.aiUserId!, input.runtime);
      if (!candidates.length) throw new Error('用户模型连接已移除');
      let index = 0;
      let retries = 0;
      const { retry } = this.catalog.settings.prompts;
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        let prompt = taskPrompt;
        if (attempt > 0) {
          const { remainingBatches, hasDraft } = tools.state();
          const testStatus = testsEnabled
            ? renderAgentText(retry.remainingTests, { remainingBatches: remainingBatches ?? retry.unlimitedTests })
            : retry.testsDisabled;
          const resume = retry.resume + testStatus + (hasDraft ? retry.draft : '')
            + (submitted ? retry.submitted : retry.noSubmission);
          prompt = [taskPrompt, resume].join(LLM_CONSTANTS.text.separator);
        }
        try {
          const candidate = candidates[index];
          if (!this.sqlite.models.hasRoute(input.aiUserId!, candidate)) throw new Error('用户模型连接已移除');
          const profile = this.agents.profile(input.aiUserId!, input.runtime, candidate);
          const current = this.agents.getGameAgentInput(input.game, { id, name: input.name, ...profile }, input.configId);
          current.runOptions = runOptions;
          if (index || current.model.provider !== input.model.provider || current.model.name !== input.model.name) {
            this.sqlite.agentRuns.updateAgentModel(id, [profile.provider, profile.model].join(MODEL_ID_SEPARATOR), JSON.stringify(current));
            await recordEvent(AGENT_EVENT.status, { runtime: input.runtime, provider: profile.provider, model: profile.model });
          }
          const agent = await this.agents.createGameSession({ ...current, maxRetries: 0 },
            { handlers: tools.handlers, countdown }, candidate.keyId);
          const result = await agent.generate(prompt, {
            onEvent: recordEvent,
            abortSignal: signal,
            prepareStep: () => {
              const state = tools.state();
              if (state.finalized) return { toolChoice: LLM_CONSTANTS.toolChoice.none };
              const available = countdown.snapshot().remainingMs === 0 ? toolsAfterTimeout : undefined;
              const toolName = !submitted && state.readyToSubmit ? submitToolId
                : submitted && !state.readyToSubmit && state.budgetExhausted ? finalizeToolId : undefined;
              if (toolName && (!available || available.includes(toolName))) {
                return { activeTools: [toolName], toolChoice: { type: LLM_CONSTANTS.role.tool, toolName } };
              }
              if (available) return available.length ? { activeTools: available }
                : { activeTools: available, toolChoice: LLM_CONSTANTS.toolChoice.none };
            },
          });
          finalText = result.text;
          await tools.drain();
          signal.throwIfAborted();
          const state = tools.state();
          if (!submitted) failure = countdown.snapshot().remainingMs === 0 ? AGENT_LAB_MESSAGE.timedOutWithoutSubmission
            : !testsEnabled ? AGENT_LAB_MESSAGE.noSubmission
            : state.budgetExhausted ? AGENT_LAB_MESSAGE.noTestedSubmission : AGENT_LAB_MESSAGE.noPassedSubmission;
          usedLastSubmission = Boolean(submitted && !state.finalized && state.budgetExhausted);
          break;
        } catch (error) {
          await tools.drain();
          signal.throwIfAborted();
          const issue = classifyAgentRequestFailure(error);
          const exhausted = countdown.snapshot().remainingMs === 0 || tools.state().finalized;
          if (!exhausted && index + 1 < candidates.length) {
            index++;
            await recordEvent(AGENT_EVENT.modelRetry, { attempt: attempt + 1, delayMs: 0, message: '当前连接失败，尝试下一条可用连接。' });
            continue;
          }
          if (exhausted || !issue.retryable || retries >= input.maxRetries) {
            failure = issue.retryable && retries >= input.maxRetries ? `${issue.message}重试次数已用完。` : issue.message;
            this.logger.warn(LOG_SOURCE, 'Agent 模型请求失败', { runId: id, attempt: attempt + 1, reason: failure });
            await recordEvent(AGENT_EVENT.error, { message: failure });
            break;
          }
          const delayMs = Math.min(MAX_MODEL_RETRY_DELAY_MS, MODEL_RETRY_DELAY_MS * (2 ** retries++));
          this.logger.warn(LOG_SOURCE, 'Agent 模型请求将重试', { runId: id, attempt: attempt + 1, delayMs, reason: issue.message });
          await recordEvent(AGENT_EVENT.modelRetry, { attempt: attempt + 1, delayMs, message: `${issue.message}准备重试模型请求。` });
          await delay(delayMs, undefined, { signal });
        }
      }
    } catch (error) {
      failure = shutdownSignal.aborted ? AGENT_LAB_MESSAGE.stopped
        : matchSignal?.aborted ? (matchSignal.reason as Error).message
          : AGENT_LAB_MESSAGE.executionFailed;
      this.logger.warn(LOG_SOURCE, 'Agent 执行提前停止', { runId: id, reason: failure });
    }
    const status = submitted ? AGENT_RUN_STATUS.completed
      : shutdownSignal.aborted || matchSignal?.aborted ? AGENT_RUN_STATUS.interrupted : AGENT_RUN_STATUS.failed;
    const result = submitted ? [submitted.summary, finalText].filter(Boolean).join(LLM_CONSTANTS.text.separator) : finalText || null;
    const notice = submitted && failure ? `${failure}已保留最后一次${testsEnabled ? '通过测试的' : ''}提交。` : failure;
    const message = usedLastSubmission ? '测试额度已用完，已采用最后一次通过测试的提交。' : undefined;
    const { remainingMs } = countdown.stop();
    try { await recordEvent(AGENT_EVENT.final, { status, result, hash: submitted?.hash, error: notice, message }); }
    finally { this.sqlite.agentRuns.finishAgentRun(id, status, result, submitted?.hash ?? null, submitted ? null : failure, remainingMs); }
    this.logger.info(LOG_SOURCE, 'Agent 任务结束', { runId: id, status, submitted: Boolean(submitted) });
    return { status, failure };
  }

  /** 确保写入、评测和提交按顺序操作同一个源码版本。 */
  private createTools(id: string, runtime: GameRuntime, workspace: AgentWorkspace, runOptions: GameAgentInput['runOptions'],
    countdown: AgentCountdown, signal: AbortSignal, onSubmit: (result: BotSubmission) => void,
    recordEvent: RecordAgentEvent) {
    const { matchesPerTest, maxTestBatches } = runOptions;
    const testsEnabled = matchesPerTest >= 1;
    const feedback = toolFeedback.lab;
    let queue = Promise.resolve();
    const tested = new Map<string, BenchmarkResult>();
    // 任务内按最近采用时间排序，跨模型请求重试时沿用。
    const submissions = new Map<string, BotSubmission & { submittedAt: string }>();
    let draftHash: string | undefined;
    let submittedHash: string | undefined;
    let finalized = false;
    let batches = 0;
    /** 交卷后保护最后一个提交。 */
    function requireOpen() {
      if (finalized) throw new Error(feedback.finalized);
    }
    /** 让 Agent 在每一步看到当前工作区的有效版本和预算。 */
    function state() {
      const remainingBatches = !testsEnabled ? 0 : maxTestBatches === UNLIMITED_AGENT_LIMIT ? null : maxTestBatches - batches;
      return {
        finalized, remainingBatches, budgetExhausted: testsEnabled && remainingBatches === 0, hasDraft: draftHash !== undefined,
        readyToSubmit: draftHash !== undefined && draftHash !== submittedHash && (!testsEnabled || tested.get(draftHash)?.passed === true)
      };
    }
    /** 只允许工具访问本任务已正式提交过的版本。 */
    function requireSubmission(hash: string) {
      const version = submissions.get(hash);
      if (!version) throw new Error(feedback.unknownSubmission);
      return version;
    }
    /** 更新比赛采用的版本，提交与回滚共用同一条持久化路径。 */
    const activateSubmission = async (source: string, { hash, summary }: BotSubmission, restored = false) => {
      await workspace.writeFinal(source);
      signal.throwIfAborted();
      onSubmit({ hash, summary });
      submittedHash = hash;
      submissions.delete(hash);
      submissions.set(hash, { hash, summary, submittedAt: new Date().toISOString() });
      await recordEvent(AGENT_EVENT.submission, { hash, summary, tested: testsEnabled, restored });
      this.logger.info(LOG_SOURCE, 'Agent 已保存有效提交', { runId: id, hash, restored });
    };
    /** 串行工具函数，并把安全的错误信息写入任务记录。 */
    const tool = <T>(name: string, work: (input: unknown) => Promise<T>): ToolHandler => (input) => {
      const next = queue.then(async () => {
        signal.throwIfAborted();
        try { return await work(input); }
        catch (error) {
          const message = (error as NodeJS.ErrnoException).code === FILE_NOT_FOUND ? feedback.noDraft : (error as Error).message;
          await recordEvent(AGENT_EVENT.toolError, { name, message });
          this.logger.warn(LOG_SOURCE, 'Agent 工具失败', { runId: id, tool: name, reason: message });
          throw new Error(message);
        }
      });
      queue = next.then(() => undefined, () => undefined);
      return next;
    };
    /** 整稿和局部编辑共用版本保护、体积上限及评测状态。 */
    const saveDraft = async ({ source, summary }: z.infer<typeof WRITE_SCHEMA>) => {
      requireOpen();
      if (testsEnabled && state().readyToSubmit && !submittedHash) throw new Error(feedback.submitPassedDraft);
      const hash = await workspace.writeDraft(source);
      draftHash = hash;
      await recordEvent(AGENT_EVENT.candidate, { hash, summary });
      this.logger.info(LOG_SOURCE, 'Agent 候选已保存', { runId: id, hash });
      return { hash };
    };
    const handlers = {
      [AGENT_TOOL.readGameSpecHandler]: tool(AGENT_TOOL.getGameSpec, async () => runtime.readSpec()),
      [AGENT_TOOL.readBot]: tool(AGENT_TOOL.readBot, async () => {
        const source = await workspace.readDraft();
        return { source, hash: hashSource(source) };
      }),
      [AGENT_TOOL.saveBot]: tool(AGENT_TOOL.saveBot, input => saveDraft(WRITE_SCHEMA.parse(input))),
      [AGENT_TOOL.editBot]: tool(AGENT_TOOL.editBot, async input => {
        const { hash, before, after, summary } = EDIT_SCHEMA.parse(input);
        const source = editDraftSource(await workspace.readDraft(), hash, before, after);
        return saveDraft({ source, summary });
      }),
      [AGENT_TOOL.testBot]: tool(AGENT_TOOL.testBot, async () => {
        requireOpen();
        if (!testsEnabled) throw new Error(feedback.testsDisabled);
        const source = await workspace.readDraft();
        const hash = hashSource(source);
        const previous = tested.get(hash);
        if (previous) return { ...previous, remainingBatches: state().remainingBatches, submittedHash };
        if (state().budgetExhausted) return { passed: false, report: feedback.benchmarkUnavailable, remainingBatches: 0, submittedHash };
        const { botInterface } = await runtime.readSpec();
        const result = await this.withBenchmarkSlot(signal, async () => {
          batches++;
          await recordEvent(AGENT_EVENT.benchmarkStart, { hash, batch: batches, matchesPerTest });
          try { return await runtime.benchmark(source, botInterface, matchesPerTest, signal); }
          catch (error) { return { passed: false, report: (error as Error).message }; }
        });
        tested.set(hash, result);
        await recordEvent(AGENT_EVENT.benchmark, { hash, ...result, remainingBatches: state().remainingBatches });
        this.logger.info(LOG_SOURCE, 'Agent 候选对照已结束', { runId: id, hash, passed: result.passed });
        return { ...result, remainingBatches: state().remainingBatches, submittedHash };
      }),
      [AGENT_TOOL.submitBot]: tool(AGENT_TOOL.submitBot, async (input) => {
        requireOpen();
        const source = await workspace.readDraft();
        const hash = hashSource(source);
        if (testsEnabled && !tested.get(hash)?.passed) throw new Error(feedback.benchmarkRequired);
        const { summary } = SUMMARY_SCHEMA.parse(input);
        await activateSubmission(source, { hash, summary });
        return { hash, remainingBatches: state().remainingBatches };
      }),
      [AGENT_TOOL.listSubmissions]: tool(AGENT_TOOL.listSubmissions, async (input) => {
        const { offset } = SUBMISSION_LIST_SCHEMA.parse(input);
        const end = offset + SUBMISSIONS_PER_PAGE;
        const versions = Array.from(submissions.values()).reverse().slice(offset, end);
        return { versions, currentHash: submittedHash ?? null, nextOffset: end < submissions.size ? end : null };
      }),
      [AGENT_TOOL.readSubmission]: tool(AGENT_TOOL.readSubmission, async (input) => {
        const { hash } = SUBMISSION_SCHEMA.parse(input);
        requireSubmission(hash);
        return { source: await workspace.readFinal(hash) };
      }),
      [AGENT_TOOL.compareSubmissions]: tool(AGENT_TOOL.compareSubmissions, async (input) => {
        const { fromHash, toHash } = SUBMISSION_COMPARISON_SCHEMA.parse(input);
        requireSubmission(fromHash);
        requireSubmission(toHash);
        const [before, after] = await Promise.all([workspace.readFinal(fromHash), workspace.readFinal(toHash)]);
        return compareSubmissionSources(before, after);
      }),
      [AGENT_TOOL.rollbackSubmission]: tool(AGENT_TOOL.rollbackSubmission, async (input) => {
        requireOpen();
        const { hash } = SUBMISSION_SCHEMA.parse(input);
        const version = requireSubmission(hash);
        await activateSubmission(await workspace.readFinal(hash), version, true);
        return { hash };
      }),
      [AGENT_TOOL.getRemainingTime]: tool(AGENT_TOOL.getRemainingTime, async () => ({
        remainingMs: countdown.snapshot().remainingMs,
      })),
      [AGENT_TOOL.finalizeBot]: tool(AGENT_TOOL.finalizeBot, async () => {
        if (!submittedHash) throw new Error(feedback.missingSubmission);
        if (!finalized) await recordEvent(AGENT_EVENT.finalized, { hash: submittedHash });
        finalized = true;
        return { hash: submittedHash };
      }),
    };
    return { handlers, state, drain: () => queue };
  }

  /** 获取同一任务的工作区。 */
  private openWorkspace(id: string, create = false) {
    const { workspaceDirectory, maxSourceBytes } = this.catalog.settings;
    return AgentWorkspace.open(workspaceDirectory, id, maxSourceBytes, create);
  }

  /** 检查任务确实完成并读取固定的提交版本。 */
  private async readSubmission(run: AgentRunRow) {
    if (run.status !== AGENT_RUN_STATUS.completed || !run.source_hash) {
      throw new AgentLabError(HTTP_STATUS.conflict, toolFeedback.lab.missingSubmission);
    }
    const workspace = await this.openWorkspace(run.id);
    return { workspace, source: await workspace.readFinal(run.source_hash) };
  }

  /** 为已提交的 Bot 绑定其 AI 账户，兼容早期只保存用户编号的任务。 */
  private getReplayIdentity(run: AgentRunRow): MatchPlayerIdentity {
    const user = this.sqlite.findUserById(run.ai_user_id);
    if (user?.role === EUserRole.AIAgent && (run.ai_username === null || run.ai_username === user.username)) {
      return { username: user.username, nickname: user.nickname || run.ai_name };
    }
    return { username: run.ai_username ?? undefined, nickname: run.ai_name };
  }

  /** 在共享评测限额内完成一次任务。 */
  private async withTestSlot<T>(task: () => Promise<T>): Promise<T> {
    if (this.shuttingDown || this.activeTests >= this.catalog.settings.maxConcurrentTests) {
      throw new AgentLabError(HTTP_STATUS.tooManyRequests, toolFeedback.lab.testsFull);
    }
    this.activeTests++;
    try { return await task(); }
    finally { this.activeTests--; }
  }

  /** 依次给固定对照测试分配执行器，在真正开始前重新检查取消信号。 */
  private withBenchmarkSlot<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    const next = this.benchmarkTail.then(() => {
      signal.throwIfAborted();
      return this.withTestSlot(task);
    });
    this.benchmarkTail = next.then(() => undefined, () => undefined);
    return next;
  }

  /** 批量模拟已提交的 Bot，并为每一局保存可下载的回放。 */
  private async runManualTest(run: AgentRunRow, mode: string, seed = randomInt(MATCH_SEED_RANGE)) {
    if (this.manualTests.has(run.owner_id)) throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.activeTest);
    const savedInput = this.sqlite.agentRuns.findAgentRunInput(run.id, run.owner_id);
    const configId = savedInput ? (JSON.parse(savedInput) as GameAgentInput).configId : undefined;
    const config = selectGameConfiguration(this.games.get(run.game), configId);
    if (!config) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.noExecutor);
    const { runtime, matchesPerTest } = config;
    runtime.readMode(mode);
    if (matchesPerTest < 1) throw new AgentLabError(HTTP_STATUS.forbidden, toolFeedback.lab.testsDisabled);
    this.manualTests.add(run.owner_id);
    try {
      const { workspace, source } = await this.readSubmission(run);
      const { botInterface } = await runtime.readSpec();
      const id = randomUUID();
      this.sqlite.agentRuns.appendAgentEvent(run.id, AGENT_EVENT.simulationStart, { id, mode, seed, matchesPerTest });
      this.logger.info(LOG_SOURCE, '用户发起 Bot 模拟', { runId: run.id, testId: id, mode, seed, matchesPerTest });
      const candidate = this.getReplayIdentity(run);
      const matches = await this.withTestSlot(async () => {
        const signal = AbortSignal.any([this.shutdownSignal.signal, AbortSignal.timeout(this.catalog.settings.runTimeoutMs)]);
        const results = [];
        let matchSeed = seed;
        for (let index = 0; index < matchesPerTest; index++) {
          const matchId = index === 0 ? id : randomUUID();
          const result = await runtime.simulate(source, botInterface, mode, matchSeed, signal, candidate);
          results.push({ id: matchId, mode, seed: matchSeed, ...result });
          matchSeed = (matchSeed + 1) % MATCH_SEED_RANGE;
        }
        return results;
      });
      await workspace.writeReplayBatch(matches);
      const summaries = matches.map(({ id, mode, seed, summary }) => ({ id, mode, seed, summary }));
      this.sqlite.agentRuns.appendAgentEvent(run.id, AGENT_EVENT.simulation, { ...summaries[0], matches: summaries });
      this.logger.info(LOG_SOURCE, '用户 Bot 模拟已结束', { runId: run.id, testId: id, mode, seed, matchesPerTest });
      return { ...matches[0], matches };
    } catch (error) {
      this.sqlite.agentRuns.appendAgentEvent(run.id, AGENT_EVENT.simulationError, { mode, seed, message: (error as Error).message });
      this.logger.warn(LOG_SOURCE, '用户 Bot 模拟失败', { runId: run.id, mode, seed, reason: (error as Error).message });
      if (error instanceof AgentLabError) throw error;
      throw new AgentLabError(HTTP_STATUS.unprocessableContent, (error as Error).message);
    } finally { this.manualTests.delete(run.owner_id); }
  }
}

export { AgentLab, API_ROOT };
