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
import type { BenchmarkResult, MatchPlayerIdentity, MatchResult } from './simulation_worker.js';
import { MatchArchive, type MatchRecord, type CompetitionGame } from './match_archive.js';
import { competitionStats } from './competition_stats.js';
import { matchHistory, RA2_REVISION, TRAINING_GAME } from './match_history.js';
import { TANK_GAME } from '../../../resources/scripts/common/games/tank/tank_protocol.js';
import { localPairing, redPairing, ReviewPace, WORK_PACING } from './competition_briefing.js';
import { type TankRules, registerTankAgent } from './tank_configuration.js';
import { createTankRuntime } from './tank_simulation.js';
import { RA2_GAME, RA2_REPLAY_EXTENSION, RA2_TOOLS } from '../../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { trainingService } from './ra2_training.js';
import { PLAYBACK, EXECUTION_FIELDS, trainingQueue, type ExecutionSettings, type Playback, type TrainingQueue } from './competition_execution.js';
import type { LocalFrame } from './local_live.js';
import { MAX_TOURNAMENT_PLAYERS } from '../../../resources/scripts/common/match_protocol.js';
import { type Ra2Rules, RA2_MODS, RA2_SLOT, RA2_TIME, ra2RulesFor, registerRa2Agent } from './ra2_configuration.js';
import { RA2_LIMITS } from '../../../resources/scripts/common/games/ra2/ra2_rules.js';
import { Ra2Program, SERIES_TOOLS, type Ra2Revision } from './ra2_program.js';
import { Ra2Intermissions, hasBreaks, readRevisions } from './ra2_intermission.js';
import {
  createRa2Runtime, publicBroadcast, RA2_SERVICE, ra2PlaybackStats, ra2ReviewFilters, readRa2Recording, readRa2Review, rejectedRa2Orders,
  RoundPause, type Ra2LiveRoom, type Ra2LiveStats, type Ra2Progress, type Ra2Service, verifyRa2Bot,
} from './ra2_simulation.js';
import { ADAPTIVE_TEAM, CUP_GAME, CUP_RULES, cupSource, type CupEntrant } from './ra2_cup_field.js';
import { Ra2CupMatch } from './ra2_cup_match.js';
import { inviteRa2, ra2WebOrigins } from './ra2_admin.mjs';
import { normalizeRa2Address, ra2TargetStatus, saveRa2Address } from './ra2_target.js';
import { cupVersions, matchVersions, publications, PUBLICATION, ra2ServiceStatus } from './ra2_publication.js';
import { CUP_TOOLS, type Ra2CupProgram } from './ra2_cup_program.js';
import { arenaMetrics, cupMetrics, matchMetrics } from './competition_metrics.js';
import { openingProgress, requestDiagnostic, type OpeningProgress } from './ra2_recovery.js';
import { CompetitionClock } from './competition_clock.js';
import { ARENA_ROUTE } from '../../../resources/scripts/common/games/shared/arena.js';
import { ARENA_ENTRY, ARENA_GAME, ARENA_SEED, arenaCapacity, arenaSource, arenaVersion, validateArena, type ArenaEntrant } from './arena_field.js';
import { ArenaControllers, SNAPSHOT_MAX_BYTES, UnknownArenaController } from './arena_controller.js';
import { arenaArchive } from './arena_archive.js';
import { ArenaMatch, EXHIBITION } from './arena_match.js';
import { ArenaProgram, ARENA_TOOLS } from './arena_program.js';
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
  seats: z.array(SEAT_SCHEMA).min(1).max(MAX_REPLAY_PLAYERS),
  baseMatchId: z.string().refine(isArtifactId).optional(),
});
// 多阶段地图池可重复使用数百个 ID。仅放宽红警规则正文，其他工具沿用平台限制。
const RA2_RULE_BODY_BYTES = 256 * 1024;
const ARENA_RULE_BYTES = 32 * 1024;
const MAX_ARCHIVE_EXPORTS = 2;
const ARENA_COMMAND = z.union([
  z.strictObject({ close: z.literal(true) }),
  z.strictObject({ snapshot: z.record(z.string(), z.unknown()) }),
]);
type StageProgram = Ra2CupProgram | ArenaProgram | Ra2Program;
const LABELS = z.strictObject({
  title: z.string().trim().max(RA2_LIMITS.title).regex(/^[^\p{C}]*$/u),
  category: z.string().trim().max(RA2_LIMITS.category).regex(/^[^\p{C}]*$/u),
});
const LOCAL_COMPETITION_SCHEMA = COMPETITION_SCHEMA.extend(EXECUTION_FIELDS);
const RA2_COMPETITION_SCHEMA = COMPETITION_SCHEMA.extend({
  seats: z.array(SEAT_SCHEMA).min(1).max(MAX_TOURNAMENT_PLAYERS), autoPlay: z.boolean().optional(),
});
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
  inputUnavailable: '该任务没有保存参数快照。',
  replayNotFound: '对局不存在',
  invalidParams: '提交的游戏、AI 用户或测试参数无效',
  requestFailed: 'Agent 实验台处理请求失败',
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
type GameRuntime = ReturnType<typeof createSnakeRuntime> | ReturnType<typeof createTankRuntime> | ReturnType<typeof createRa2Runtime>;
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
  [AGENT_LAB_API.ra2Matches, RA2_GAME],
]);

/** 进程意外终止时，用最近一次持久化的净编程时间继续。 */
const OPENING_CHECKPOINT_MS = 5000;
/** 首次提交后才向选手开放版本历史工具。 */
const SUBMISSION_TOOLS = new Set<string>([AGENT_TOOL.listSubmissions, AGENT_TOOL.readSubmission,
  AGENT_TOOL.compareSubmissions, AGENT_TOOL.rollbackSubmission]);
const ROUND_PLAYBACK = z.strictObject({ playback: z.enum(['simulate', 'live', 'pause']) });

/** 长时间联机赛程在 HTTP 请求结束后继续运行，关闭页面也可恢复查询。 */
interface OnlineSeries {
  playback?: Playback;
  nextPlayback?: Playback | 'pause';
  /** 仅保留一帧和已验证的归属，避免观战轮询反复读取含模型参数的比赛档案。 */
  viewFrame?: { owner: number; game: string; frame: LocalFrame };
  /** 正在进行的改稿窗口之前已完赛的局数。 */
  editingAfter?: number;
  maxTicks?: number;
  current?: Parameters<Ra2Progress['starting']>[0];
  stats?: Record<number, Ra2LiveStats>;
  broadcast?: Ra2LiveRoom;
  tick?: number;
  task?: Promise<void>;
  error?: string;
}

/** 录像由登录发起者领取，浏览器查看只需压缩的时间线。 */
async function recordingResponse(workspace: AgentWorkspace, id: string, url: URL): Promise<HTTPResponse> {
  const replay = await readRa2Recording(workspace, id);
  const { recording, ...report } = replay;
  if (url.searchParams.get('play') === '1') {
    const origins = ra2WebOrigins();
    if (!origins) throw new AgentLabError(HTTP_STATUS.conflict, '请先配置游戏 Web 与比赛页面来源。仍可查看采样复盘或下载录像。');
    return response(HTTP_STATUS.ok, { ...origins, recording, samples: ra2PlaybackStats(replay) });
  }
  // 旧档 built/produced 都是合计。用已保存的建成与交付事件补足分项，不回写原档。
  const stats = report.summary.stats.map((row, index) => {
    if (row.structures !== undefined && row.units !== undefined) return row;
    let structures = 0, units = 0;
    for (const event of report.events) {
      if (event.player !== index + 1) continue;
      if (event.kind === 'production:placed') structures++;
      if (event.kind === 'production:delivered') units++;
    }
    return structures + units === row.produced ? { ...row, structures, units } : row;
  });
  if (url.searchParams.get('metrics') === '1') return response(HTTP_STATUS.ok, { stats });
  report.summary = { ...report.summary, stats };
  if (url.searchParams.get('review') === '1') return response(HTTP_STATUS.ok, { ...report, rejectedOrders: rejectedRa2Orders(replay) });
  return { statusCode: HTTP_STATUS.ok, headers: {
    'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
    'Content-Disposition': 'attachment; filename="ra2-' + id + RA2_REPLAY_EXTENSION + '"',
  }, body: recording };
}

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
  /** 每个本地训练批次逐局执行，同届共享名额。 */
  training?: TrainingQueue;
  /** 比赛编号，用于标记终止原因。 */
  id: string;
  /** 一个席位无法提交时通知其余席位。 */
  controller: AbortController;
  done?: Promise<void>;
}

/** 报名后的待执行席位。 */
interface PendingMatchRun {
  /** 所属比赛。 */
  match?: MatchExecution;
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
    case AGENT_EVENT.benchmarkStart: return text('开始第 ' + data.batch + ' 批对照测试。');
    case TRAINING_GAME: {
      const { decisions: _timing, hash: _hash, batch, ...game } = data;
      return { ...summary, batch, matches: [game] };
    }
    case AGENT_EVENT.benchmark: return Array.isArray(data.matches)
      ? { ...summary, matches: data.matches, passed: data.passed } : undefined;
    case AGENT_EVENT.finalized: return text('选手已确认交卷。');
  }
}

/** 带 HTTP 状态的业务错误，消息可安全发给发起者。 */
class AgentLabError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** 将对象编码成统一的私有 API 响应。 */
function response(statusCode: number, payload: object): HTTPResponse {
  return { statusCode, headers: JSON_HEADERS, body: JSON.stringify(payload, (key, value) => key === 'histogram' ? undefined : value) };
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
  /** 启动、报名与重赛共用同一套宿主适配器。 */
  private readonly factories = new Map<string, (settings: unknown) => GameRuntime>([
    [SNAKE01_MATCH.gameId, createSnakeRuntime], [TANK_GAME, createTankRuntime],
    [RA2_GAME, settings => createRa2Runtime(settings, this.ra2)],
  ]);
  private readonly manualTests = new Set<number>();
  private readonly onlineTests = new Map<string, Promise<void>>();
  private readonly onlineSeries = new Map<string, OnlineSeries>();
  private readonly controls = new Map<string, MatchExecution>();
  private readonly changing = new Set<string>();
  private readonly cups = new Map<string, { match: Ra2CupMatch; task: Promise<void> }>();
  private readonly arenas = new Map<string, { match: ArenaMatch; task: Promise<void>; control: MatchExecution }>();
  private readonly arenaControllers = new ArenaControllers();
  private readonly arenaExports = new Map<number, Promise<string>>();
  private readonly exhibitions = new Map<string, Promise<unknown>>();
  /** 固定对照逐个执行，以免模型同时到达评测步骤时互相影响单回合限时。 */
  private benchmarkTail = Promise.resolve();
  private activeTests = 0;
  private pendingRa2Requests = 0;
  private shuttingDown = false;

  /** 检查各游戏的执行器，并为进程中断的历史任务保留终态。 */
  public constructor(private readonly ra2: Ra2Service = RA2_SERVICE) {
    registerTankAgent(this.catalog);
    registerRa2Agent(this.catalog);
    for (const [gameId, entries] of this.catalog.games) {
      const factory = this.factories.get(gameId);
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

  /** 只为历史列表当前页提取公开头像，旧索引缺少编号时由页面显示首字。 */
  private portraits(ids: number[] = []) {
    return ids.slice(0, 4).map(id => {
      const user = this.sqlite.findUserById(id);
      return { name: user?.nickname || '选手', avatarPath: user?.avatar_path };
    });
  }

  /** 校验登录状态并分发当前用户的任务操作。 */
  public async handle(request: IncomingMessage, url: URL): Promise<HTTPResponse> {
    const principal = getLoginManager().getAuthenticatedUser(request);
    if (!principal) return response(HTTP_STATUS.unauthorized, { error: AGENT_LAB_MESSAGE.loginRequired });
    const { maxRequestBytes, runPageSize } = this.catalog.settings.http;
    try {
      const parts = url.pathname.slice(API_ROOT.length + 1).split('/');
      if (parts.length === 1 && parts[0] === AGENT_LAB_API.ra2Service) {
        const denied = getLoginManager().authorizeAdminRequest(request);
        if (denied) return denied;
        if (request.method === HTTP_METHOD.get) return response(HTTP_STATUS.ok, ra2TargetStatus());
        if (request.method !== HTTP_METHOD.post) throw new AgentLabError(HTTP_STATUS.badRequest, '红警服务配置请求无效');
        const { address } = z.strictObject({ address: z.string().max(256) }).parse(await readJsonBody(request, maxRequestBytes));
        const changedSession = getLoginManager().authorizeAdminRequest(request);
        if (changedSession) return changedSession;
        let normalized: string;
        try { normalized = normalizeRa2Address(address); }
        catch (error) { throw new AgentLabError(HTTP_STATUS.badRequest, (error as Error).message); }
        // 配置是本机共享的，不允许在任务或开赛过程中切换目标。
        if (this.shuttingDown || this.activeRuns.size || this.pendingRuns.length || this.labOwners.size ||
          this.matchOwners.size || this.manualTests.size || this.onlineTests.size || this.onlineSeries.size ||
          this.cups.size || this.changing.size || this.activeTests || this.pendingRa2Requests) {
          throw new AgentLabError(HTTP_STATUS.conflict, '请等待正在进行的比赛与实验结束后再修改对战服务地址');
        }
        saveRa2Address(normalized);
        return response(HTTP_STATUS.ok, ra2TargetStatus());
      }
      if (request.method === HTTP_METHOD.get && parts.length === 1 && parts[0] === AGENT_LAB_API.options) {
        return response(HTTP_STATUS.ok, this.options());
      }
      if (request.method === HTTP_METHOD.get && parts.length === 3 && parts[0] === AGENT_LAB_API.profiles) {
        const id = z.coerce.number().int().positive().parse(parts[1]);
        const game = z.enum(['snake01', 'tank', 'ra2']).parse(parts[2]);
        const owner = this.sqlite.findUserById(principal.user_id);
        const profile = this.options(id).aiUsers[0];
        if (!owner || !profile) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.unknownAiUser);
        const stats = await competitionStats(owner.id, game, id, this.catalog.settings.maxSourceBytes, owner.username);
        return response(HTTP_STATUS.ok, { name: profile.name, avatarPath: profile.avatarPath,
          model: profile.model, models: profile.models, stats });
      }
      const game = MATCH_ROUTES.get(parts[0]);
      if (game === RA2_GAME || parts[0] === AGENT_LAB_API.ra2Cups) {
        const handle = () => game === RA2_GAME ? this.handleMatch(game, principal.user_id, request, url, parts)
          : this.handleCup(principal.user_id, request, url, parts);
        const id = parts[1];
        if (request.method !== HTTP_METHOD.post) return await handle();
        this.pendingRa2Requests++;
        try {
          if (!id || !isArtifactId(id) || parts[2] === 'invite') return await handle();
          const key = [principal.user_id, parts[0], id].join('/');
          if (this.changing.has(key)) throw new AgentLabError(HTTP_STATUS.conflict, '该场比赛正在处理其他操作');
          this.changing.add(key);
          try { return await handle(); } finally { this.changing.delete(key); }
        } finally { this.pendingRa2Requests--; }
      }
      if (game) return await this.handleMatch(game, principal.user_id, request, url, parts);
      if (parts[0] === ARENA_ROUTE) return await this.handleArena(principal.user_id, request, url, parts);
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
          if (params.game === RA2_GAME) {
            const runtime = selectGameConfiguration(this.games.get(RA2_GAME))?.runtime;
            if (runtime) await this.checkService(runtime);
          }
          return response(HTTP_STATUS.accepted, this.startRun(principal.user_id, params));
        }
        throw new AgentLabError(HTTP_STATUS.methodNotAllowed, AGENT_LAB_MESSAGE.unsupportedMethod);
      }

      const run = this.sqlite.agentRuns.findAgentRun(parts[1], principal.user_id);
      if (!run) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.runNotFound);
      if (parts.length === 2 && request.method === HTTP_METHOD.get) {
        return response(HTTP_STATUS.ok, { run, ...this.readRunEvents(run.id, url),
          ...(run.game === RA2_GAME && { simulating: this.onlineTests.has(run.id) }) });
      }
      if (parts.length === 3 && parts[2] === AGENT_LAB_API.input && request.method === HTTP_METHOD.get) {
        const saved = this.sqlite.agentRuns.findAgentRunInput(run.id, principal.user_id);
        if (!saved) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.inputUnavailable);
        return response(HTTP_STATUS.ok, { input: JSON.parse(saved) });
      }
      if (parts.length === 3 && parts[2] === AGENT_LAB_API.source && request.method === HTTP_METHOD.get) {
        const { source } = await this.readSubmission(run);
        return response(HTTP_STATUS.ok, { source, hash: run.source_hash });
      }
      if (parts[2] === AGENT_LAB_API.tests) {
        if (parts.length === 3 && request.method === HTTP_METHOD.post) {
          const params = MATCH_SCHEMA.parse(await readJsonBody(request, maxRequestBytes));
          return response(run.game === RA2_GAME ? HTTP_STATUS.accepted : HTTP_STATUS.ok,
            await this.runManualTest(run, params.mode, params.seed));
        }
        if (parts.length === 4 && request.method === HTTP_METHOD.get && isArtifactId(parts[3])) {
          const workspace = await this.openWorkspace(run.id);
          try {
            if (run.game === RA2_GAME) return await recordingResponse(workspace, parts[3], url);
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
    await this.arenaControllers.stop();
    for (const { launch } of this.pendingRuns.splice(0)) launch();
    for (const { controller } of this.activeRuns.values()) controller.abort();
    await Promise.allSettled([...this.activeRuns.values()].map(({ task }) => task));
    await Promise.allSettled([...this.onlineSeries.values()].map(series => series.task));
    await Promise.allSettled([...this.cups.values()].map(cup => cup.task));
    await Promise.allSettled([...this.arenas.values()].map(arena => arena.task));
    await Promise.allSettled(this.exhibitions.values());
    await Promise.allSettled(this.arenaExports.values());
    await Promise.allSettled(this.onlineTests.values());
    this.logger.info(LOG_SOURCE, 'Agent 工作台停机处理已完成');
  }

  /** 实验台与比赛只展示每个后端首个可用的模型。 */
  private options(onlyUser?: number) {
    const aiUsers = this.sqlite.listUsers().filter(user => user.role === EUserRole.AIAgent && (onlyUser === undefined || user.id === onlyUser)).map(user => {
      const models: Partial<Record<SeatRuntime, string>> = {};
      const subscriptionRuntimes: SeatRuntime[] = [];
      for (const backend of Object.values(AGENT_RUNTIME)) {
        const candidate = this.agents.candidates(user.id, backend)[0];
        if (!candidate) continue;
        const label = candidate.subscription ? 'Codex 订阅 · '
          : candidate.provider.startsWith(LLM_CONSTANTS.subscriptionPrefix.superGrok) ? 'SuperGrok 订阅 · ' : '';
        if (label) subscriptionRuntimes.push(backend);
        models[backend] = label + candidate.model;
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

  /** 使用账号配置的默认后端，未配置时优先 Mastra。 */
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

  /** 两条比赛路由均已核对所有权。只接受当局标识，房号和授权范围完全来自服务端。 */
  private async invite(request: IncomingMessage, rooms: Iterable<Ra2LiveRoom>): Promise<HTTPResponse> {
    const { gameId } = z.strictObject({ gameId: z.string().min(1).max(96) })
      .parse(await readJsonBody(request, this.catalog.settings.http.maxRequestBytes));
    const room = [...rooms].find(item => item.gameId === gameId);
    if (!room) throw new AgentLabError(HTTP_STATUS.conflict, '本局已结束或暂未开放观战');
    if (request.headers.origin !== room.parentOrigin) throw new AgentLabError(HTTP_STATUS.forbidden, AGENT_LAB_MESSAGE.originRejected);
    try {
      const invitation = await inviteRa2(room, this.shutdownSignal.signal);
      return response(HTTP_STATUS.ok, invitation);
    } catch {
      throw new AgentLabError(HTTP_STATUS.conflict, '暂时无法进入本局，请检查观战配置、房间状态和观众人数');
    }
  }

  /** 只允许比赛发起者管理该场封存的 Bot，安装或目录异常不暴露文件路径。 */
  private async manageBots(request: IncomingMessage, versions: ReturnType<typeof matchVersions>): Promise<HTTPResponse> {
    const action = request.method === HTTP_METHOD.post
      ? PUBLICATION.parse(await readJsonBody(request, this.catalog.settings.http.maxRequestBytes)) : undefined;
    if (!action && request.method !== HTTP_METHOD.get) throw new AgentLabError(HTTP_STATUS.methodNotAllowed, AGENT_LAB_MESSAGE.unsupportedMethod);
    try {
      const result = await publications(versions, action);
      if (action && !result.available) return response(HTTP_STATUS.serviceUnavailable, { error: result.message });
      return response(result.error ? HTTP_STATUS.notFound : HTTP_STATUS.ok, result);
    } catch {
      throw new AgentLabError(HTTP_STATUS.conflict, '操作失败，请核对交卷、比赛 Bot 目录权限和 256 个版本的容量限制');
    }
  }

  /** 贪吃蛇与坦克共用的分阶段赛事。发起人、报名用户及版本归属都在服务端核实。 */
  private async handleArena(userId: number, request: IncomingMessage, url: URL, parts: string[]): Promise<HTTPResponse> {
    const { maxSourceBytes, http: { runPageSize } } = this.catalog.settings;
    const get = request.method === HTTP_METHOD.get;
    const post = request.method === HTTP_METHOD.post;
    const missing = () => new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.matchNotFound);
    const game = ARENA_GAME.parse(parts[1]);
    const owner = this.sqlite.findUserById(userId);
    if (!owner) throw missing();
    const configs = this.games.get(game);
    if (!configs) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.noExecutor);
    const id = parts[2];
    // 本机挑战每个决策只校验已绑定的控制器，避免每帧读整份赛事存档。
    if (post && id === 'controllers' && parts.length === 4 && isArtifactId(parts[3])) {
      const input = ARENA_COMMAND.parse(await readJsonBody(request, SNAPSHOT_MAX_BYTES + 128));
      try {
        if ('close' in input) {
          await this.arenaControllers.close(userId, game, parts[3]);
          return response(HTTP_STATUS.ok, { closed: true });
        }
        return response(HTTP_STATUS.ok, await this.arenaControllers.decide(userId, game, parts[3], input.snapshot));
      } catch (error) {
        if (error instanceof UnknownArenaController) throw missing();
        throw new AgentLabError(HTTP_STATUS.badRequest, '参赛 Bot 无法继续决策，请重新开始');
      }
    }
    if (get && parts.length === 2) {
      const offset = z.coerce.number().int().nonnegative().parse(url.searchParams.get('offset') ?? 0);
      const history = await ArenaMatch.list(owner, game, offset, runPageSize);
      return response(HTTP_STATUS.ok, {
        ...history, matches: history.matches.map(({ playerIds, ...row }) => ({ ...row, portraits: this.portraits(playerIds), live: this.arenas.has(row.id) })),
        aiUsers: this.options().aiUsers.filter(user => user.available),
        configurations: [...configs.values()].map(({ id, name, rules, runtime }) => ({ id, name, rules, maxTurns: runtime.maxTurns })),
      });
    }
    let restarting = false;
    let match: ArenaMatch | undefined;
    if (parts.length >= 3) {
      if (!isArtifactId(id)) throw missing();
      const active = this.arenas.get(id);
      try { match = active?.match ?? await ArenaMatch.open(owner, game, id, maxSourceBytes); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === FILE_NOT_FOUND) throw missing();
        throw error;
      }
      if (match.record.owner !== userId || match.record.game !== game || match.record.ownerKey !== hashSource(owner.username)) throw missing();
      if (get && parts.length === 3) {
        const through = url.searchParams.get('through');
        // 结算期间仍持有发起人的运行名额。存档落盘、名额释放后再向页面报告完赛。
        if (active && match.record.status === 'finished') await active.task;
        const snapshot = match.snapshot(Boolean(active), through === null ? undefined : z.coerce.number().int().nonnegative().parse(through));
        return response(HTTP_STATUS.ok, { ...snapshot, entrants: snapshot.entrants.map(e => ({
          ...e, avatarPath: this.sqlite.findUserById(e.aiUserId)?.avatar_path,
        })) });
      }
      if (get && parts.length === 4 && parts[3] === 'metrics') return response(HTTP_STATUS.ok, await arenaMetrics(match));
      if (get && parts.length === 4 && parts[3] === 'view') {
        return response(HTTP_STATUS.ok, { frame: active?.match.viewFrame ?? null });
      }
      if (get && parts.length === 4 && parts[3] === 'versions') {
        const { name, runs, stages, entrants } = match.record;
        const versions = runs.filter(r => r.hash && r.status === 'finished').map(r => ({
          version: arenaVersion(r), nickname: entrants[r.player].name, aiUserId: entrants[r.player].aiUserId,
          avatarPath: this.sqlite.findUserById(entrants[r.player].aiUserId)?.avatar_path, model: r.model,
          stage: (stages[r.stage].name || '第 ' + (r.stage + 1) + ' 阶段') + (r.afterRound ? ' · 第 ' + r.afterRound + ' 轮后' : ''),
          rules: stages[r.stage].rules,
        }));
        return response(HTTP_STATUS.ok, { name, versions });
      }
      if (get && parts.length === 5 && parts[3] === 'replays') {
        const body = await match.replay(parts[4]);
        if (!body) throw missing();
        return { statusCode: HTTP_STATUS.ok, headers: JSON_HEADERS, body };
      }
      if (get && parts.length === 5 && parts[3] === 'source') {
        const hash = url.searchParams.get('hash');
        const bot = await match.source(parts[4], hash === null ? undefined : HASH_SCHEMA.parse(hash));
        if (!bot) throw missing();
        return response(HTTP_STATUS.ok, bot);
      }
      if (!post || parts.length !== 4) throw missing();
      if (parts[3] === 'playback') {
        const { playback } = ROUND_PLAYBACK.parse(await readJsonBody(request, ARENA_RULE_BYTES));
        if (!active || active !== this.arenas.get(id) || !['coding', 'playing'].includes(match.record.status)) {
          throw new AgentLabError(HTTP_STATUS.conflict, '比赛不在进行中');
        }
        match.record.nextPlayback = playback;
        return response(HTTP_STATUS.ok, { playback });
      }
      if (parts[3] === 'stop') {
        z.strictObject({}).parse(await readJsonBody(request, ARENA_RULE_BYTES));
        if (!active) throw new AgentLabError(HTTP_STATUS.conflict, '比赛已结束或暂停');
        active.control.controller.abort(new Error('发起者已暂停比赛'));
        this.drainCancelled(active.control);
        await active.task;
        return response(HTTP_STATUS.ok, { stopped: true });
      }
      if (parts[3] === 'archive') {
        z.strictObject({}).parse(await readJsonBody(request, ARENA_RULE_BYTES));
        if (this.shuttingDown) throw new AgentLabError(HTTP_STATUS.serviceUnavailable, AGENT_LAB_MESSAGE.stopping);
        if (this.arenaExports.size >= MAX_ARCHIVE_EXPORTS || this.arenaExports.has(userId) || this.exhibitions.has(id)) {
          throw new AgentLabError(HTTP_STATUS.conflict, '正在对战或生成复盘文件，请稍候再试');
        }
        const job = arenaArchive(match, this.shutdownSignal.signal);
        this.arenaExports.set(userId, job);
        try {
          return { statusCode: HTTP_STATUS.ok, headers: {
            'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
            'Content-Disposition': 'attachment; filename="arena-' + game + '-' + id + '.html"',
          }, body: await job };
        } catch (error) {
          if (error instanceof RangeError) throw new AgentLabError(HTTP_STATUS.badRequest, error.message);
          throw error;
        } finally { this.arenaExports.delete(userId); }
      }
      if (parts[3] === 'controllers') {
        const input = z.strictObject({
          version: z.string().min(1).max(24), seat: z.int().nonnegative().lt(arenaCapacity(game)), seed: ARENA_SEED,
        }).parse(await readJsonBody(request, ARENA_RULE_BYTES));
        if (this.shuttingDown) throw new AgentLabError(HTTP_STATUS.serviceUnavailable, AGENT_LAB_MESSAGE.stopping);
        try {
          const source = await arenaSource(match.root, match.version(input.version));
          return response(HTTP_STATUS.ok, await this.arenaControllers.open(userId, game, match.record.simulation, source, input.seat, input.seed));
        } catch (error) {
          if (error instanceof RangeError) throw new AgentLabError(HTTP_STATUS.badRequest, error.message);
          throw new AgentLabError(HTTP_STATUS.badRequest, '无法载入这份参赛 Bot，请检查存档或重新选择');
        }
      }
      if (parts[3] === 'exhibitions') {
        const input = EXHIBITION.parse(await readJsonBody(request, ARENA_RULE_BYTES));
        if (active || this.exhibitions.has(id)) throw new AgentLabError(HTTP_STATUS.conflict, '请等待当前对局结束');
        const signal = this.shutdownSignal.signal;
        // 获得独占权后再读档。即使两个选手同时点开也不会用旧索引覆盖另一局。
        const task = this.withBenchmarkSlot(signal, async () =>
          (await ArenaMatch.open(owner, game, id, maxSourceBytes)).exhibit(input, signal), false);
        this.exhibitions.set(id, task);
        try { return response(HTTP_STATUS.ok, await task); }
        catch (error) {
          if (error instanceof RangeError) throw new AgentLabError(HTTP_STATUS.badRequest, error.message);
          throw error;
        } finally { this.exhibitions.delete(id); }
      }
      restarting = parts[3] === 'restart-opening';
      if (!restarting && parts[3] !== 'resume') throw missing();
      const input = await readJsonBody(request, ARENA_RULE_BYTES);
      if (restarting) {
        z.strictObject({}).parse(input);
        const r = match.record;
        if (this.arenas.has(id) || r.stage || r.startedAt || r.games.length || !['paused', 'coding'].includes(r.status)) {
          throw new AgentLabError(HTTP_STATUS.conflict, '只有中断的开局编程可以重赛');
        }
      }
      const resume = z.strictObject({ playback: PLAYBACK.optional() }).parse(input);
      if (active || match.record.status === 'finished') throw new AgentLabError(HTTP_STATUS.conflict, '比赛正在进行或已经结束');
      if (resume.playback) {
        match.record.playback = resume.playback;
        delete match.record.nextPlayback;
      }
      const issue = !restarting && match.resumeIssue();
      if (issue) throw new AgentLabError(HTTP_STATUS.conflict, issue);
    } else if (!post) throw new AgentLabError(HTTP_STATUS.methodNotAllowed, AGENT_LAB_MESSAGE.unsupportedMethod);
    const entry = match ? undefined : ARENA_ENTRY.parse(await readJsonBody(request, ARENA_RULE_BYTES));
    const config = selectGameConfiguration(configs, entry?.configId ?? match?.record.configId);
    if (!config) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.unknownGameConfiguration);
    if (entry) {
      const issue = validateArena(game, entry, config.runtime.maxTurns);
      if (issue) throw new AgentLabError(HTTP_STATUS.badRequest, issue);
    }
    const entrants: ArenaEntrant[] = match?.record.entrants ?? entry!.seats.map(seat => {
      const user = this.requireAiUser(seat.aiUserId);
      return { ...seat, username: user.username, name: user.nickname };
    });
    for (const entrant of entrants) this.cupProfile(entrant);
    if (this.shuttingDown) throw new AgentLabError(HTTP_STATUS.serviceUnavailable, AGENT_LAB_MESSAGE.stopping);
    if (this.matchOwners.has(userId)) throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.activeMatch);
    if (this.matchOwners.size >= this.catalog.settings.maxConcurrentRuns) throw new AgentLabError(HTTP_STATUS.tooManyRequests, AGENT_LAB_MESSAGE.runsFull);
    this.matchOwners.add(userId);
    try {
      const arena = restarting ? await ArenaMatch.restart(owner, match!.record, maxSourceBytes)
        : match ?? await ArenaMatch.create(owner, game, entry!, entrants, config, maxSourceBytes);
      const { id } = arena.record;
      const control = { id, controller: new AbortController(), training: trainingQueue(arena.record.trainingConcurrency) };
      const signal = AbortSignal.any([this.shutdownSignal.signal, control.controller.signal]);
      const task = arena.execute({
        signal, program: seat => this.stageProgram(seat, control),
        withRoom: play => this.withBenchmarkSlot(signal, play, true),
      }).catch(error => { this.logger.error(LOG_SOURCE, '分阶段赛归档失败', { id, error }); })
        .finally(() => { this.arenas.delete(id); this.matchOwners.delete(userId); });
      this.arenas.set(id, { match: arena, task, control });
      return response(HTTP_STATUS.accepted, { id });
    } catch (error) { this.matchOwners.delete(userId); throw error; }
  }

  /** 控制信号覆盖排队、模型生成、私训、正式局和自动开赛之间的等待。 */
  private trackMatch(control: MatchExecution, task: Promise<void>) {
    this.controls.set(control.id, control);
    control.done = task.finally(() => {
      if (this.controls.get(control.id) === control) this.controls.delete(control.id);
    });
  }

  /** 在核验归档归属后处理普通赛与杯赛共用的操作。 */
  private async manageRecord(owner: number, game: typeof RA2_GAME | typeof CUP_GAME, id: string, operation: string,
    request: IncomingMessage, root: AgentWorkspace, versions: () => Promise<ReturnType<typeof matchVersions>>) {
    const body = await readJsonBody(request, this.catalog.settings.http.maxRequestBytes);
    const history = matchHistory();
    if (operation === 'organize') return response(HTTP_STATUS.ok, history.edit(owner, game, id, LABELS.parse(body)));
    const control = this.controls.get(id);
    if (operation === 'stop') {
      z.strictObject({}).parse(body);
      if (!control) throw new AgentLabError(HTTP_STATUS.conflict, '比赛已结束或中止');
      control.controller.abort(new Error('发起者已中止比赛'));
      this.drainCancelled(control);
      await control.done;
      history.edit(owner, game, id, { stopped: 1 });
      return response(HTTP_STATUS.ok, { stopped: true });
    }
    z.strictObject({ id: z.literal(id) }).parse(body);
    if (control) throw new AgentLabError(HTTP_STATUS.conflict, '请先中止正在进行的比赛');
    const items = await publications(await versions());
    if (items.items.some(item => item.published)) throw new AgentLabError(HTTP_STATUS.conflict, '请先在「管理比赛 Bot」撤回本场已发布的版本，再删除比赛');
    await root.removeCompetition(id, game === RA2_GAME ? 'ra2_matches' : 'ra2_cups', () => history.remove(owner, game, id));
    this.onlineSeries.delete(id);
    return response(HTTP_STATUS.ok, { deleted: id });
  }

  /** 固定地图组队杯赛独立归档。发起者选择三个账号、运行时和本届附加 MOD。 */
  private async handleCup(owner: number, request: IncomingMessage, url: URL, parts: string[]): Promise<HTTPResponse> {
    const { maxSourceBytes, http: { maxRequestBytes, runPageSize } } = this.catalog.settings;
    const get = request.method === HTTP_METHOD.get;
    const post = request.method === HTTP_METHOD.post;
    const missing = () => new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.matchNotFound);
    if (get && parts.length === 1) {
      const offset = Number(url.searchParams.get(AGENT_LAB_API.offsetParam) ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.invalidOffset);
      const list = matchHistory().cups(owner, offset, runPageSize + 1, url.searchParams.get('category'));
      const cups = await Promise.all(list.slice(0, runPageSize).map(async row => {
        const live = this.cups.get(row.id);
        const match = live?.match ?? await Ra2CupMatch.open(row.id, maxSourceBytes).catch(() => undefined);
        if (!match || match.record.owner !== owner) return { id: row.id, createdAt: row.createdAt, names: ['归档不可用'], live: false };
        const { id, createdAt, entrants, stage, status } = match.record;
        return { id, createdAt, names: entrants.map(e => e.name), portraits: this.portraits(entrants.map(e => e.aiUserId)), live: Boolean(live), stage, ready: status === 'ready', finished: status === 'finished',
          ...matchHistory().labels(owner, CUP_GAME, id) };
      }));
      return response(HTTP_STATUS.ok, { hasMore: list.length > runPageSize, cups, categories: matchHistory().categories(owner, CUP_GAME) });
    }
    let restarting = false;
    let cup: Ra2CupMatch | undefined;
    if (parts.length > 1) {
      const id = parts[1];
      if (!isArtifactId(id)) throw missing();
      const active = this.cups.get(id);
      try { cup = active?.match ?? await Ra2CupMatch.open(id, maxSourceBytes); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === FILE_NOT_FOUND) throw missing();
        throw error;
      }
      if (cup.record.owner !== owner) throw missing();
      if (post && parts.length === 3 && ['organize', 'stop', 'delete'].includes(parts[2])) {
        return this.manageRecord(owner, CUP_GAME, id, parts[2], request, cup.root, async () => cupVersions(cup!));
      }
      if (get && parts.length === 3 && parts[2] === 'metrics') return response(HTTP_STATUS.ok, await cupMetrics(cup));
      if (get && parts.length === 2) return response(HTTP_STATUS.ok, {
        entrants: cup.record.entrants.map(({ name, aiUserId, runtime }) => ({
          name, aiUserId, runtime, avatarPath: this.sqlite.findUserById(aiUserId)?.avatar_path,
        })),
        ...cup.snapshot(Boolean(active)), ...matchHistory().labels(owner, CUP_GAME, id), live: Boolean(active),
      });
      if (parts.length === 3 && parts[2] === 'bots') return this.manageBots(request, cupVersions(cup));
      if (get && parts.length === 5 && parts[2] === 'players' && parts[4] === 'source' && isArtifactId(parts[3])) {
        const run = cup.record.runs.find(r => r.id === parts[3] && r.status === 'finished' && r.hash);
        if (!run) throw missing();
        return response(HTTP_STATUS.ok, { hash: run.hash, source: await cupSource(cup.root, run) });
      }
      if (post && parts.length === 3 && parts[2] === 'invite') return this.invite(request, cup.broadcasts.values());
      if (get && parts.length === 4 && parts[2] === AGENT_LAB_API.replays && isArtifactId(parts[3])) {
        const directory = await cup.replayWorkspace(parts[3]);
        if (!directory) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.replayNotFound);
        return recordingResponse(directory, parts[3], url);
      }
      restarting = parts[2] === 'restart-opening';
      if (!post || parts.length !== 3 || (!restarting && parts[2] !== 'resume')) throw missing();
      const input = await readJsonBody(request, maxRequestBytes);
      if (restarting) {
        z.strictObject({}).parse(input);
        const r = cup.record;
        if (this.cups.has(id) || r.stage !== 'L1' || r.startedAt || r.games.length || !['paused', 'coding'].includes(r.status)) {
          throw new AgentLabError(HTTP_STATUS.conflict, '只有中断的开局编程可以重赛');
        }
      }
      const resume = z.strictObject({ playback: PLAYBACK.optional() }).parse(input);
      if (active || cup.record.status === 'finished') throw new AgentLabError(HTTP_STATUS.conflict, '杯赛正在进行或已经结束');
      if (resume.playback) {
        if (cup.record.status !== 'ready') throw new AgentLabError(HTTP_STATUS.conflict, '只能在首场比赛开始前选择播放方式');
        cup.record.playback = resume.playback;
      }
    } else if (!post) throw new AgentLabError(HTTP_STATUS.methodNotAllowed, AGENT_LAB_MESSAGE.unsupportedMethod);
    const runtime = selectGameConfiguration(this.games.get(RA2_GAME))?.runtime;
    if (!runtime || !('preflight' in runtime)) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.noExecutor);
    const registration = cup ? undefined : z.strictObject({
      seats: z.array(SEAT_SCHEMA).length(ADAPTIVE_TEAM), mods: RA2_MODS.optional(), ...RA2_TIME, ...EXECUTION_FIELDS,
    }).parse(await readJsonBody(request, RA2_RULE_BODY_BYTES));
    const mods = cup?.record.mods ?? registration?.mods;
    const entrants: CupEntrant[] = cup ? cup.record.entrants : registration!.seats.map(seat => {
        const user = this.requireAiUser(seat.aiUserId);
        return { ...seat, name: user.nickname, username: user.username };
      });
    if (new Set(entrants.map(e => e.aiUserId)).size !== entrants.length) {
      throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.duplicatePlayers);
    }
    for (const entrant of entrants) this.cupProfile(entrant);
    await this.checkService(runtime, { ...CUP_RULES, mods, playback: cup?.record.playback ?? registration?.playback });
    if (this.shuttingDown) throw new AgentLabError(HTTP_STATUS.serviceUnavailable, AGENT_LAB_MESSAGE.stopping);
    if (this.matchOwners.has(owner)) throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.activeMatch);
    if (this.matchOwners.size >= this.catalog.settings.maxConcurrentRuns) throw new AgentLabError(HTTP_STATUS.tooManyRequests, AGENT_LAB_MESSAGE.runsFull);
    this.matchOwners.add(owner);
    try {
      const maxTicks = registration?.maxTicks ?? runtime.simulation.maxTicks;
      const match = restarting ? await Ra2CupMatch.restart(cup!.record, maxSourceBytes)
        : cup ?? await Ra2CupMatch.create(owner, entrants, { ...runtime.simulation,
        maxTicks, practiceTicks: Math.min(maxTicks, runtime.simulation.practiceTicks) }, maxSourceBytes, mods, registration?.timeoutRule,
        { trainingConcurrency: registration?.trainingConcurrency, playback: registration?.playback, autoPlay: registration?.autoPlay });
      const { id } = match.record;
      const control = { id, controller: new AbortController() };
      const signal = AbortSignal.any([this.shutdownSignal.signal, control.controller.signal]);
      matchHistory().edit(owner, CUP_GAME, id, { stopped: 0 });
      const task = match.execute({
        signal, service: this.ra2, program: seat => this.stageProgram(seat, control),
        withRoom: play => this.withBenchmarkSlot(signal, play, true),
      }).catch(error => { this.logger.error(LOG_SOURCE, '杯赛归档失败', { id, error }); })
        .finally(() => { this.cups.delete(id); this.matchOwners.delete(owner); });
      this.cups.set(id, { match, task });
      this.trackMatch(control, task);
      return response(HTTP_STATUS.accepted, { id });
    } catch (error) { this.matchOwners.delete(owner); throw error; }
  }

  /** 在新一轮付费推理前复核账号，防止数据库重建后错用同编号的其他账号。 */
  private cupProfile(entrant: CupEntrant) {
    const user = this.requireAiUser(entrant.aiUserId);
    if (user.username !== entrant.username) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.unknownAiUser);
    return this.selectProfile(user, entrant.runtime);
  }

  /** 复用实验台的排队、模型回退、事件持久化和 QuickJS，等待时不消耗编程时限。 */
  private async stageProgram(program: Ra2CupProgram | ArenaProgram, control?: MatchExecution) {
    const { run, workspace } = program;
    const local = program instanceof ArenaProgram;
    const event = local ? program.record : program.cup;
    const game = local ? program.record.game : RA2_GAME;
    const entry = local ? game + '_arena' : CUP_GAME;
    const entrant = event.entrants[local ? program.run.player : program.run.team];
    const profile = this.cupProfile(entrant);
    const input = program.configure(this.agents.getGameAgentInput(game, { id: run.id, name: entrant.name, ...profile },
      local ? program.record.configId : undefined));
    const runtime = local ? this.factories.get(game)!(event.simulation)
      : createRa2Runtime(event.simulation, this.ra2, { mods: program.cup.mods, maps: CUP_RULES.maps, slot: RA2_SLOT });
    // 杯赛续接会新建 Agent 记录。只合并原比赛、本人、第一阶段未交卷的尝试。
    let resume: OpeningProgress | undefined;
    if (!local && program.run.stage === 'L1') {
      const attempts = program.cup.runs.filter(r => r.team === program.run.team && r.stage === 'L1' && r.status === 'failed');
      if (attempts.length) {
        const events = attempts.flatMap(r => matchHistory().openingEvents(r.id, 'set_cup_plan'));
        const remaining = attempts.findLast(r => r.remainingMs !== undefined)?.remainingMs ?? null;
        for (const prior of attempts.reverse()) {
          resume = await openingProgress(await program.root.openChild(prior.id), remaining, events);
          if (resume.draft) break;
        }
        if (resume) input.runOptions.taskPrompt += '\n' + resume.summary;
      }
    }
    const queued = { game: entry, aiUserId: entrant.aiUserId, ...input.model, task: input.runOptions.taskPrompt };
    run.model = profile.model;
    await workspace.appendWorkEvent({ type: AGENT_EVENT.queued, data: queued, created_at: new Date().toISOString() });
    if (this.shuttingDown) throw new Error(AGENT_LAB_MESSAGE.stopping);
    this.sqlite.agentRuns.createAgentRuns([[run.id, event.owner, entrant.aiUserId, entrant.name, entry,
      [profile.provider, profile.model].join(MODEL_ID_SEPARATOR), entrant.username, JSON.stringify(input), event.id]], [queued]);
    await this.queueProgram(input, runtime, program, control, resume);
    const result = this.sqlite.agentRuns.findAgentRun(run.id, event.owner, event.id);
    if (result?.source_hash) run.hash = result.source_hash;
    if (result?.error) run.error = result.error;
  }

  private queueProgram(input: GameAgentInput, runtime: GameRuntime, program: StageProgram, control?: MatchExecution, resume?: OpeningProgress) {
    return new Promise<void>((resolve, reject) => {
      const launch = bindLogRequestId(() => {
        void this.launchAgent(input, runtime, program.workspace, control, program, resume).then(resolve, reject);
      });
      if (this.shuttingDown || control?.controller.signal.aborted) return launch();
      this.pendingRuns.push({ match: control, launch });
      this.launchPendingRuns();
    });
  }

  /** 登录用户只能查询或模拟自己发起的比赛。 */
  private async handleMatch(game: CompetitionGame, owner: number, request: IncomingMessage, url: URL, parts: string[]): Promise<HTTPResponse> {
    const configurations = this.games.get(game);
    const defaultConfig = selectGameConfiguration(configurations);
    if (!configurations || !defaultConfig) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.noExecutor);
    const maxRequestBytes = game === RA2_GAME ? RA2_RULE_BODY_BYTES : this.catalog.settings.http.maxRequestBytes;
    if (parts.length === 1) {
      if (request.method === HTTP_METHOD.get) {
        return response(HTTP_STATUS.ok, {
          game, defaults: defaultConfig.rules, maxTurns: defaultConfig.runtime.maxTurns,
          ...(game === RA2_GAME && { server: await ra2ServiceStatus(this.ra2, this.shutdownSignal.signal) }),
          configurations: [...configurations.values()].map(({ id, name, rules, runtime }) => ({ id, name, rules, maxTurns: runtime.maxTurns })),
          aiUsers: this.options().aiUsers.filter(item => item.available),
        });
      }
      if (request.method === HTTP_METHOD.post) {
        const schema = game === RA2_GAME ? RA2_COMPETITION_SCHEMA : LOCAL_COMPETITION_SCHEMA;
        const params = schema.parse(await readJsonBody(request, maxRequestBytes));
        const base = params.baseMatchId ? (await this.openOwnedMatch(game, params.baseMatchId, owner)).record : undefined;
        const config = selectGameConfiguration(configurations, params.configId ?? base?.configuration?.id);
        if (!config) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.unknownGameConfiguration);
        const originalMatch = params.configId === undefined || params.configId === base?.configuration?.id ? base : undefined;
        const raw = config.runtime.readRules(params.rules ?? originalMatch?.rules ?? config.rules);
        const maxTurns = originalMatch?.maxTurns ?? config.runtime.maxTurns;
        const rules = game === RA2_GAME ? ra2RulesFor(raw, params.seats.length, true) : raw;
        const autoPlay = params.autoPlay === true;
        const execution = game === RA2_GAME ? { autoPlay } : z.object(EXECUTION_FIELDS).parse(params);
        return response(HTTP_STATUS.accepted, await this.startMatch(game, owner, config, rules, params.seats, maxTurns, autoPlay, execution));
      }
    }
    const [, id, collection, artifactId] = parts;
    if (parts.length === 2 && id === AGENT_LAB_API.history && request.method === HTTP_METHOD.get) {
      const offset = Number(url.searchParams.get(AGENT_LAB_API.offsetParam) ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.invalidOffset);
      const { runPageSize } = this.catalog.settings.http;
      const page = matchHistory().list(owner, game, offset, runPageSize + 1, game === RA2_GAME ? url.searchParams.get('category') : null);
      const matches = page.slice(0, runPageSize).map(({ activeCount, failedCount, playerIds, ...entry }) =>
      ({ ...entry, portraits: this.portraits(playerIds.split(',').map(Number)), status: competitionStatus(activeCount, failedCount), ...(game === RA2_GAME && {
        ...matchHistory().labels(owner, game, entry.id), live: this.controls.has(entry.id),
      }) }));
      return response(HTTP_STATUS.ok, { matches, hasMore: page.length > runPageSize,
        ...(game === RA2_GAME && { categories: matchHistory().categories(owner, game) }) });
    }
    if (!id || !isArtifactId(id)) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.matchNotFound);
    try {
      if (game !== RA2_GAME && parts.length === 3 && collection === 'view' && request.method === HTTP_METHOD.get) {
        const live = this.onlineSeries.get(id)?.viewFrame;
        if (live?.owner === owner && live.game === game) return response(HTTP_STATUS.ok, { frame: live.frame });
        await this.openOwnedMatch(game, id, owner);
        return response(HTTP_STATUS.ok, { frame: null });
      }
      const archive = await this.openOwnedMatch(game, id, owner);
      if (parts.length === 3 && collection === 'metrics' && request.method === HTTP_METHOD.get) {
        const selected = url.searchParams.get('simulation') ?? (await archive.readLatestSimulation())?.id;
        if (!selected || !isArtifactId(selected)) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.replayNotFound);
        return response(HTTP_STATUS.ok, await matchMetrics(archive, selected));
      }
      if (parts.length === 3 && (collection === 'restart-opening' || collection === 'resume-opening') && request.method === HTTP_METHOD.post) {
        z.strictObject({}).parse(await readJsonBody(request, maxRequestBytes));
        const record = archive.record;
        const config = selectGameConfiguration(configurations, record.configuration?.id);
        if (!config) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.unknownGameConfiguration);
        const runtime = record.configuration ? this.factories.get(game)!(record.configuration.simulation) : config.runtime;
        if (collection === 'resume-opening') return response(HTTP_STATUS.accepted, await this.resumeOpening(archive, runtime, game));
        const failed = record.players.some(p => {
          const run = this.sqlite.agentRuns.findAgentRun(p.input.id, owner, id);
          return run?.status === AGENT_RUN_STATUS.failed || run?.status === AGENT_RUN_STATUS.interrupted;
        });
        if (!failed || this.controls.has(id) || this.matchOwners.has(owner) || await archive.readLatestSimulation()) {
          throw new AgentLabError(HTTP_STATUS.conflict, '只有正式赛开始前中断的开局编程可以重赛');
        }
        // 重赛用新的比赛与工作区，原记录仍可查阅；不从浏览器接受任何选手、草稿或额度。
        const seats = record.players.map(p => ({ aiUserId: p.id, runtime: p.input.runtime ?? AGENT_RUNTIME.mastra }));
        const rules = game === RA2_GAME ? ra2RulesFor(record.rules, seats.length, true) : record.rules;
        return response(HTTP_STATUS.accepted, await this.startMatch(game, owner, { ...config, runtime }, rules, seats,
          record.maxTurns, record.execution?.autoPlay ?? false, record.execution, record.openingSeed));
      }
      if (game === RA2_GAME && parts.length === 3) {
        const versions = async () => matchVersions(archive, runId => {
          const run = this.sqlite.agentRuns.findAgentRun(runId, owner, id);
          return (run?.game === RA2_GAME || run?.game === RA2_REVISION) && run.status === AGENT_RUN_STATUS.completed ? run.source_hash ?? undefined : undefined;
        }, (await readRevisions(archive))?.runs);
        if (collection === 'playback' && request.method === HTTP_METHOD.post) {
          const { playback } = ROUND_PLAYBACK.parse(await readJsonBody(request, maxRequestBytes));
          const series = this.onlineSeries.get(id);
          if (playback === 'live' && !(await ra2ServiceStatus(this.ra2, this.shutdownSignal.signal)).spectator) {
            throw new AgentLabError(HTTP_STATUS.conflict, '当前服务不支持实时观战');
          }
          if (!series?.task || series !== this.onlineSeries.get(id) || !series.current && series.editingAfter === undefined) {
            throw new AgentLabError(HTTP_STATUS.conflict, '当前没有进行中的正式赛');
          }
          series.nextPlayback = playback;
          return response(HTTP_STATUS.ok, { playback });
        }
        if (collection === 'bots') return this.manageBots(request, await versions());
        if (request.method === HTTP_METHOD.post && ['organize', 'stop', 'delete'].includes(collection)) {
          return this.manageRecord(owner, game, id, collection, request, archive.workspace, versions);
        }
        if (collection === 'invite' && request.method === HTTP_METHOD.post) {
          const live = this.onlineSeries.get(id)?.broadcast;
          return this.invite(request, live ? [live] : []);
        }
      }
      if (parts.length === 2 && request.method === HTTP_METHOD.get) {
        // 先完成异步读档，再连续采样席位状态、开赛控制和进度，避免交卷瞬间返回矛盾状态。
        const revisions = game === RA2_GAME && await readRevisions(archive);
        const { rules, maxTurns, createdAt, players, configuration } = archive.record;
        const participants = players.map(({ input, ...profile }) => {
          const run = this.sqlite.agentRuns.findAgentRun(input.id, owner, id);
          return {
            ...profile, runtime: input.runtime ?? 'mastra', model: run?.model.slice(run.model.indexOf(MODEL_ID_SEPARATOR) + 1) ?? input.model.name,
            subscription: run ? Object.values(LLM_CONSTANTS.subscriptionPrefix).some(prefix => run.model.startsWith(prefix))
              : Boolean(input.codexAccount) || input.model.provider.startsWith(LLM_CONSTANTS.subscriptionPrefix.superGrok),
            runId: input.id, status: run?.status ?? AGENT_RUN_STATUS.interrupted, error: run?.error,
            countdown: this.readCountdown(input, run),
          };
        });
        const failure = participants.find(({ status }) => status === AGENT_RUN_STATUS.failed)
          ?? participants.find(({ status }) => status === AGENT_RUN_STATUS.interrupted);
        const active = participants.some(({ status }) => status === AGENT_RUN_STATUS.running || status === AGENT_RUN_STATUS.queued);
        const series = this.onlineSeries.get(id);
        return response(HTTP_STATUS.ok, {
          game, id, rules, maxTurns, createdAt, players: participants, execution: archive.record.execution,
          ...(game === RA2_GAME && { live: this.controls.has(id), ...matchHistory().labels(owner, game, id) }),
          ...(revisions && { revisions: { simulationId: revisions.simulationId, runs: revisions.runs.map(row => {
            const countdown = this.activeRuns.get(row.id)?.countdown.snapshot();
            // 已封存的长赛程可能有数千份稿件，轮询只查询尚未确认终态的任务。
            const status = row.status === 'finished' && row.hash ? AGENT_RUN_STATUS.completed
              : this.sqlite.agentRuns.findAgentRun(row.id, owner, id)?.status ?? (series?.task ? 'queued' : 'interrupted');
            return { ...row, runId: row.id, status, countdown };
          }) } }),
          configuration: configuration ? { id: configuration.id, name: configuration.name } : null,
          status: competitionStatus(Number(active), Number(Boolean(failure))),
          cancellation: failure ? { player: failure.name, message: failure.error ?? AGENT_LAB_MESSAGE.executionFailed } : null,
          ...(series && { progress: { running: Boolean(series.task), current: series.current, playback: series.playback, nextPlayback: series.nextPlayback, tick: series.tick, error: series.error,
            editingAfter: series.editingAfter, maxTicks: series.maxTicks, stats: series.stats, broadcast: publicBroadcast(series.broadcast) } }),
          simulation: await archive.readLatestSimulation()
        });
      }
      if (collection === AGENT_LAB_API.players && parts.length === 6 && parts[4] === AGENT_LAB_API.tests
        && request.method === HTTP_METHOD.get && isArtifactId(artifactId) && isArtifactId(parts[5])) {
        const run = this.sqlite.agentRuns.findAgentRun(artifactId, owner, id);
        if (!run || run.game !== game && run.game !== RA2_REVISION) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.runNotFound);
        const ws = await archive.openPlayer(run.id);
        if (game !== RA2_GAME) return { statusCode: HTTP_STATUS.ok, headers: JSON_HEADERS, body: await ws.readReplay(parts[5]) };
        return await recordingResponse(ws, parts[5], url);
      }
      if (parts.length === 5 && collection === AGENT_LAB_API.players && parts[4] === AGENT_LAB_API.source
        && request.method === HTTP_METHOD.get && isArtifactId(artifactId)) {
        const run = this.sqlite.agentRuns.findAgentRun(artifactId, owner, id);
        if (!run || run.game !== game && !(game === RA2_GAME && run.game === RA2_REVISION)) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.runNotFound);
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
          if (this.controls.has(id) || this.onlineSeries.get(id)?.task) throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.activeTest);
          const { configuration, players } = archive.record;
          const runtime = configuration ? this.factories.get(game)!(configuration.simulation) : defaultConfig.runtime;
          // 保留旧客户端的同步模拟协议。显式选择开赛方式时改由服务器在后台完成整场。
          const local = game === RA2_GAME ? undefined : z.looseObject({ playback: PLAYBACK.optional() }).parse(body);
          const { playback, ...options } = local ?? {};
          const requestOptions = runtime.readRematch(local ? options : body);
          const resumeId = game === RA2_GAME && 'resumeId' in requestOptions && typeof requestOptions.resumeId === 'string'
            ? requestOptions.resumeId : undefined;
          const start = game === RA2_GAME && 'start' in requestOptions && requestOptions.start === true;
          const latest = resumeId ? await archive.readLatestSimulation() : null;
          if (resumeId && (latest?.id !== resumeId || !latest.incomplete || !latest.summary)) {
            throw new AgentLabError(HTTP_STATUS.conflict, '仅能继续最近一次未完成的赛程');
          }
          const raw = runtime.readRules(latest?.summary?.rules ?? requestOptions.rules ?? archive.record.rules);
          const rules = game === RA2_GAME ? ra2RulesFor(raw, players.length, (start || Boolean(requestOptions.rules)) && !resumeId) : raw;
          if (start && 'playback' in requestOptions && requestOptions.playback) {
            (rules as Ra2Rules).playback = PLAYBACK.parse(requestOptions.playback);
          }
          const issue = runtime.rosterError(rules, players.length);
          if (issue) throw new AgentLabError(HTTP_STATUS.badRequest, issue);
          // 旧档有时未显式指定特殊玩法，核对可用性时不回写已封存的规则。
          const resumedMode = resumeId && 'playback' in requestOptions ? PLAYBACK.optional().parse(requestOptions.playback) : undefined;
          await this.checkService(runtime, resumeId ? { ...structuredClone(rules as Ra2Rules), ...(resumedMode && { playback: resumedMode }) } : rules);
          // 预检需要联机握手，返回时重新核对比赛状态，防止重复启动或把重赛当成首次开赛。
          if (start && (await archive.readLatestSimulation() || this.controls.has(id))) {
            throw new AgentLabError(HTTP_STATUS.conflict, '比赛已启动，请刷新比赛进度');
          }
          return response(game === RA2_GAME || playback ? HTTP_STATUS.accepted : HTTP_STATUS.ok,
            await this.runCompetition(archive, runtime, rules, latest?.seed ?? requestOptions.seed ?? (start ? archive.record.openingSeed : undefined), resumeId, undefined, start, resumedMode ?? playback));
        }
        if (game === RA2_GAME && parts.length === 5 && isArtifactId(artifactId) && isArtifactId(parts[4])
          && request.method === HTTP_METHOD.get) {
          const directory = await archive.openGame(artifactId, parts[4]);
          if (!directory) throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.replayNotFound);
          return await recordingResponse(directory, parts[4], url);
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

  /** 服务不可用时在创建工作区、排队或进入付费推理之前失败。 */
  private async checkService(runtime: GameRuntime, rules?: object, opponent?: string) {
    if (!('preflight' in runtime)) return;
    const parsed = rules && runtime.readRules(rules);
    const issue = await runtime.preflight(this.shutdownSignal.signal, parsed, opponent);
    if (issue) throw new AgentLabError(issue.unavailable ? HTTP_STATUS.serviceUnavailable : HTTP_STATUS.badRequest, issue.message);
    if (rules && parsed) Object.assign(rules, parsed);
  }

  /** 排队时返回原始额度，执行时读取独立时钟，终态使用已冻结的读数。 */
  private readCountdown(input: GameAgentInput, run?: AgentRunRow): AgentCountdownSnapshot | undefined {
    const { timeLimitSeconds } = input.runOptions;
    if (!timeLimitSeconds) return undefined;
    const active = this.activeRuns.get(input.id);
    if (active) return active.countdown.snapshot();
    const remainingMs = run?.remaining_ms ?? (run?.status === AGENT_RUN_STATUS.queued ? timeLimitSeconds * MILLISECONDS_PER_SECOND : null);
    return remainingMs == null ? undefined : { remainingMs, paused: false };
  }

  /** 打开比赛并按账号核对归档归属。 */
  private async openOwnedMatch(game: CompetitionGame, id: string, owner: number) {
    try {
      const match = await MatchArchive.open(game, id, this.catalog.settings.maxSourceBytes);
      if (match.record.id === id && match.record.owner === owner && match.record.players.every(player => player.input.game === game)) return match;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== FILE_NOT_FOUND) throw error;
    }
    throw new AgentLabError(HTTP_STATUS.notFound, AGENT_LAB_MESSAGE.matchNotFound);
  }

  /** 固定一场比赛的规则和参赛人。各席位随后按照公共运行额度编写 Bot。 */
  private async startMatch(game: CompetitionGame, owner: number, config: ConfiguredGame, rules: object,
    seats: z.infer<typeof SEAT_SCHEMA>[], maxTurns: number, autoPlay: boolean, execution?: ExecutionSettings, openingSeed?: number) {
    const { runtime } = config;
    const issue = runtime.rosterError(rules, seats.length);
    if (issue) throw new AgentLabError(HTTP_STATUS.badRequest, issue);
    await this.checkService(runtime, rules);
    if (this.shuttingDown) throw new AgentLabError(HTTP_STATUS.serviceUnavailable, AGENT_LAB_MESSAGE.stopping);
    if (this.matchOwners.has(owner)) throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.activeMatch);
    if (this.matchOwners.size >= this.catalog.settings.maxConcurrentRuns) throw new AgentLabError(HTTP_STATUS.tooManyRequests, AGENT_LAB_MESSAGE.runsFull);
    if (game !== RA2_GAME && new Set(seats.map(seat => seat.aiUserId)).size !== seats.length) throw new AgentLabError(HTTP_STATUS.badRequest, AGENT_LAB_MESSAGE.duplicatePlayers);

    const competitionPrompt = this.catalog.settings.prompts.competition;
    const record: MatchRecord = {
      id: randomUUID(), owner, createdAt: new Date().toISOString(), rules, maxTurns, execution,
      openingSeed: game === RA2_GAME ? openingSeed ?? randomInt(MATCH_SEED_RANGE) : undefined,
      configuration: { id: config.id, name: config.name, simulation: runtime.simulation },
      players: seats.map(({ aiUserId, runtime: selectedRuntime }, index) => {
        const user = this.requireAiUser(aiUserId);
        const profile = this.selectProfile(user, selectedRuntime);
        const input = this.agents.getGameAgentInput(game, { id: randomUUID(), name: user.nickname, ...profile }, config.id);
        const prompt = runtime.competitionPrompt(rules, seats.length, index, maxTurns, competitionPrompt);
        input.runOptions.taskPrompt = [input.runOptions.taskPrompt, prompt].join(LLM_CONSTANTS.text.separator);
        return { id: aiUserId, username: user.username, name: user.nickname, avatarPath: user.avatar_path, input };
      }),
    };
    const assigned = game === RA2_GAME ? ra2RulesFor(rules, seats.length) : null;
    const opening = assigned?.stages?.[0]?.opening ?? assigned?.opening;
    if (!opening) record.players.forEach(({ input }, player) => {
      // 仅提高旧单场比赛的训练额度，保留禁用、无限制和独立实验台配置。
      const options = input.runOptions;
      if (options.maxTestBatches > 0 && options.matchesPerTest > 0) {
        const limit = game === RA2_GAME ? 8 : 64;
        options.maxTestBatches = Math.max(options.maxTestBatches, limit);
        options.taskPrompt += '\n训练上限 ' + options.maxTestBatches + ' 批，无需用完。';
        if (input.defaultOptions.maxSteps > 0) {
          input.defaultOptions.maxSteps = Math.max(input.defaultOptions.maxSteps, 8 + options.maxTestBatches * 5);
        }
      }
      const next = assigned ? redPairing(assigned, record.players, player, record.openingSeed!, [])
        : localPairing(game === TANK_GAME ? rules as TankRules : null, record.players, player);
      input.runOptions.taskPrompt += '\n' + next + '\n' + WORK_PACING;
    });
    this.matchOwners.add(owner);
    try {
      const { agents, archive } = await MatchArchive.create(game, record, this.catalog.settings.maxSourceBytes);
      const training = assigned ? trainingService(this.ra2, assigned.trainingConcurrency) : this.ra2;
      const programs = assigned && opening && 'preflight' in runtime ? record.players.map(({ input }, player) => {
        const run: Ra2Revision = { id: input.id, player, stageIndex: 0, stageGames: 0, after: 0, status: 'queued' };
        const program = new Ra2Program(record, assigned, run, agents[player], opening, runtime.simulation, training, async () => {});
        program.configure(input);
        return program;
      }) : undefined;
      if (programs) await archive.workspace.writeMetadata('match.json', record);
      const queued = record.players.map(({ id, input }) => ({ game: input.game, aiUserId: id, ...input.model, task: input.runOptions.taskPrompt }));
      await Promise.all(agents.map((workspace, index) => workspace.appendWorkEvent({ type: AGENT_EVENT.queued, data: queued[index], created_at: record.createdAt })));
      if (this.shuttingDown) throw new AgentLabError(HTTP_STATUS.serviceUnavailable, AGENT_LAB_MESSAGE.stopping);
      this.sqlite.agentRuns.createAgentRuns(record.players.map(({ id, name, username, input }) =>
        [input.id, owner, id, name, input.game, [input.model.provider, input.model.name].join(MODEL_ID_SEPARATOR), username, JSON.stringify(input), record.id]), queued);
      this.queueOpening(archive, runtime, assigned, agents, training, programs, autoPlay);
      this.logger.info(LOG_SOURCE, '编程比赛已创建', { game, matchId: record.id, ownerId: owner, playerCount: record.players.length });
      return { id: record.id };
    } catch (error) {
      this.matchOwners.delete(owner);
      throw error;
    }
  }

  /** 新建和恢复统一使用原工作区、并发队列与开赛控制。 */
  private queueOpening(archive: MatchArchive, runtime: GameRuntime, assigned: Ra2Rules | null, agents: AgentWorkspace[],
    training: Ra2Service, programs: Ra2Program[] | undefined, autoPlay: boolean, resume?: Map<string, OpeningProgress>) {
    const { record } = archive;
    const { owner, rules, execution } = record;
    const match = { id: record.id, controller: new AbortController(), training: assigned ? undefined : trainingQueue(execution?.trainingConcurrency) };
    const jobs = record.players.map(({ input }, index) => new Promise<void>((resolve, reject) => {
      if (resume && !resume.has(input.id)) return resolve();
      const executor = assigned ? createRa2Runtime(runtime.simulation, training, { ...assigned, slot: assigned.slots[index] }) : runtime;
      const launch = bindLogRequestId(() => {
        void this.launchAgent(input, executor, agents[index], match, programs?.[index], resume?.get(input.id)).then(resolve, reject);
      });
      this.pendingRuns.push({ match, launch });
    }));
    const ready = Promise.allSettled(jobs).then(() => { this.matchOwners.delete(owner); });
    if (autoPlay) {
      // 编程和联赛都由服务端驱动，关闭比赛页不影响交卷和开赛。
      const task = ready.then(async () => {
        if (this.shuttingDown || match.controller.signal.aborted) {
          this.onlineSeries.delete(record.id);
          return;
        }
        while (this.manualTests.has(owner) || this.activeTests >= this.catalog.settings.maxConcurrentTests) {
          await delay(500, undefined, { signal: AbortSignal.any([this.shutdownSignal.signal, match.controller.signal]) });
        }
        await this.runCompetition(archive, runtime, rules, record.openingSeed, undefined, match, false, !assigned && execution ? execution.playback ?? 'simulate' : undefined);
        await this.onlineSeries.get(record.id)?.task;
      }).catch(error => {
        this.onlineSeries.set(record.id, { error: match.controller.signal.aborted ? '比赛已中止'
          : error instanceof AgentLabError ? error.message : '自动开赛已中断，可以使用已交卷的 Bot 重赛' });
      });
      this.onlineSeries.set(record.id, { task });
      this.trackMatch(match, task);
    } else if (assigned) this.trackMatch(match, ready);
    this.launchPendingRuns();
  }

  /** 先核验所有账号、工作区和冻结时钟，最后原子重排未交卷席位。 */
  private async resumeOpening(archive: MatchArchive, runtime: GameRuntime, game: CompetitionGame) {
    const { record } = archive;
    const { id, players, owner } = record;
    const conflict = (message: string) => new AgentLabError(HTTP_STATUS.conflict, message);
    if (this.controls.has(id) || this.matchOwners.has(owner) || await archive.readLatestSimulation()) {
      throw conflict('只能接续已中断的开局编程');
    }
    // 尚未产生任何正式赛结果，原抽签种子不变，淘汰阶段使用一次抽签的签表。
    const rules = game === RA2_GAME ? ra2RulesFor(record.rules, players.length, true) : null;
    if (rules) await this.checkService(runtime, structuredClone(rules));
    const budget = rules?.stages?.[0]?.opening ?? rules?.opening;
    const training = trainingService(this.ra2, rules?.trainingConcurrency);
    const agents = await Promise.all(players.map(({ input }) => archive.openPlayer(input.id)));
    const resume = new Map<string, OpeningProgress>();
    const programs = rules && budget && 'preflight' in runtime ? players.map(({ input }, player) => new Ra2Program(record, rules,
      { id: input.id, player, stageIndex: 0, stageGames: 0, after: 0, status: 'queued' },
      agents[player], budget, runtime.simulation, training, async () => {})) : undefined;
    for (const [index, seat] of players.entries()) {
      const run = this.sqlite.agentRuns.findAgentRun(seat.input.id, owner, id);
      if (!run || run.game !== game || run.ai_user_id !== seat.id) throw conflict('缺少原始席位记录，无法恢复');
      if (run.status === AGENT_RUN_STATUS.completed && run.source_hash) {
        await agents[index].readFinal(run.source_hash);
        continue;
      }
      if (run.status !== AGENT_RUN_STATUS.failed && run.status !== AGENT_RUN_STATUS.interrupted) throw conflict('该比赛尚未中断');
      if (run.remaining_ms === 0) throw conflict(seat.name + ' 编程时间已用完且未交卷，无法继续');
      const user = this.requireAiUser(seat.id);
      if (user.username !== seat.username) throw conflict('参赛账号已变更');
      const profile = this.selectProfile(user, seat.input.runtime);
      const progress = await openingProgress(agents[index], run.remaining_ms,
        matchHistory().openingEvents(run.id, SERIES_TOOLS.training));
      resume.set(run.id, progress);
      const program = programs?.[index];
      if (program) {
        const input = this.agents.getGameAgentInput(RA2_GAME, { id: run.id, name: seat.name, ...profile }, record.configuration?.id);
        seat.input = program.configure(input, Boolean(progress.draft));
        Object.assign(program.run, { knowledgeUsed: progress.knowledge, reviewsUsed: progress.reviews, trainingUsed: progress.batches });
        if (progress.training && program.canUse(SERIES_TOOLS.training)) {
          progress.summary += '\n已沿用上次陪练设置 ' + program.setTraining(progress.training).report;
        }
      }
      seat.input.runOptions.taskPrompt += '\n' + progress.summary;
    }
    if (!resume.size || this.controls.has(id) || this.matchOwners.has(owner) || this.shuttingDown) throw conflict('比赛状态已改变，请刷新后重试');
    if (this.matchOwners.size >= this.catalog.settings.maxConcurrentRuns) throw new AgentLabError(HTTP_STATUS.tooManyRequests, AGENT_LAB_MESSAGE.runsFull);
    matchHistory().resumeOpening(owner, id, [...resume.keys()], game);
    this.matchOwners.add(owner);
    this.onlineSeries.delete(id);
    this.queueOpening(archive, runtime, rules, agents, training, programs, record.execution?.autoPlay ?? false, resume);
    return { id, resumed: resume.size };
  }

  /** 改稿任务复用账号和模型队列，不重复登记报名选手，也不改变开局交卷。 */
  private async improve(program: Ra2Program, control: MatchExecution) {
    const { run, record, workspace } = program;
    const player = record.players[run.player];
    const user = this.requireAiUser(player.id);
    if (user.username !== player.username) throw new Error(AGENT_LAB_MESSAGE.unknownAiUser);
    const profile = this.selectProfile(user, player.input.runtime);
    const input = program.configure(this.agents.getGameAgentInput(RA2_GAME, {
      id: run.id, name: player.name, ...profile,
    }, record.configuration?.id));
    const queued = { game: RA2_REVISION, aiUserId: player.id, ...input.model, task: input.runOptions.taskPrompt };
    run.model = profile.model;
    await workspace.appendWorkEvent({ type: AGENT_EVENT.queued, data: queued, created_at: new Date().toISOString() });
    control.controller.signal.throwIfAborted();
    if (this.shuttingDown) throw new Error(AGENT_LAB_MESSAGE.stopping);
    this.sqlite.agentRuns.createAgentRuns([[run.id, record.owner, player.id, player.name, RA2_REVISION,
      [profile.provider, profile.model].join(MODEL_ID_SEPARATOR), player.username, JSON.stringify(input), record.id]], [queued]);
    const runtime = createRa2Runtime(record.configuration!.simulation, this.ra2, { ...program.rules, slot: program.rules.slots[run.player] });
    await this.queueProgram(input, runtime, program, control);
    const result = this.sqlite.agentRuns.findAgentRun(run.id, record.owner, record.id);
    if (result?.error) run.error = result.error;
  }

  /** 读取每个席位的提交，在可信执行器中模拟并持久化录像。 */
  private async runCompetition(archive: MatchArchive, runtime: GameRuntime, rules: object, seed = randomInt(MATCH_SEED_RANGE),
    resumeId?: string, automatic?: MatchExecution, manualStart = false, playback?: Playback) {
    const { id, owner, maxTurns, players } = archive.record;
    if (this.manualTests.has(owner)) throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.activeTest);
    const runs = players.map(({ input }) => this.sqlite.agentRuns.findAgentRun(input.id, owner, id));
    if (runs.some((run) => !run || run.status === AGENT_RUN_STATUS.failed || run.status === AGENT_RUN_STATUS.interrupted)) {
      throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.matchCancelled);
    }
    if (runs.some((run) => run?.status !== AGENT_RUN_STATUS.completed || !run.source_hash)) {
      throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.matchNotReady);
    }
    if (this.shuttingDown || this.activeTests >= this.catalog.settings.maxConcurrentTests) {
      throw new AgentLabError(HTTP_STATUS.tooManyRequests, toolFeedback.lab.testsFull);
    }
    this.manualTests.add(owner);
    const series: OnlineSeries = { playback };
    const control = automatic ?? { id, controller: new AbortController() };
    const signal = AbortSignal.any([this.shutdownSignal.signal, control.controller.signal]);
    const execute = async () => {
      const simulation = await archive.createSimulation(runtime.keepHistory, resumeId);
      const { botInterface } = await runtime.readSpec();
      let result;
      try {
        const bots = await Promise.all(players.map(async ({ input, username, name }, index) => {
          const workspace = await archive.openPlayer(input.id);
          const source = await workspace.readFinal(runs[index]!.source_hash!);
          return { playerId: input.id, username, nickname: name, source };
        }));
        if ('preflight' in runtime) {
          const plan = ra2RulesFor(rules, players.length);
          series.playback = playback ?? plan.playback ?? 'simulate';
          const log = (automatic || manualStart) && hasBreaks(plan) ? { simulationId: simulation.id, runs: [] }
            : resumeId ? await readRevisions(archive) : undefined;
          const editing = log?.simulationId === simulation.id ? new Ra2Intermissions(log, archive, simulation.directory, plan,
            seed, bots, runtime.simulation, trainingService(this.ra2, plan.trainingConcurrency), signal, seat => this.improve(seat, control), after => {
              series.editingAfter = after;
              series.current = series.stats = series.broadcast = undefined;
            }) : undefined;
          if (editing) await editing.save();
          result = await runtime.simulateMatch(bots, botInterface, rules, maxTurns, seed, signal, {
            withRoom: play => this.withBenchmarkSlot(signal, play, true),
            prepare: editing?.prepare.bind(editing), versions: editing?.versionsFor.bind(editing),
            resumed: simulation.resumed,
            playback: () => series.playback,
            beforeWindow: () => {
              if (series.nextPlayback === 'pause') throw new RoundPause();
            },
            beforeRound: () => {
              if (series.nextPlayback === 'pause') throw new RoundPause();
              if (series.nextPlayback) series.playback = series.nextPlayback;
              series.nextPlayback = undefined;
            },
            starting: fixture => {
              series.current = fixture; series.tick = 0; series.stats = {};
              series.maxTicks = plan.stages?.[fixture.stageIndex ?? 0].maxTicks ?? plan.maxTicks ?? maxTurns;
            },
            stats: row => { if (series.stats) series.stats[row.player] = row; },
            frame: tick => { series.tick = tick; },
            broadcast: room => { series.broadcast = room; },
            save: simulation.saveGame, checkpoint: simulation.checkpoint,
          });
        } else {
          const live = playback === 'live';
          const deadline = live ? signal : AbortSignal.any([signal, AbortSignal.timeout(this.catalog.settings.runTimeoutMs)]);
          result = await runtime.simulateMatch(bots, botInterface, rules, maxTurns, seed, deadline, {
            onView: live ? frame => { series.viewFrame = { owner, game: players[0].input.game, frame }; series.tick = frame.tick; } : undefined,
          });
        }
      } catch (cause) {
        // 主动轮间暂停直接保留最近一次逐局检查点，释放房间和后台任务。
        if (cause instanceof RoundPause) return { paused: true };
        const error = cause instanceof Error ? cause : new Error(String(cause));
        await simulation.finish(seed, error);
        this.logger.warn(LOG_SOURCE, '编程比赛模拟失败', { matchId: id, simulationId: simulation.id, error: error.message });
        throw new AgentLabError(HTTP_STATUS.unprocessableContent, error.message);
      }
      return simulation.finish(seed, result);
    };
    const execution = ('preflight' in runtime ? execute() : this.withTestSlot(execute)).finally(() => this.manualTests.delete(owner));
    if (!('preflight' in runtime) && !playback) return execution;
    // 后台比赛可能持续数小时。立即释放请求，由比赛详情提供进度和最终录像。
    this.onlineSeries.set(id, series);
    if (!automatic && 'preflight' in runtime) matchHistory().edit(owner, RA2_GAME, id, { stopped: 0 });
    series.task = execution.then(() => { this.onlineSeries.delete(id); }, error => {
      series.task = undefined;
      series.viewFrame = undefined;
      series.broadcast = undefined;
      series.error = control.controller.signal.aborted ? '发起者已中止比赛'
        : error instanceof AgentLabError ? error.message : '比赛执行失败，请检查服务后重试';
    });
    if (!automatic) this.trackMatch(control, series.task);
    return { id, seed, running: true };
  }

  /** 从该 AI 用户的有序连接中挑选第一个兼容项。 */
  private selectProfile(user: UserRow, requested?: SeatRuntime) {
    const first = { mastra: this.agents.candidates(user.id, 'mastra')[0], codex: this.agents.candidates(user.id, 'codex')[0] };
    const runtime = requested ?? this.preferredRuntime(user, first);
    const candidate = first[runtime];
    if (!candidate) throw new AgentLabError(HTTP_STATUS.badRequest, '该 AI 用户没有适用于所选后端的模型连接');
    return this.agents.profile(user.id, runtime, candidate);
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
  private launchAgent(input: GameAgentInput, runtime: GameRuntime, workspace?: AgentWorkspace, match?: MatchExecution,
    program?: StageProgram, resume?: OpeningProgress): Promise<void> {
    const { id } = input;
    const controller = new AbortController();
    const remaining = resume?.remainingMs ?? (program instanceof Ra2Program ? undefined : program?.run.previousAttempt?.remainingMs);
    const seconds = remaining === undefined ? input.runOptions.timeLimitSeconds : remaining / MILLISECONDS_PER_SECOND;
    const countdown = program ? new CompetitionClock(seconds) : new AgentCountdown(seconds);
    if (program && countdown instanceof CompetitionClock) {
      program.clock = countdown;
      program.run.status = 'coding';
      program.run.startedAt = new Date().toISOString();
    }
    if (this.shuttingDown) controller.abort();
    // 冻结时间正常退出时精确写入，进程意外退出时至多回退一个检查间隔。
    const checkpoint = input.game === RA2_GAME && match && !program?.previous ? setInterval(() => {
      const ms = countdown.snapshot().remainingMs;
      if (ms !== null) try { matchHistory().saveClock(id, ms); }
      catch { this.logger.warn(LOG_SOURCE, '保存开局编程时钟失败', { runId: id }); }
    }, OPENING_CHECKPOINT_MS).unref() : undefined;
    const task = this.runAgent(input, runtime, countdown, controller.signal, workspace, match?.controller.signal, program, match?.training, resume)
      .then((outcome) => {
        if (match && (!program || program instanceof Ra2Program && !program.previous) && outcome.status === AGENT_RUN_STATUS.failed) {
          this.cancelMatch(match, input.name, outcome.failure);
        }
      })
      .catch((error) => {
        this.logger.error(LOG_SOURCE, '记录 Agent 任务终态失败', { runId: id, error });
        const status = this.shuttingDown ? AGENT_RUN_STATUS.interrupted : AGENT_RUN_STATUS.failed;
        this.sqlite.agentRuns.finishAgentRun(id, status, null, null, AGENT_LAB_MESSAGE.executionFailed, countdown.stop().remainingMs);
        if (match && status === AGENT_RUN_STATUS.failed) this.cancelMatch(match, input.name, AGENT_LAB_MESSAGE.executionFailed);
      })
      .finally(() => {
        clearInterval(checkpoint);
        if (program?.clock) {
          program.run.remainingMs = program.clock.stop().remainingMs ?? 0;
          program.run.pausedMs = program.clock.pausedMs;
          program.run.timedOut = program.clock.signal.aborted;
        }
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
    const message = `编程中断：${player} 无法完成提交。${failure ?? ''}`;
    this.logger.warn(LOG_SOURCE, '编程比赛已取消', { matchId: match.id, player, reason: failure });
    match.controller.abort(new Error(message));
    this.drainCancelled(match);
  }

  /** 被取消的队列项只执行终态写入，不再等待模型空位。 */
  private drainCancelled(match: MatchExecution) {
    for (let index = this.pendingRuns.length - 1; index >= 0; index--) {
      if (this.pendingRuns[index].match === match) this.pendingRuns.splice(index, 1)[0].launch();
    }
  }

  /** 运行 Agent 并保存流式工具、消息和终态。 */
  private async runAgent(input: GameAgentInput, runtime: GameRuntime, countdown: AgentCountdown,
    shutdownSignal: AbortSignal, matchWorkspace?: AgentWorkspace,
    matchSignal?: AbortSignal, program?: StageProgram, training?: TrainingQueue, resume?: OpeningProgress) {
    const { id, runOptions } = input;
    const { taskPrompt, matchesPerTest } = runOptions;
    const testsEnabled = matchesPerTest >= 1;
    const signal = AbortSignal.any([shutdownSignal, ...matchSignal ? [matchSignal] : [],
      ...program?.clock ? [program.clock.signal] : []]);
    const configuredTools = Object.entries(input.tools);
    const toolsAfterTimeout = configuredTools.filter(([, tool]) => tool.allowAfterTimeout).map(([id]) => id);
    const submitToolId = configuredTools.find(([, tool]) => tool.handler === AGENT_TOOL.submitBot)?.[0];
    const testToolId = configuredTools.find(([, tool]) => tool.handler === AGENT_TOOL.testBot)?.[0];
    const finalizeToolId = configuredTools.find(([, tool]) => tool.handler === AGENT_TOOL.finalizeBot)?.[0];
    let submitted: BotSubmission | undefined;
    let finalText = '';
    let failure: string | null = null;
    let usedLastSubmission = false;
    let archiveWrites = Promise.resolve();
    const recordEvent: RecordAgentEvent = (type, data) => {
      if (!matchWorkspace) return this.sqlite.agentRuns.appendAgentEvent(id, type, data);
      if (program instanceof ArenaProgram) program.observe(type, data);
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
          program?.clock?.check();
          this.sqlite.agentRuns.saveAgentSubmission(id, value.hash, value.summary);
          submitted = value;
          if (program) program.run.hash = value.hash;
        }, recordEvent, program, input.aiUserId, training, resume);
      if (resume) {
        await recordEvent(AGENT_EVENT.status, { message: resume.summary });
        if (resume.draft) await tools.restoreDraft(resume.draft, resume.passed);
      }
      if (program) {
        const source = await program.initialSource();
        if (source) await tools.inherit(source);
        if (program instanceof ArenaProgram) {
          const draft = await program.resumedDraft();
          if (draft) await tools.restoreDraft(draft, program.previouslyVerified(draft));
        }
        await program.checkpoint();
      }
      // 由这一层统一处理重试，同一个工作区、提交和测试计数跨模型请求保留。
      const candidates = this.agents.candidates(input.aiUserId!, input.runtime);
      if (!candidates.length) throw new Error('用户模型连接已移除');
      let index = 0;
      let retries = 0;
      let requestedSubmission = false;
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
          if (input.game === RA2_GAME && !hasDraft && !submitted) {
            prompt += '\n上次请求中断。先查 get_remaining_time，尽快用 save_bot 保存可运行的短初稿，随后再分步完善。';
          }
        }
        let generating = false;
        try {
          const candidate = candidates[index];
          if (!this.sqlite.models.hasRoute(input.aiUserId!, candidate)) throw new Error('用户模型连接已移除');
          const profile = this.agents.profile(input.aiUserId!, input.runtime, candidate);
          const current = this.agents.getGameAgentInput(input.game, { id, name: input.name, ...profile }, input.configId);
          current.runOptions = runOptions;
          if (matchWorkspace) current.defaultOptions.maxSteps = input.defaultOptions.maxSteps;
          if (program) {
            current.instructions = input.instructions;
            current.skills = input.skills;
            current.tools = input.tools;
            current.defaultOptions.modelSettings.maxOutputTokens = input.defaultOptions.modelSettings.maxOutputTokens;
            program.run.model = current.model.name;
          }
          if (index || current.model.provider !== input.model.provider || current.model.name !== input.model.name) {
            this.sqlite.agentRuns.updateAgentModel(id, [profile.provider, profile.model].join(MODEL_ID_SEPARATOR), JSON.stringify(current));
            await recordEvent(AGENT_EVENT.status, { runtime: input.runtime, provider: profile.provider, model: profile.model });
          }
          const agent = await this.agents.createGameSession({ ...current, maxRetries: 0 },
            { handlers: tools.handlers, countdown: program ? undefined : countdown }, candidate.keyId);
          // Codex 的比赛操作通过结构化决策转发。改稿先把本人源码交给模型，避免误判没有工具。
          let needsDraft = Boolean((program?.previous || resume?.draft) && input.runtime === AGENT_RUNTIME.codex);
          generating = true;
          const result = await agent.generate(prompt, {
            onEvent: recordEvent,
            abortSignal: signal,
            prepareStep: () => {
              program?.clock?.check();
              const state = tools.state();
              if (state.finalized) return { toolChoice: LLM_CONSTANTS.toolChoice.none };
              if (needsDraft) {
                needsDraft = false;
                return { activeTools: [AGENT_TOOL.readBot], toolChoice: { type: LLM_CONSTANTS.role.tool, toolName: AGENT_TOOL.readBot } };
              }
              // 仅向杯赛模型展示当前能生效的操作。结束训练后仍可复盘、选边、提交通过的稿件或回滚。
              if (program) {
                if ((program instanceof ArenaProgram || program instanceof Ra2Program) && state.readyToSubmit && !submitted && submitToolId) {
                  return { activeTools: [submitToolId], toolChoice: { type: LLM_CONSTANTS.role.tool, toolName: submitToolId } };
                }
                const activeTools = configuredTools.filter(([, { handler }]) => {
                  if (!submitted && SUBMISSION_TOOLS.has(handler)) return false;
                  if (!state.canReview && (handler === RA2_TOOLS.review || handler === ARENA_TOOLS.review)) return false;
                  if ((program instanceof Ra2Program || program instanceof ArenaProgram) && !program.canUse(handler)) return false;
                  if (program instanceof Ra2Program && (handler === AGENT_TOOL.readBot || handler === AGENT_TOOL.editBot)) return state.hasDraft;
                  if (program instanceof ArenaProgram) {
                    if (state.budgetExhausted && (handler === AGENT_TOOL.saveBot || handler === AGENT_TOOL.editBot
                      || handler === ARENA_TOOLS.opponents)) return false;
                    if (handler === AGENT_TOOL.readBot || handler === AGENT_TOOL.editBot) return state.hasDraft;
                    if (handler === ARENA_TOOLS.opponents) return Boolean(program.previous);
                    if (handler === ARENA_TOOLS.repeat) return program.canRepeat && !state.budgetExhausted;
                  }
                  if (handler === AGENT_TOOL.testBot) return state.hasDraft && !state.budgetExhausted;
                  if (handler === AGENT_TOOL.submitBot) return state.readyToSubmit;
                  if (handler === AGENT_TOOL.finalizeBot) return Boolean(submitted);
                  return true;
                }).map(([name]) => name);
                // 实测中部分模型只记住首轮的工具列表。在第一份有效提交前引导它立即验证新稿。
                if (program instanceof ArenaProgram && !submitted && testToolId && state.needsTest && !state.budgetExhausted) {
                  return { activeTools, toolChoice: { type: LLM_CONSTANTS.role.tool, toolName: testToolId } };
                }
                return { activeTools };
              }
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
          generating = false;
          finalText = result.text;
          await tools.drain();
          signal.throwIfAborted();
          const state = tools.state();
          if ((program instanceof ArenaProgram || program instanceof Ra2Program) && !submitted && !requestedSubmission && state.hasDraft
            && (!state.budgetExhausted || state.readyToSubmit)) {
            requestedSubmission = true;
            await recordEvent(AGENT_EVENT.modelRetry, { attempt: attempt + 1, delayMs: 0, message: '草稿尚未交卷，接续测试与提交。' });
            continue;
          }
          if (!submitted) failure = countdown.snapshot().remainingMs === 0 ? AGENT_LAB_MESSAGE.timedOutWithoutSubmission
            : !testsEnabled ? AGENT_LAB_MESSAGE.noSubmission
            : state.budgetExhausted ? AGENT_LAB_MESSAGE.noTestedSubmission : AGENT_LAB_MESSAGE.noPassedSubmission;
          usedLastSubmission = Boolean(submitted && !state.finalized && state.budgetExhausted);
          break;
        } catch (error) {
          await tools.drain();
          signal.throwIfAborted();
          const issue = classifyAgentRequestFailure(error);
          const diagnostic = requestDiagnostic(error);
          // 部分流式请求被提前截断，只抛出未分类异常。仅生成阶段允许有限重试，不重试明确的鉴权、欠费及参数错误。
          if (generating && input.game === RA2_GAME && issue.message.startsWith('模型请求执行失败')
            && (!diagnostic.status || diagnostic.status >= 500)) {
            issue.retryable = true;
            issue.message = '模型生成中断，未返回明确的服务商错误。';
          }
          const exhausted = countdown.snapshot().remainingMs === 0 || tools.state().finalized;
          if (!exhausted && index + 1 < candidates.length) {
            index++;
            await recordEvent(AGENT_EVENT.modelRetry, { attempt: attempt + 1, delayMs: 0, message: '当前连接失败，尝试下一条可用连接。' });
            continue;
          }
          if (exhausted || !issue.retryable || retries >= input.maxRetries) {
            failure = issue.retryable && retries >= input.maxRetries ? `${issue.message}重试次数已用完。` : issue.message;
            this.logger.warn(LOG_SOURCE, 'Agent 模型请求失败', { runId: id, attempt: attempt + 1, reason: failure, ...diagnostic });
            await recordEvent(AGENT_EVENT.error, { message: failure, ...diagnostic });
            break;
          }
          const delayMs = Math.min(MAX_MODEL_RETRY_DELAY_MS, MODEL_RETRY_DELAY_MS * (2 ** retries++));
          this.logger.warn(LOG_SOURCE, 'Agent 模型请求将重试', { runId: id, attempt: attempt + 1, delayMs, reason: issue.message, ...diagnostic });
          await recordEvent(AGENT_EVENT.modelRetry, { attempt: attempt + 1, delayMs, message: `${issue.message}准备重试模型请求。` });
          await delay(delayMs, undefined, { signal });
        }
      }
    } catch (error) {
      failure = program?.clock?.signal.aborted ? '比赛编程时间已用完。' : shutdownSignal.aborted ? AGENT_LAB_MESSAGE.stopped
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
    recordEvent: RecordAgentEvent, program?: StageProgram, aiUserId?: number, training?: TrainingQueue, resume?: OpeningProgress) {
    const { matchesPerTest, maxTestBatches } = runOptions;
    const testsEnabled = matchesPerTest >= 1;
    const feedback = toolFeedback.lab;
    let queue = Promise.resolve();
    const tested = new Map<string, BenchmarkResult>();
    const recordings = new Set<string>(resume?.recordings);
    // 任务内按最近采用时间排序，跨模型请求重试时沿用。
    const submissions = new Map<string, BotSubmission & { submittedAt: string }>();
    let draftHash: string | undefined;
    let submittedHash: string | undefined;
    let finalized = false;
    const pace = new ReviewPace(runOptions.timeLimitSeconds);
    let batches = resume?.batches ?? (program instanceof ArenaProgram ? program.usedBatches : 0);
    /** 交卷后保护最后一个提交。 */
    function requireOpen() {
      if (finalized) throw new Error(feedback.finalized);
    }
    /** 让 Agent 在每一步看到当前工作区的有效版本和预算。 */
    function state() {
      const remainingBatches = !testsEnabled ? 0 : maxTestBatches === UNLIMITED_AGENT_LIMIT ? null : Math.max(0, maxTestBatches - batches);
      return {
        canReview: pace.available(countdown.snapshot().remainingMs),
        finalized, remainingBatches, budgetExhausted: testsEnabled && remainingBatches === 0, hasDraft: draftHash !== undefined,
        needsTest: draftHash !== undefined && !tested.has(draftHash),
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
    const activateSubmission = async (source: string, { hash, summary }: BotSubmission, restored = false, inherited = false) => {
      await workspace.writeFinal(source);
      signal.throwIfAborted();
      onSubmit({ hash, summary });
      submittedHash = hash;
      submissions.delete(hash);
      submissions.set(hash, { hash, summary, submittedAt: new Date().toISOString() });
      const lines = source.split(/\r?\n/).length - Number(source.endsWith('\n'));
      await recordEvent(AGENT_EVENT.submission, { hash, summary, tested: testsEnabled, restored, inherited, lines });
      if (program) await program.checkpoint();
      this.logger.info(LOG_SOURCE, 'Agent 已保存有效提交', { runId: id, hash, restored });
    };
    /** 串行工具函数，并把安全的错误信息写入任务记录。 */
    const tool = <T>(name: string, work: (input: unknown) => Promise<T>): ToolHandler => (input) => {
      const execute = () => queue.then(async () => {
        signal.throwIfAborted();
        program?.clock?.check();
        try {
          const reviewing = name === RA2_TOOLS.review || name === ARENA_TOOLS.review;
          if (program && reviewing && !state().canReview) throw new Error('请先根据已有战报改稿、训练或交卷，末段时间留给验证。');
          if (program instanceof Ra2Program) program.consume(name);
          if (program instanceof ArenaProgram && (name === ARENA_TOOLS.guide || name === ARENA_TOOLS.review)) {
            program.consume(name);
            await program.checkpoint();
          }
          const value = await work(input);
          if (reviewing) pace.read();
          if (name === AGENT_TOOL.testBot) pace.changed();
          return value;
        }
        catch (error) {
          const message = (error as NodeJS.ErrnoException).code === FILE_NOT_FOUND ? feedback.noDraft : (error as Error).message;
          await recordEvent(AGENT_EVENT.toolError, { name, message });
          this.logger.warn(LOG_SOURCE, 'Agent 工具失败', { runId: id, tool: name, reason: message });
          throw new Error(message);
        }
      });
      const next = program?.clock && name === AGENT_TOOL.testBot ? program.clock.simulate(execute) : execute();
      queue = next.then(() => undefined, () => undefined);
      return next;
    };
    /** 整稿和局部编辑共用版本保护、体积上限及评测状态。 */
    const saveDraft = async ({ source, summary }: z.infer<typeof WRITE_SCHEMA>) => {
      requireOpen();
      if (testsEnabled && state().readyToSubmit && !submittedHash) throw new Error(feedback.submitPassedDraft);
      const hash = await workspace.writeDraft(source);
      if (draftHash !== hash) pace.changed();
      draftHash = hash;
      await recordEvent(AGENT_EVENT.candidate, { hash, summary });
      if (program instanceof ArenaProgram) await program.checkpoint();
      this.logger.info(LOG_SOURCE, 'Agent 候选已保存', { runId: id, hash });
      return { hash };
    };
    const arena = program instanceof ArenaProgram ? program : undefined;
    const series = program instanceof Ra2Program ? program : undefined;
    const cup = program instanceof ArenaProgram || program instanceof Ra2Program ? undefined : program;
    const handlers = {
      [AGENT_TOOL.readGameSpecHandler]: tool(AGENT_TOOL.getGameSpec, async () => {
        const spec = (series || cup) && 'preflight' in runtime ? await runtime.readSpec(testsEnabled) : await runtime.readSpec();
        return arena ? arena.spec(spec) : spec;
      }),
      ...(series && {
        [SERIES_TOOLS.history]: tool(SERIES_TOOLS.history, async input => series.history(input)),
        [SERIES_TOOLS.training]: tool(SERIES_TOOLS.training, async input => { requireOpen(); return series.setTraining(input); }),
      }),
      ...(arena && {
        [ARENA_TOOLS.history]: tool(ARENA_TOOLS.history, async input => arena.history(input)),
        [ARENA_TOOLS.guide]: tool(ARENA_TOOLS.guide, () => arena.guide()),
        [ARENA_TOOLS.review]: tool(ARENA_TOOLS.review, input => arena.review(input)),
        [ARENA_TOOLS.opponents]: tool(ARENA_TOOLS.opponents, input => { requireOpen(); return arena.setOpponents(input); }),
        [ARENA_TOOLS.repeat]: tool(ARENA_TOOLS.repeat, async input => { requireOpen(); return arena.repeatBatch(input); }),
      }),
      ...(cup && {
        [CUP_TOOLS.plan]: tool(CUP_TOOLS.plan, async input => { requireOpen(); return cup.setPlan(input); }),
        [CUP_TOOLS.history]: tool(CUP_TOOLS.history, async () => cup.history()),
      }),
      ...('preflight' in runtime && {
        [RA2_TOOLS.knowledge]: tool(RA2_TOOLS.knowledge, async input => {
          const { query } = z.strictObject({ query: z.string().trim().min(1).max(120) }).parse(input);
          return runtime.knowledge(query);
        }),
        [RA2_TOOLS.review]: tool(RA2_TOOLS.review, input => {
          const filters = ra2ReviewFilters(input);
          return series ? series.review(recordings, filters)
            : cup ? cup.review(recordings, filters) : readRa2Review(workspace, recordings, filters);
        }),
      }),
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
        if (previous && !program) return { ...previous, remainingBatches: state().remainingBatches, submittedHash };
        if (state().budgetExhausted) return { passed: false, report: feedback.benchmarkUnavailable, remainingBatches: 0, submittedHash };
        const { botInterface } = await runtime.readSpec();
        const result = await this.withBenchmarkSlot(signal, async () => {
          batches++;
          await recordEvent(AGENT_EVENT.benchmarkStart, { hash, batch: batches, matchesPerTest });
          try {
            if (arena) return await arena.benchmark(source, batches, signal);
            const saved = async (item: object) => {
              if ('replayId' in item && typeof item.replayId === 'string') recordings.add(item.replayId);
              if (!cup) await recordEvent(TRAINING_GAME, { ...item, batch: batches, hash });
            };
            if ('preflight' in runtime) {
              const result = series ? await series.benchmark(source, batches, signal, saved) : cup ? await cup.benchmark(source, batches, signal)
                : await runtime.benchmark(source, botInterface, matchesPerTest, signal, workspace,
                  aiUserId ? this.ra2Identity(aiUserId) : undefined, batches, saved);
              for (const { replayId } of result.matches) recordings.add(replayId);
              return result;
            }
            return await runtime.benchmark(source, botInterface, matchesPerTest, signal, workspace, saved);
          }
          catch (error) { return { passed: false, report: (error as Error).message }; }
        }, 'preflight' in runtime, training);
        if (series && !result.passed) signal.throwIfAborted();
        // 逐局耗时已单独保存。工具回复及按批战报不携带内部采样分布。
        const clean = 'matches' in result && Array.isArray(result.matches)
          ? { ...result, matches: result.matches.map(item => {
            const { decisions: _times, ...report } = item as Record<string, unknown>;
            return report;
          }) } : result;
        tested.set(hash, clean);
        await recordEvent(AGENT_EVENT.benchmark, { hash, ...clean, remainingBatches: state().remainingBatches });
        this.logger.info(LOG_SOURCE, 'Agent 候选对照已结束', { runId: id, hash, passed: result.passed });
        return { ...clean, remainingBatches: state().remainingBatches, submittedHash };
      }),
      [AGENT_TOOL.submitBot]: tool(AGENT_TOOL.submitBot, async (input) => {
        requireOpen();
        const source = await workspace.readDraft();
        const hash = hashSource(source);
        if (testsEnabled && !tested.get(hash)?.passed) throw new Error(feedback.benchmarkRequired);
        if (!testsEnabled && arena) {
          // 禁用训练时仍用独立沙箱检查模块入口，不发起对局或泄露测试信息。
          const check = new ArenaControllers();
          const record = arena.record;
          try { await check.open(record.owner, record.game, record.simulation, source, 0, record.seed); }
          finally { await check.stop(); }
          signal.throwIfAborted();
        }
        if (!testsEnabled && series && 'preflight' in runtime) await verifyRa2Bot(source, runtime.simulation, signal);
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
        if (program) {
          program.run.finalized = true;
          program.clock?.stop();
        }
        return { hash: submittedHash };
      }),
    };
    const inherit = async (source: string) => {
      draftHash = await workspace.writeDraft(source);
      if (program) program.run.inherited = draftHash;
      await activateSubmission(source, { hash: draftHash, summary: '沿用本人上一份正式提交' }, true, true);
    };
    const restoreDraft = async (source: string, passed: boolean) => {
      const summary = passed ? '接续本人本阶段已通过实测的草稿，可直接提交' : '接续本人本阶段未交卷的草稿，仍需通过实测';
      const { hash } = await saveDraft({ source, summary });
      if (passed) tested.set(hash, { passed: true, report: summary });
    };
    return { handlers, state, inherit, restoreDraft, drain: () => queue };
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

  /** 用训练席位绑定的 AI 账号登记，拒绝从工具参数接收身份。 */
  private ra2Identity(aiUserId: number): MatchPlayerIdentity {
    const { username, nickname } = this.requireAiUser(aiUserId);
    return { username, nickname };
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
  private async withBenchmarkSlot<T>(signal: AbortSignal, task: () => Promise<T>, parallel: boolean, training?: TrainingQueue): Promise<T> {
    if (training) return training(signal, () => this.withBenchmarkSlot(signal, task, true));
    // 训练还需服从全站限制。排队时不占用执行器，也不会因暂时满载消耗试训次数。
    if (parallel) {
      while (this.activeTests >= this.catalog.settings.maxConcurrentTests) await delay(500, undefined, { signal });
      signal.throwIfAborted();
      return this.withTestSlot(task);
    }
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
    await this.checkService(runtime, undefined, mode);
    if (this.manualTests.has(run.owner_id)) throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.activeTest);
    const { workspace, source } = await this.readSubmission(run);
    const { botInterface } = await runtime.readSpec();
    if (this.manualTests.has(run.owner_id)) throw new AgentLabError(HTTP_STATUS.conflict, AGENT_LAB_MESSAGE.activeTest);
    if (this.shuttingDown || this.activeTests >= this.catalog.settings.maxConcurrentTests) {
      throw new AgentLabError(HTTP_STATUS.tooManyRequests, toolFeedback.lab.testsFull);
    }
    const id = randomUUID();
    const candidate = this.getReplayIdentity(run);
    this.sqlite.agentRuns.appendAgentEvent(run.id, AGENT_EVENT.simulationStart, { id, mode, seed, matchesPerTest });
    this.logger.info(LOG_SOURCE, '用户发起 Bot 模拟', { runId: run.id, testId: id, mode, seed, matchesPerTest });
    this.manualTests.add(run.owner_id);
    const execution = this.withTestSlot(async () => {
      const signal = 'preflight' in runtime ? this.shutdownSignal.signal
        : AbortSignal.any([this.shutdownSignal.signal, AbortSignal.timeout(this.catalog.settings.runTimeoutMs)]);
      const matches: (MatchResult & { id: string; mode: string; seed: number })[] = [];
      let matchSeed = seed;
      for (let index = 0; index < matchesPerTest; index++) {
        const matchId = index === 0 ? id : randomUUID();
        const result = await runtime.simulate(source, botInterface, mode, matchSeed, signal, candidate);
        await workspace.writeReplay(matchId, result.replay);
        matches.push({ id: matchId, mode, seed: matchSeed, ...result });
        matchSeed = (matchSeed + 1) % MATCH_SEED_RANGE;
      }
      const summaries = matches.map(({ id, mode, seed, summary }) => ({ id, mode, seed, summary }));
      this.sqlite.agentRuns.appendAgentEvent(run.id, AGENT_EVENT.simulation, { ...summaries[0], matches: summaries });
      this.logger.info(LOG_SOURCE, '用户 Bot 模拟已结束', { runId: run.id, testId: id, mode, seed, matchesPerTest });
      return { ...matches[0], matches };
    }).catch(error => {
      this.sqlite.agentRuns.appendAgentEvent(run.id, AGENT_EVENT.simulationError, { id, mode, seed, message: (error as Error).message });
      this.logger.warn(LOG_SOURCE, '用户 Bot 模拟失败', { runId: run.id, mode, seed, reason: (error as Error).message });
      if (error instanceof AgentLabError) throw error;
      throw new AgentLabError(HTTP_STATUS.unprocessableContent, (error as Error).message);
    }).finally(() => this.manualTests.delete(run.owner_id));
    if (run.game !== RA2_GAME) return execution;
    // 原始录像已按局归档，通过事件和下载地址领取，避免在一个长 HTTP 响应中重复传输。
    const release = () => { this.onlineTests.delete(run.id); };
    this.onlineTests.set(run.id, execution.then(release, release));
    return { id, mode, seed, running: true };
  }
}

export { AgentLab, API_ROOT };
