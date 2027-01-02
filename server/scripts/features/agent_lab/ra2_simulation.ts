import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { RA2_GAME, RA2_MAX_SEATS, RA2_OPPONENTS, RA2_REPLAY_VERSION, RA2_RESULT } from '../../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { stageCapacity, stagedStandings, type Ra2StagedFixture } from '../../../resources/scripts/common/games/ra2/ra2_stages.js';
import { RA2_FORMATS, ra2Schedule, ra2Standings } from '../../../resources/scripts/common/games/ra2/ra2_tournament.js';
import { teamPlacements } from '../../../resources/scripts/common/games/ra2/ra2_melee.js';
import { isArtifactId, type AgentWorkspace } from './agent_workspace.js';
import { runSimulationWorker, type CompetitionBot, type MatchPlayerIdentity } from './simulation_worker.js';
import {
  ra2CompetitionPrompt, ra2EntryError, ra2MapError, ra2RulesFor, resolveRa2Modes, RA2_MODE_SCHEMA, RA2_REMATCH_SCHEMA, RA2_RULE_SCHEMA,
  RA2_REVIEW_KIND_LIMIT, RA2_REVIEW_SECTIONS, RA2_SIMULATION_SCHEMA, RA2_SLOT, type Ra2Map, type Ra2Mod, type Ra2Rules, type Ra2Simulation,
} from './ra2_configuration.js';
import { RA2_TICKS_PER_MINUTE } from '../../../resources/scripts/common/games/ra2/ra2_rules.js';
import { canSpectate } from './ra2_admin.mjs';
import { reviewCommands } from './ra2_replay.mjs';
import { searchRa2Knowledge } from './ra2_knowledge.js';
import { lookupRa2Units } from './ra2_unit_facts.js';
import type { DecisionTime } from './decision_time.mjs';

const WORKER = new URL('./ra2_bot_worker.mjs', import.meta.url);
const BOT_API = new URL('../../../../doc/games/ra2/bot_api.md', import.meta.url);
const DEFAULT_ROOT = fileURLToPath(new URL('../../../../.bin/ra2remake', import.meta.url));
const DEFAULT_PORT = 3021;
const CHECK_TIMEOUT_MS = 12_000;
const MAX_STORED_REPLAY = 128 * 1024 * 1024;
const REJECTED_GROUPS_PER_PLAYER = 3;
const REVIEW_SCHEMA = z.strictObject({
  replayId: z.string().refine(isArtifactId), section: z.enum(RA2_REVIEW_SECTIONS),
  player: z.int().min(1).max(RA2_MAX_SEATS).optional(), kind: z.string().trim().min(1).max(RA2_REVIEW_KIND_LIMIT).optional(),
  fromTick: z.int().nonnegative().default(0), offset: z.int().nonnegative().default(0),
});

export type Fixture = Omit<Ra2StagedFixture, 'stageIndex'> & { stageIndex?: number };
export type Ra2RoomRules = Pick<Ra2Rules, 'timeoutRule' | 'gameMode' | 'playback'>;
const LIVE_STATS = z.strictObject({
  player: z.int().positive().max(RA2_MAX_SEATS), tick: z.int().nonnegative(),
  credits: z.number(), income: z.number(), total: z.int().nonnegative(), kills: z.int().nonnegative(),
  structures: z.int().nonnegative().optional(), units: z.int().nonnegative().optional(),
});
export type Ra2LiveStats = z.infer<typeof LIVE_STATS>;
type Assignment = Ra2Rules['slots'][number];
export type Ra2Seat = Assignment & { team: number; identity?: MatchPlayerIdentity } & ({ source: string } | { bot: keyof typeof RA2_OPPONENTS });

/** 仅宿主进程保存原房号和授权来源。每次开房的 gameId 都不同。 */
const LIVE_ROOM = z.strictObject({
  gameId: z.string().min(1).max(96), roomId: z.string().min(1).max(96),
  players: z.array(z.int().min(1).max(RA2_MAX_SEATS)).min(1).max(RA2_MAX_SEATS),
  webOrigin: z.url(), parentOrigin: z.url(),
});
export type Ra2LiveRoom = z.infer<typeof LIVE_ROOM>;
export type Ra2Broadcast = (room?: Ra2LiveRoom) => void;
export function publicBroadcast(room?: Ra2LiveRoom) {
  if (room) return { gameId: room.gameId, webOrigin: room.webOrigin, parentOrigin: room.parentOrigin };
}

/** 隔离其他账号、密钥和启动参数，永不把环境变量合并到比赛设置或录像。 */
function workerEnv() {
  const env: Record<string, string> = {};
  for (const name of ['RA2_ADMIN_KEY', 'RA2_ADMIN_PORT', 'RA2_WEB_ORIGIN', 'RA2_PARENT_ORIGIN']) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  return env;
}
/** 所有统计都从通过校验的原生录像得出。 */
export type Ra2Summary = {
  map: string; title: string; tick: number; tickRate: number; seed: number; winnerTeam: number | null;
  roster: (Assignment & { team: number })[]; reason: string; ranks: number[]; scores: number[];
  mods?: string[];
  gameMode?: string;
  timeoutRule?: Ra2Rules['timeoutRule'];
  timeoutScores?: number[];
  stats: { structures?: number; units?: number; accepted: number; rejected: number; produced: number; kills: number; losses: number; income: number; defeatedAt: number | null }[];
  botFailures: Record<string, string>;
  /** 按录像席位排列。内置 Bot 不提供宿主沙箱计时，旧档可能缺省。 */
  decisions?: (DecisionTime | null)[];
  /** 只供发起者核对原生录像。旧服和无管理配置时缺省。 */
  competition?: {
    gameId: string; roomId: string;
    seats: (Assignment & { seat: number; player: number; team: number; entryId?: string; identity?: MatchPlayerIdentity })[];
  };
};
export interface Ra2Recording {
  game: typeof RA2_GAME; formatVersion: number; recording: string; summary: Ra2Summary;
  samples: { tick: number; players: object[]; positions?: { player: number; id?: number; type?: string }[] }[];
  events: { tick: number; kind: string; player: number; reason?: string; sequence?: number }[]; commandCount: number;
}
export type PlayedGame = Fixture & Ra2Summary & { replayId: string; versions?: string[] };
export type Ra2Result = { summary: Ra2Summary; replay: Ra2Recording };
type ReplayWriter = Pick<AgentWorkspace, 'writeReplay'> | Pick<AgentWorkspace, 'writeReplayBatch'>;
/** 单局已写入录像后通知宿主保存训练战报。 */
export type Ra2MatchSaved = (item: { replayId: string; decisions?: (DecisionTime | null)[] }) => Promise<void> | void;
type Inventory = {
  maps: Ra2Map[]; opponents: string[]; mods?: Ra2Mod[];
  extensions?: { version: number; identities?: boolean; spectator?: string; provider?: string };
};
type Availability = Inventory & { available: boolean; port: number | null; message: string };
/** 通用赛程提供报名规则，固定杯赛仅指定地图、MOD 和本席约束。 */
export type Practice = Pick<Ra2Rules, 'maps' | 'mods' | 'stages' | 'placementPoints' | 'maxTicks' | 'gameMode' | 'timeoutRule'> &
  Partial<Pick<Ra2Rules, 'format' | 'slots'>> & { slot: Assignment;
    /** 改稿时只使用当前阶段，陪练由宿主按已参赛的版本白名单解析。 */
    stageIndex?: number; rivals?: (CompetitionBot | null)[]; trainingMap?: string; allowReview?: boolean;
  };

/** 联赛逐局持久化，内存中只保留战报和当前一局。 */
export class RoundPause extends Error {}
export interface Ra2Progress {
  /** 仅在新一轮开始前应用观战设置，避免改变本轮对局及已经归档的规则。 */
  playback?: () => Ra2Rules['playback'];
  /** 若已在上一轮请求暂停，避免提前消耗下一轮的改稿预算。 */
  beforeWindow?: () => void;
  beforeRound?: () => void;
  /** 首次开赛及其续赛进入改稿。重赛不启动模型。 */
  prepare?: (fixture: Fixture, games: PlayedGame[], bots: CompetitionBot[]) => Promise<string[]>;
  versions?: (fixture: Fixture) => string[];
  withRoom?: (play: () => Promise<Ra2Result>) => Promise<Ra2Result>;
  starting: (fixture: Fixture) => void;
  frame?: (tick: number) => void;
  broadcast?: Ra2Broadcast;
  stats?: (row: Ra2LiveStats) => void;
  /** 只从受信任的比赛工作区恢复，客户端不能提交战果或指定文件。 */
  resumed?: { workspace: Pick<AgentWorkspace, 'readReplay'>; summary: Record<string, unknown> };
  save: (id: string, replay: object) => Promise<void>;
  checkpoint: (seed: number, summary: Record<string, unknown>) => Promise<void>;
}

/** 与比赛归档无关的部署信息只取本机管理员配置，不接受请求参数。 */
export function ra2PackageRoot() {
  return resolve(process.env.RA2_PACKAGE_ROOT || DEFAULT_ROOT);
}

function endpoint() {
  const port = Number(process.env.RA2_SERVER_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('RA2_SERVER_PORT 必须是有效端口');
  return { root: ra2PackageRoot(), port };
}

/** 先探活，避免服务离线时启动 Worker、模型请求或消耗任何参赛者额度。 */
export async function ra2Availability(signal: AbortSignal): Promise<Availability> {
  let target;
  try { target = endpoint(); }
  catch (error) { return { available: false, port: null, maps: [], opponents: [], message: (error as Error).message }; }
  const { port } = target;
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/health', {
      redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
    });
    if (!response.ok) throw new Error();
    const info = await response.json() as { ok: boolean; maps: number; mods: string[] };
    if (!info?.ok || !Number.isInteger(info.maps) || !Array.isArray(info.mods)) throw new Error();
    if (!info.maps || !['ww:mechanics', 'ww:ra2', 'lab:bots'].every(id => info.mods.includes(id))) {
      return { available: false, port, maps: [], opponents: [], message: '需要 mechanics、ra2、bots 及可用地图' };
    }
    try {
      const inventory = await runSimulationWorker<Inventory>(WORKER, target, {
        workerTimeoutMs: CHECK_TIMEOUT_MS, workerHeapLimitMb: 256, workerYoungGenerationLimitMb: 32, workerEnv: workerEnv(),
      }, signal);
      return { available: true, port, ...inventory, message: '对战服务在线' };
    } catch (error) {
      return { available: false, port, maps: [], opponents: [], message: (error as Error).message };
    }
  } catch {
    return { available: false, port, maps: [], opponents: [], message: '未能连接本机 ra2remake 对战服务，端口 ' + port };
  }
}

/** 按 nextTick 仅统计该帧前已经发生的事件。回放拖动时可直接取样，不传递地图或单位明细。 */
export function ra2PlaybackStats(replay: Ra2Recording) {
  const totals = replay.summary.roster.map(() => ({ structures: 0, units: 0, losses: 0 }));
  let cursor = 0;
  return replay.samples.map(({ tick, players }) => {
    while (cursor < replay.events.length && replay.events[cursor].tick < tick) {
      const { player, kind } = replay.events[cursor++];
      const row = totals[player - 1];
      if (!row) continue;
      if (kind === 'production:placed') row.structures++;
      if (kind === 'production:delivered') row.units++;
      if (kind === 'unit:destroyed') row.losses++;
    }
    return {
      tick,
      players: players.map((sample, i) => ({
        ...totals[i], kills: 'kills' in sample ? sample.kills : undefined,
        income: 'income' in sample ? sample.income : undefined, credits: 'credits' in sample ? sample.credits : undefined,
      })),
    };
  });
}

/** 只读固定格式的私有工作区录像，校验类型避免把普通实验台的其他产物当成红警录像。 */
export async function readRa2Recording(workspace: Pick<AgentWorkspace, 'readReplay'>, id: string): Promise<Ra2Recording> {
  const replay = JSON.parse(await workspace.readReplay(id, MAX_STORED_REPLAY)) as Ra2Recording;
  if (replay.game !== RA2_GAME || replay.formatVersion !== RA2_REPLAY_VERSION || typeof replay.recording !== 'string') {
    throw new Error('红警录像格式错误');
  }
  return replay;
}

/** 结构化输出会强制填写所有可选参数。工具层接受明确的“不筛选”值，再交由严格的录像接口校验。 */
export function ra2ReviewFilters(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const filters = { ...input } as Record<string, unknown>;
  if (filters.player === 0) delete filters.player;
  if (filters.section === 'overview' || filters.section === 'positions'
    || filters.kind === '*' || filters.kind === '' || filters.kind === 'all') delete filters.kind;
  return filters;
}

/** 每个席位最常见的几类拒单。单位类型仅取录像中能唯一辨认的采样值。 */
interface RejectedOrder {
  player: number;
  reason: string;
  order: string;
  actor?: string;
  target?: string;
  count: number;
  firstTick: number;
}

/** 以席位、帧号、序号关联录像输入。未采样或发生变形的实体不猜测类型。 */
export function rejectedRa2Orders(replay: Ra2Recording, fromTick = 0, player?: number) {
  const rejected = new Map<string, string>();
  const key = (p: number, tick: number, sequence: number) => p + '/' + tick + '/' + sequence;
  for (const e of replay.events) {
    if (e.kind === 'rejected' && e.reason && e.sequence !== undefined && e.tick >= fromTick && (!player || e.player === player)) {
      rejected.set(key(e.player, e.tick, e.sequence), e.reason);
    }
  }
  if (!rejected.size) return [];
  const types = new Map<number, string | undefined>();
  for (const sample of replay.samples) for (const { id, type } of sample.positions ?? []) {
    if (id === undefined || !type) continue;
    types.set(id, types.has(id) && types.get(id) !== type ? undefined : type);
  }
  const groups = replay.summary.roster.map(() => new Map<string, RejectedOrder>());
  for (const c of reviewCommands(replay.recording)) {
    const reason = rejected.get(key(c.player, c.tick, c.sequence));
    if (!reason) continue;
    const group = groups[c.player - 1];
    const actor = types.get(c.entity), target = types.get(c.target);
    const label = JSON.stringify([reason, c.type, actor, target]);
    const item = group.get(label);
    if (item) item.count++;
    else group.set(label, { player: c.player, reason, order: c.type, actor, target, count: 1, firstTick: c.tick });
  }
  return groups.flatMap(group => [...group.values()].sort((a, b) => b.count - a.count).slice(0, REJECTED_GROUPS_PER_PLAYER));
}

/** 只读明确授权的训练或已结束的正式录像。不能通过报错内容泄露其他席位的实现。 */
export async function readRa2Review(workspace: AgentWorkspace, allowed: Set<string>, input: unknown, ownPlayer = 1) {
  const { replayId, section, offset, fromTick, player, kind } = REVIEW_SCHEMA.parse(input);
  if (!allowed.has(replayId)) throw new Error('请选择本任务 test_bot 返回的 replayId');
  const replay = await readRa2Recording(workspace, replayId);
  if (player && player > replay.summary.roster.length) throw new Error('录像中没有该席位');
  if (kind && section !== 'events' && section !== 'commands') throw new Error('只有 events 和 commands 支持 kind');
  const byPlayer = (item: { player: number }) => !player || item.player === player;
  let readable: object[], sampleTick: number | undefined, availableKinds: string[] | undefined;
  if (section === 'positions') {
    const frame = replay.samples.find(s => s.tick >= fromTick);
    sampleTick = frame?.tick;
    readable = frame?.positions?.filter(byPlayer) ?? [];
  } else if (section === 'overview') {
    readable = replay.samples.filter(s => s.tick >= fromTick).map(({ tick, players }) => ({
      tick, players: player ? players.slice(player - 1, player) : players,
    }));
  } else {
    const items: { tick: number; player: number; kind?: string; type?: string }[] =
      section === 'events' ? replay.events : reviewCommands(replay.recording);
    const kinds = new Set<string>();
    readable = items.filter(item => {
      if (item.tick < fromTick || !byPlayer(item)) return false;
      const name = item.kind ?? item.type;
      if (name) kinds.add(name);
      return !kind || kind === name;
    });
    availableKinds = [...kinds];
  }
  const end = offset + (section === 'overview' ? 10 : 40);
  const botFailures = Object.fromEntries(Object.entries(replay.summary.botFailures).map(([seat, error]) =>
    [seat, Number(seat) + 1 === ownPlayer ? error : '该席位出现运行错误']));
  // 长局可能有数百次相同拒单，先按玩家提供原因概览，避免模型逐页扫描。
  const rejections = replay.summary.roster.map(() => Object.create(null) as Record<string, number>);
  for (const event of replay.events) {
    if (event.kind !== 'rejected' || !event.reason || !byPlayer(event) || event.tick < fromTick) continue;
    const counts = rejections[event.player - 1];
    if (counts) counts[event.reason] = (counts[event.reason] ?? 0) + 1;
  }
  // 账号、房间和局号仅用于后台登记及赛后核验，分析工具不需要这些字段。
  const { competition: _competition, decisions: _decisions, ...summary } = replay.summary;
  return { report: JSON.stringify({
    replayId, section, fromTick, player, kind, ownSeat: ownPlayer, availableKinds, sampleTick, summary: { ...summary, botFailures }, total: readable.length,
    rejections: section === 'overview' ? rejections : undefined,
    rejectedOrders: section === 'overview' ? rejectedRa2Orders(replay, fromTick, player) : undefined,
    items: readable.slice(offset, end), nextOffset: end < readable.length ? end : null,
  }) };
}

/** 单局由全新 Worker 托管联机客户端，候选代码只进入其中单独的 QuickJS 上下文。 */
function play(settings: Ra2Simulation, seats: Ra2Seat[], map: string, seed: number, maxTicks: number, signal: AbortSignal,
  onProgress?: (tick: number) => void, broadcast?: Ra2Broadcast, mods?: string[], onStats?: Ra2Progress['stats'], room?: Ra2RoomRules) {
  // 私训也可能上报进度，只有正式赛调度器才会持有广播回调。
  // 直播以标准游戏时钟推进。为满时长比赛留出开房、重连和录像校验时间。
  const workerTimeoutMs = room?.playback === 'live'
    ? Math.max(settings.workerTimeoutMs, Math.ceil(maxTicks * 60_000 / RA2_TICKS_PER_MINUTE) + 300_000)
    : settings.workerTimeoutMs;
  return runSimulationWorker<Ra2Result>(WORKER, {
    ...endpoint(), options: { seats, map, seed, maxTicks, settings, mods, gameMode: room?.gameMode, timeoutRule: room?.timeoutRule,
      trackProgress: Boolean(onProgress), formal: Boolean(broadcast), playback: room?.playback },
  }, {
    ...settings, workerTimeoutMs, cleanupTimeoutMs: 1500, onProgress, workerEnv: workerEnv(),
    onStats: value => {
      const parsed = LIVE_STATS.safeParse(value);
      if (parsed.success) onStats?.(parsed.data);
    },
    onLive: value => {
      const parsed = LIVE_ROOM.safeParse(value);
      if (parsed.success) broadcast?.(parsed.data);
    },
  }, signal).finally(() => broadcast?.());
}

/** 对战服务的两项能力。离线回归可提供本地测试替身，生产实例始终用受限 Worker。 */
export const RA2_SERVICE = { availability: ra2Availability, play };
export type Ra2Service = typeof RA2_SERVICE;

/** 禁用训练时也要隔离校验模块能否装载，不能执行宿主端的动态导入。 */
export function verifyRa2Bot(source: string, settings: Ra2Simulation, signal: AbortSignal) {
  return runSimulationWorker<boolean>(WORKER, { validate: { source, settings } }, {
    ...settings, workerTimeoutMs: settings.loadTimeoutMs + 5000,
  }, signal);
}

/** 固定对照轮换阵营和起点。已指定国家、阵营或出生位时按该选手的报名约束。 */
function practice(service: Ra2Service, settings: Ra2Simulation, source: string, mode: keyof typeof RA2_OPPONENTS, seed: number,
  index: number, signal: AbortSignal, assignment?: Practice, identity?: MatchPlayerIdentity) {
  const stages = assignment?.stages;
  const stageIndex = assignment?.stageIndex ?? (stages ? index % stages.length : 0);
  const stage = stages?.[stageIndex];
  const maps = stage?.maps ?? assignment?.maps ?? settings.practiceMaps;
  const mods = stage?.mods ?? assignment?.mods;
  const pass = stages && assignment?.stageIndex === undefined ? Math.floor(index / stages.length) : index;
  const room = { gameMode: stage?.gameMode ?? assignment?.gameMode, timeoutRule: stage?.timeoutRule ?? assignment?.timeoutRule };
  const limit = Math.min(stage?.maxTicks ?? assignment?.maxTicks ?? settings.practiceTicks, settings.practiceTicks);
  const map = assignment?.trainingMap ?? maps[pass % maps.length];
  const slot = assignment?.slot ?? RA2_SLOT;
  const melee = stage ? stage.melee : assignment?.format === 'melee' || assignment?.format === 'pairs';
  if ((melee || assignment?.stageIndex !== undefined) && assignment?.slots && assignment.format) {
    let entrants = assignment.slots.length;
    if (stages) for (const prior of stages.slice(0, stageIndex)) entrants = prior.advance || entrants;
    const teamSize = stage?.teamSize ?? RA2_FORMATS[assignment.format].teamSize;
    const seatCount = stage ? stageCapacity(stage, entrants) : melee ? entrants : teamSize * 2;
    // 陪练随机分配出生位，避免占用参赛者的指定位。不向陪练提供正式选手身份。
    const seats: Ra2Seat[] = Array.from({ length: seatCount }, (_, i) => i === 0
      ? { ...slot, team: 1, source, ...(identity?.username && { identity }) }
      : { ...RA2_SLOT, team: Math.floor(i / teamSize) + 1, bot: mode });
    for (const [i, rival] of (assignment.rivals ?? []).entries()) {
      if (!rival || i + teamSize >= seats.length) continue;
      seats[i + teamSize] = { ...RA2_SLOT, team: seats[i + teamSize].team, source: rival.source,
        identity: { username: rival.username, nickname: rival.nickname } };
    }
    return service.play(settings, seats, map, seed, limit, signal, undefined, undefined, mods, undefined, room);
  }
  const countries = mods?.includes('ww:yr') ? ['yuricountry', 'americans', 'russians'] : ['russians', 'americans'];
  const country = slot.country === '?' ? countries[pass % countries.length] as Assignment['country'] : slot.country;
  const position = slot.position < 0 ? index % 2 : slot.position;
  return service.play(settings, [
    { team: 1, country, position, source, ...(identity?.username && { identity }) },
    { team: 2, country: index % 2 ? 'russians' : 'americans', position: position === 0 ? 1 : 0, bot: mode },
  ], map, seed, limit, signal, undefined, undefined, mods, undefined, room);
}

/** 保存整批原生录像，只把可选局的战报和随机 ID 放入模型上下文。 */
export async function ra2Benchmark(service: Ra2Service, settings: Ra2Simulation, source: string, count: number, signal: AbortSignal,
  workspace: ReplayWriter, assignment?: Practice, identity?: MatchPlayerIdentity, batchNumber = 1, onMatchSaved?: Ra2MatchSaved) {
  const batch = new AbortController();
  const shared = AbortSignal.any([signal, batch.signal]);
  const tasks = Array.from({ length: count }, async (_, i) => {
    const seed = settings.benchmarkSeeds[i % settings.benchmarkSeeds.length];
    const stages = assignment?.stages;
    const index = stages || assignment?.stageIndex !== undefined ? (batchNumber - 1) * count + i : i;
    const stageIndex = assignment?.stageIndex ?? (stages ? index % stages.length : 0);
    const stage = stages?.[stageIndex];
    const { summary, replay } = await practice(service, settings, source, 'adaptive', seed, index, shared, assignment, identity);
    const { map, roster, winnerTeam, tick, stats, reason, botFailures } = summary;
    const teams = roster.map(seat => seat.team);
    const placement = teamPlacements({ ...summary, teams }, stage?.placementPoints ?? assignment?.placementPoints).get(teams[0]);
    const result = placement.outcome === 'wins' ? RA2_RESULT.win : placement.outcome === 'draws' ? RA2_RESULT.draw : RA2_RESULT.loss;
    const id = randomUUID();
    if ('writeReplay' in workspace) await workspace.writeReplay(id, replay);
    else await workspace.writeReplayBatch([{ id, replay }]);
    const item = { replayId: id, result, map, seed, roster, tick, reason, stats, decisions: summary.decisions, failure: botFailures[0],
      teams, ranks: summary.ranks, winnerTeam,
      ...(new Set(teams).size > 2 && { teamRank: placement.rank, points: placement.points }),
      ...(assignment?.rivals?.length && { opponents: assignment.rivals.map(rival => rival?.playerId ?? 'adaptive') }),
      ...(summary.timeoutScores && { timeoutScores: summary.timeoutScores }), timeoutRule: summary.timeoutRule,
      ...(stage && { stage: stage.name, stageIndex }), mods: stage?.mods ?? assignment?.mods };
    await onMatchSaved?.(item);
    return { id, replay, item };
  });
  let games;
  try { games = await Promise.all(tasks); }
  catch (error) {
    batch.abort();
    await Promise.allSettled(tasks);
    throw error;
  }
  signal.throwIfAborted();
  const matches = games.map(g => g.item);
  const passed = matches.every(m => !m.failure && m.stats[0].produced > 0);
  const tally = (value: string) => matches.filter(m => m.result === value).length;
  const wins = tally(RA2_RESULT.win), draws = tally(RA2_RESULT.draw), losses = tally(RA2_RESULT.loss);
  const report = JSON.stringify({
    opponent: matches[0]?.opponents ?? 'adaptive', wins, draws, losses,
    matches: matches.map(({ decisions: _decisions, ...item }) => item),
    advice: passed ? '先提交。你是 player 1。' + (assignment?.allowReview === false ? '' : '可用 read_ra2_replay 分析实战。')
      : '必须每局合法运行且实际完成至少一个生产项目，请核对程序错误、阵营、可用项目和队列。',
  });
  return { passed, report, matches };
}

/** 按原始种子重建每局签表，再比对存档战报。一次只加载一局录像。 */
async function resumeGames(progress: Ra2Progress, rules: Ra2Rules, count: number, seed: number, signal: AbortSignal) {
  const games: PlayedGame[] = [];
  if (!progress.resumed) return games;
  const { workspace, summary } = progress.resumed;
  if (!Array.isArray(summary.games) || !summary.games.length || !isDeepStrictEqual(rules, summary.rules)) {
    throw new Error('未找到可继续的赛程');
  }
  for (const saved of summary.games) {
    signal.throwIfAborted();
    const fixture = ra2Schedule(rules, count, seed, games);
    if (!fixture || !isArtifactId(saved?.replayId)) throw new Error('已有赛程与签表不符');
    const replay = await readRa2Recording(workspace, saved.replayId).catch(() => {
      throw new Error('已归档的对局录像不可用，无法继续赛程');
    });
    const versions = progress.versions?.(fixture);
    if (replay.summary.seed !== fixture.seed || replay.summary.map !== fixture.map ||
      !isDeepStrictEqual(saved, { ...fixture, ...replay.summary, replayId: saved.replayId, ...(versions && { versions }) })) {
      throw new Error('已归档录像与赛程不符');
    }
    games.push(saved);
  }
  return games;
}

/** 每次先恢复签表，再按阶段改稿，最后才占用联机槽位，避免训练与正式赛互相等待。 */
async function competition(service: Ra2Service, settings: Ra2Simulation, bots: CompetitionBot[], raw: unknown, ticks: number,
  seed: number, signal: AbortSignal, progress: Ra2Progress) {
  const rules = ra2RulesFor(raw, bots.length);
  const games = await resumeGames(progress, rules, bots.length, seed, signal);
  const report = () => ({
    rules, games: games.slice(), standings: ra2Standings(rules, bots.length, games, seed),
    ...(rules.stages && { stages: stagedStandings(rules.stages, bots.length, seed, games as (PlayedGame & Ra2StagedFixture)[]) }),
  });
  let fixture: Fixture | null;
  while ((fixture = ra2Schedule(rules, bots.length, seed, games))) {
    signal.throwIfAborted();
    const last = games.at(-1);
    const boundary = !last || last.stageIndex !== fixture.stageIndex || last.round !== fixture.round;
    if (boundary && last) progress.beforeWindow?.();
    const versions = await progress.prepare?.(fixture, games, bots);
    if (boundary) progress.beforeRound?.();
    signal.throwIfAborted();
    progress.starting(fixture);
    const teams = fixture.teams;
    const seats = fixture.players.map((index: number, i: number) => ({
      ...rules.slots[index], team: teams[i], source: bots[index].source,
      ...(bots[index].username && { identity: { username: bots[index].username, nickname: bots[index].nickname } }),
    }));
    const stage = rules.stages?.[fixture.stageIndex ?? 0];
    const current = fixture;
    const run = () => service.play(settings, seats, current.map, current.seed, stage?.maxTicks ?? rules.maxTicks ?? ticks, signal,
      progress.frame, progress.broadcast, stage?.mods ?? rules.mods, progress.stats,
      { playback: progress.playback?.() ?? rules.playback, gameMode: stage?.gameMode ?? rules.gameMode, timeoutRule: stage?.timeoutRule ?? rules.timeoutRule });
    const { summary, replay } = await (progress.withRoom ? progress.withRoom(run) : run());
    const replayId = randomUUID();
    await progress.save(replayId, replay);
    games.push({ ...fixture, ...summary, replayId, ...(versions && { versions }) });
    await progress.checkpoint(seed, report());
  }
  return {
    summary: report(),
    replay: { game: RA2_GAME, formatVersion: RA2_REPLAY_VERSION, games },
  };
}

/** 红警只在使用时连接可选的本机服务。未安装时实验台与其他比赛仍然可用。 */
export function createRa2Runtime(input: unknown, service: Ra2Service = RA2_SERVICE, assignment?: Practice) {
  const settings = RA2_SIMULATION_SCHEMA.parse(input);
  return {
    simulation: settings, maxTurns: settings.maxTicks, keepHistory: true, game: RA2_GAME,
    readRematch: (body: unknown) => RA2_REMATCH_SCHEMA.parse(body),
    competitionPrompt: ra2CompetitionPrompt,
    readRules: (raw: unknown) => RA2_RULE_SCHEMA.parse(raw), rosterError: ra2EntryError,
    readMode: (mode: string) => RA2_MODE_SCHEMA.parse(mode),
    async knowledge(query: string) {
      const entries = searchRa2Knowledge(query).entries;
      const yr = assignment?.stages?.some(s => s.mods.includes('ww:yr')) ?? assignment?.mods?.includes('ww:yr');
      const units = await lookupRa2Units(endpoint().root, query, yr);
      return { report: JSON.stringify([...units, ...entries]) };
    },
    async preflight(signal: AbortSignal, rules?: Ra2Rules, opponent = 'adaptive') {
      const info = await service.availability(signal);
      if (!info.available) return { unavailable: true, message: info.message };
      if (rules?.playback === 'live' && !canSpectate(info.extensions)) {
        return { unavailable: true, message: '当前服务未配置受邀观战，请检查游戏 Web 与管理端配置，或选择快速模拟' };
      }
      if (!info.opponents.includes(opponent)) return { unavailable: true, message: '对战服务缺少所选内置 Bot' };
      const issue = ra2MapError(rules ?? { format: 'duel', series: 'single', rounds: 1, maps: settings.practiceMaps, slots: [] }, info.maps, info.mods);
      if (!issue && rules) resolveRa2Modes(rules, info.maps);
      return issue && { unavailable: false, message: issue };
    },
    readSpec: async (training?: boolean) => ({
      rules: '红色警戒 2（以比赛所选 MOD 和实际可用项目为准），资源 ' + settings.credits + '，战争迷雾，快速游戏，开局已展开。消灭敌方基地获胜。' +
        '决策间隔约 ' + settings.decisionTicks + ' 帧，单次最多 ' + settings.turnTimeoutMs + ' 毫秒。' +
        (training === false ? '本轮不开放训练，可直接提交。' : '对照局最多 ' + settings.practiceTicks +
          ' 帧，' + (training ? '按本轮规则和限时训练。' : '未决记平。') + '每局正常运行并完成生产才可提交，不设胜率门槛。'),
      botInterface: await readFile(BOT_API, 'utf8'),
      exampleBot: 'export default class Bot { decide(v) { return {build:[], orders:[]}; } } // 仅接口骨架，须自行实现策略。',
    }),
    benchmark: (source: string, _api: string, count: number, signal: AbortSignal, workspace: ReplayWriter, identity?: MatchPlayerIdentity, batchNumber?: number, onMatchSaved?: Ra2MatchSaved) =>
      ra2Benchmark(service, settings, source, count, signal, workspace, assignment, identity, batchNumber, onMatchSaved),
    simulate: async (source: string, _api: string, mode: string, seed: number, signal: AbortSignal, candidate: MatchPlayerIdentity) => {
      const opponent = RA2_MODE_SCHEMA.parse(mode);
      const result = await practice(service, settings, source, opponent, seed, seed % settings.practiceMaps.length, signal, undefined, candidate);
      return { ...result, replay: { ...result.replay, players: [candidate, { nickname: RA2_OPPONENTS[opponent] }] } };
    },
    simulateMatch: (bots: CompetitionBot[], _api: string, raw: unknown, ticks: number, seed: number, signal: AbortSignal,
      progress: Ra2Progress) => competition(service, settings, bots, raw, ticks, seed, signal, progress),
    addReplayIdentity: (json: string) => json,
  };
}
