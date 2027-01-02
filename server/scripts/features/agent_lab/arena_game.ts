import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { snakeBoardRules } from '../../../resources/scripts/common/games/snake01/snake_boards.js';
import { TANK_GAME } from '../../../resources/scripts/common/games/tank/tank_protocol.js';
import { teamPlacements } from '../../../resources/scripts/common/games/shared/tournament_melee.js';
import { arenaSource, arenaVersion, type ArenaStage, type ArenaGameResult, type ArenaRecord, type ArenaRun } from './arena_field.js';
import type { AgentWorkspace } from './agent_workspace.js';
import type { ArenaFixture, ArenaLive, ArenaResult, ArenaSeat } from './arena_types.js';
import type { LocalFrame } from './local_live.js';
import { playSnakeArena, readSnakeArenaReplay } from './snake_arena.js';
import { playTankArena, readTankArenaReplay } from './tank_arena.js';

/** 系统陪练、当前席草稿和已封存的版本在进入引擎前才解析。 */
export type ArenaChoice = ArenaRun | { draft: string; player: number } | null;
export interface ArenaDraw extends ArenaFixture, Pick<ArenaGameResult, 'draw' | 'bestOf' | 'gameInSeries' | 'seriesIndex' | 'swissRecord'> {
  index: number;
  stageIndex: number;
  stage: string;
  round: number;
  players: number[];
  group?: number;
  table?: number;
  bracket?: string;
}

/** 仅在服务端使用选手名册。跨阶段再战时允许同一人不同版本同台，每个席位都有唯一标识。 */
export async function arenaSeat(record: ArenaRecord, root: AgentWorkspace, choice: ArenaChoice, index: number): Promise<ArenaSeat> {
  const playerId = 'seat-' + (index + 1);
  if (!choice) return { playerId, nickname: '系统 Bot ' + (index + 1), source: null };
  const { name, username } = record.entrants[choice.player];
  const source = 'draft' in choice ? choice.draft : await arenaSource(root, choice);
  return { playerId, nickname: name, username, source };
}

const PUBLIC_COUNTERS = z.object({
  tick: z.int().nonnegative(),
  stats: z.array(z.object({
    kills: z.int(), survival: z.int(), alive: z.int(), beans: z.int().optional(), length: z.int().optional(),
    health: z.int().optional(), shots: z.int().optional(),
  })),
});

/** 只重判超时的比赛。已淘汰队保留出局顺序，仍存活队按队伍总值比较，同值并列。 */
export function settleArenaTimeout(summary: ArenaResult['summary'], teams: number[], rule: ArenaStage['timeoutRule'], tank: boolean) {
  const survivors = [...new Set(teams.filter((_, i) => summary.stats[i].alive))];
  if (survivors.length < 2) return;
  summary.stopReason = 'timeout';
  if (!rule || rule === 'native') return;
  const values = Array(Math.max(...teams)).fill(0) as number[];
  for (const [seat, team] of teams.entries()) {
    const stat = summary.stats[seat];
    if (rule === 'remaining' && stat.alive) values[team - 1] += tank ? 1 : stat.length;
    if (rule === 'destroyed') values[team - 1] += summary.scores[seat];
  }
  if (rule !== 'draw') summary.timeoutScores = values;
  summary.ranks = teams.map((team, i) => survivors.includes(team)
    ? 1 + survivors.filter(id => values[id - 1] > values[team - 1]).length : summary.ranks[i]);
  const first = survivors.filter(team => summary.ranks[teams.indexOf(team)] === 1);
  summary.winnerTeam = first.length === 1 ? first[0] : null;
}

/** 所有比赛使用相同的真实规则和单席沙箱，录像只存引擎数据。 */
export async function playArena(record: ArenaRecord, root: AgentWorkspace, draw: ArenaDraw, choices: ArenaChoice[],
  signal: AbortSignal, update?: (live: ArenaLive) => void, onView?: (frame: LocalFrame) => void) {
  const seats = await Promise.all(choices.map((choice, i) => arenaSeat(record, root, choice, i)));
  const stage = record.stages[draw.stageIndex];
  const tank = record.game === TANK_GAME;
  const play = tank ? playTankArena : playSnakeArena;
  const settings = stage.turnLimit ? { ...record.simulation, [tank ? 'maxTicks' : 'maxTurns']: stage.turnLimit } : record.simulation;
  const rules = tank ? stage.rules : snakeBoardRules(stage.rules, draw.map);
  const fixture = tank ? draw : { ...draw, map: 'board' };
  const { summary, replay } = await play(settings, rules, seats, fixture, signal, data => {
    if (!update) return;
    const publicData = PUBLIC_COUNTERS.safeParse(data);
    if (publicData.success && publicData.data.stats.length === seats.length) update(publicData.data);
  }, record.playback === 'live' ? onView : undefined);
  settleArenaTimeout(summary, draw.teams, stage.timeoutRule, tank);
  const versions = choices.map(choice => !choice ? 'system' : 'draft' in choice ? 'draft' : arenaVersion(choice));
  const result: ArenaGameResult = { ...draw, ...summary, versions, replayId: randomUUID(), createdAt: new Date().toISOString() };
  return { result, replay };
}

/** 参赛者只能看到赛场行为。其他选手的异常消息可能含代码或诱导文本，仅提供故障席号。 */
export function arenaBrief(g: ArenaGameResult, record: ArenaRecord, player: number) {
  const seat = g.players.indexOf(player);
  const placements = teamPlacements(g, record.stages[g.stageIndex].placementPoints);
  const row = seat >= 0 ? placements.get(g.teams[seat]) : null;
  return {
    replayId: g.replayId, ref: ('batch' in g ? 'T' : 'G') + (g.index + 1),
    stage: g.stageIndex + 1, round: g.round, map: g.map, tick: g.tick, seat: seat + 1,
    table: g.table, series: g.seriesIndex, bestOf: g.bestOf, gameInSeries: g.gameInSeries, swissRecord: g.swissRecord,
    stopReason: g.stopReason, timeoutScores: g.timeoutScores,
    versions: g.versions, teams: g.teams, winnerTeam: g.winnerTeam, ranks: g.ranks, kills: g.scores,
    mine: row && { ...row, stats: g.stats[seat], highlight: g.highlights?.[seat] }, failures: Object.keys(g.botFailures),
  };
}

export const ARENA_REPLAY_BYTES = 64 * 1024 * 1024;

/** 回放工具只接收已通过本场权限检查的原生数据，不读取任何工作日志或提交。 */
export async function arenaReview(record: ArenaRecord, workspace: AgentWorkspace, g: ArenaGameResult, player: number,
  seat: number, from: number, count: number) {
  const replay = JSON.parse(await workspace.readReplay(g.replayId, ARENA_REPLAY_BYTES));
  const read = record.game === TANK_GAME ? readTankArenaReplay : readSnakeArenaReplay;
  const index = seat ? seat - 1 : Math.max(0, g.players.indexOf(player));
  if (index >= g.players.length) throw new Error('该局没有这个座位，按 versions 顺序从 1 起计算');
  // 蛇的存活回合仅在本轮未淘汰时累加，而坦克已记录实际淘汰帧。
  const survival = g.stats[index].survival ?? g.tick;
  const last = record.game === TANK_GAME ? survival || g.tick : Math.min(g.tick, survival + 1);
  const start = from || Math.max(1, last - count + 1);
  const detail = read(replay, index, start, from ? count : Math.min(count, last));
  return { report: JSON.stringify({ game: arenaBrief(g, record, player), focusSeat: index + 1, highlight: g.highlights?.[index], detail }) };
}
