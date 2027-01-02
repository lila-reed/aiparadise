import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { runSimulationWorker, type MatchResult } from './simulation_worker.js';
import { localLiveLimits, type LocalFrame } from './local_live.js';
import type { ArenaFixture, ArenaHighlight, ArenaResult, ArenaSeat } from './arena_types.js';
import { SnakeEliminationReason } from '../../../resources/scripts/common/games/snake01/dataStructures/snakeEliminationReason.js';
import { readSnakeSimulation } from './snake_configuration.js';
import { findSnakeRuleError, SNAKE_RULE_FIELDS, type SnakeRules } from '../../../resources/scripts/common/games/snake01/snake_rules.js';
import { UTF8_ENCODING } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_constants.js';
import toolFeedback from '../../../lilanode/server/config/agents/tool_feedback.json' with { type: 'json' };
import { MAX_REPLAY_PLAYERS } from '../../../resources/scripts/common/match_protocol.js';

const RULE_SCHEMA = z.strictObject(
  Object.fromEntries(SNAKE_RULE_FIELDS.map(({ key }) => [key, z.int()])) as Record<keyof SnakeRules, z.ZodInt>,
);
const MAX_SEATS = MAX_REPLAY_PLAYERS;
const MAX_SOURCE_BYTES = 48_000;
const MAX_ANALYSIS_PLAYERS = MAX_REPLAY_PLAYERS;
const MAX_ANALYSIS_TURNS = 12;
const MAX_REPLAY_ANALYSIS_BYTES = 512 * 1024;
const WORKER_URL = new URL('./snake_bot_worker.mjs', import.meta.url);
const GAME_URL = new URL('../../../resources/scripts/common/games/snake01/', import.meta.url);
const INTERFACE_URL = new URL('iSnakeGameBot.js', GAME_URL);

/** 限制赛程输入并保持 Snake01 原有规则约束。 */
function readArenaInput(settings: unknown, rules: unknown, seats: ArenaSeat[], fixture: ArenaFixture) {
  const simulation = readSnakeSimulation(settings);
  const parsedRules = RULE_SCHEMA.parse(rules);
  const seatCount = seats.length;
  const issue = findSnakeRuleError(parsedRules, seatCount);
  if (issue) throw new RangeError(issue.message);
  if (seatCount < 2 || seatCount > MAX_SEATS) throw new RangeError('贪吃蛇赛场人数超出范围。');
  if (fixture.map !== 'board') throw new RangeError('Snake01 只支持 board 地图。');
  if (!Number.isSafeInteger(fixture.seed) || fixture.seed < 0 || fixture.seed > 0xffffffff) throw new RangeError('赛场随机种子无效。');
  if (fixture.teams.length !== seatCount || fixture.teams.some(team => !Number.isSafeInteger(team) || team < 1)
    || new Set(fixture.teams).size < 2) throw new RangeError('贪吃蛇赛场至少需要两支有效队伍。');
  const ids = new Set<string>();
  for (const seat of seats) {
    if (!seat || typeof seat.playerId !== 'string' || !seat.playerId || seat.playerId.length > 100
      || ids.has(seat.playerId)) throw new TypeError('参赛者标识无效或重复。');
    ids.add(seat.playerId);
    if (typeof seat.nickname !== 'string' || !seat.nickname.trim() || seat.nickname.length > 100
      || (seat.username !== undefined && (typeof seat.username !== 'string' || seat.username.length > 100))) {
      throw new TypeError('参赛者公开资料无效。');
    }
    if (seat.source !== null && (typeof seat.source !== 'string' || Buffer.byteLength(seat.source, UTF8_ENCODING) > MAX_SOURCE_BYTES)) {
      throw new RangeError('参赛 Bot 源码超出限制。');
    }
  }
  return { simulation, rules: parsedRules };
}

/** 运行一局原生 Snake01 排名赛录像，Bot 均只在各自 QuickJS 沙箱中执行。 */
export async function playSnakeArena(settings: unknown, rules: unknown, seats: ArenaSeat[],
  fixture: ArenaFixture, signal: AbortSignal, onStats?: (stats: unknown) => void,
  onView?: (frame: LocalFrame) => void): Promise<ArenaResult> {
  if (!Array.isArray(seats) || !fixture || !Array.isArray(fixture.teams)) throw new TypeError('贪吃蛇赛场参数无效。');
  const parsed = readArenaInput(settings, rules, seats, fixture);
  const interfaceSource = await readFile(INTERFACE_URL, UTF8_ENCODING);
  const result = await runSimulationWorker<MatchResult>(WORKER_URL, {
    operation: 'arena', settings: parsed.simulation, rules: parsed.rules, seats, fixture, interfaceSource,
    feedback: { ...toolFeedback.snake }, live: Boolean(onView),
  }, { ...localLiveLimits(parsed.simulation, { onView }, parsed.simulation.maxTurns, 10), onStats }, signal);
  return { summary: { ...result.summary as ArenaResult['summary'], highlights: snakeBattleHighlights(result.replay) }, replay: result.replay };
}

/** 从原生回合事件取最后一次进食和真实出局原因，避免用终局体力猜测死因。 */
export function snakeBattleHighlights(replay: Record<string, unknown>) {
  const players = replay.players as { playerId: string }[];
  const turns = replay.turns as { turnNumber: number; playerTurns: {
    playerId: string; ateBean: boolean; wasEliminated: boolean; eliminationReason: string;
  }[] }[];
  const highlights = new Map<string, ArenaHighlight>(players.map(p => [p.playerId, { reason: 'survived', lastBean: null }]));
  for (const turn of turns) for (const move of turn.playerTurns) {
    const highlight = highlights.get(move.playerId);
    if (!highlight) continue;
    if (move.ateBean) highlight.lastBean = turn.turnNumber;
    if (move.wasEliminated) highlight.reason = SnakeEliminationReason.isValid(move.eliminationReason) ? move.eliminationReason : 'unknown';
  }
  return [...highlights.values()];
}

function boundedInteger(value: unknown, fallback = 0, maximum = 1_000_000): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? Math.min(value as number, maximum) : fallback;
}

function boundedText(value: unknown, maximum = 100): string {
  return typeof value === 'string' ? value.slice(0, maximum) : '';
}

function point(value: unknown): { x: number; y: number } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (!Number.isSafeInteger(item.x) || !Number.isSafeInteger(item.y)) return null;
  return { x: boundedInteger(item.x), y: boundedInteger(item.y) };
}

function safePlayer(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  return {
    playerId: boundedText(item.playerId),
    alive: item.isAlive === true,
    winner: item.isWinner === true,
    x: boundedInteger(item.x), y: boundedInteger(item.y),
    position: point(item.position) ?? point(item),
    direction: boundedInteger(item.direction, 0, 3),
    length: boundedInteger(item.length, 0, 100_000),
    health: boundedInteger(item.health, 0, 2_147_483_647),
    survival: boundedInteger(item.survivalTurns, 0, 1_000_000),
    beans: boundedInteger(item.beansEaten, 0, 1_000_000),
    kills: boundedInteger(item.eliminatedPlayers, 0, 1_000_000),
    segments: Array.isArray(item.segments) ? item.segments.slice(0, 10_000).map(point).filter(Boolean) : [],
  };
}

function safeRosterPlayer(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const spawn = point(item.initialPosition) ?? (Number.isSafeInteger(item.initialX) && Number.isSafeInteger(item.initialY)
    ? { x: boundedInteger(item.initialX), y: boundedInteger(item.initialY) } : null);
  return {
    playerId: boundedText(item.playerId), username: boundedText(item.username),
    nickname: boundedText(item.nickname), spawn,
    ...(Number.isSafeInteger(item.teamId) && (item.teamId as number) > 0 ? { teamId: item.teamId } : {}),
    startingDirection: boundedInteger(item.initialDirection, 0, 3),
  };
}

/** 从原生录像中提取有限回合的公开棋面和指定选手动作，丢弃任意文本与多余字段。 */
export function readSnakeArenaReplay(replay: Record<string, unknown>, seat: number, from: number, count: number): unknown {
  if (!replay || typeof replay !== 'object' || Array.isArray(replay)
    || !Number.isSafeInteger(seat) || seat < 0 || seat >= MAX_ANALYSIS_PLAYERS
    || !Number.isSafeInteger(from) || from < 1 || !Number.isSafeInteger(count) || count < 1) {
    throw new TypeError('录像分析范围无效。');
  }
  const players = Array.isArray(replay.players)
    ? replay.players.slice(0, MAX_ANALYSIS_PLAYERS).map(safeRosterPlayer).filter(Boolean) : [];
  if (seat >= players.length) throw new RangeError('录像中没有指定席位。');
  const knownPlayerIds = new Set(players.map(player => player!.playerId).filter(Boolean));
  const teamById = new Map(players.map(player => [player!.playerId, player!.teamId]));
  const turns = Array.isArray(replay.turns) ? replay.turns : [];
  const start = Math.min(from - 1, turns.length);
  const end = Math.min(turns.length, start + Math.min(count, MAX_ANALYSIS_TURNS));
  const frames = turns.slice(start, end).map((raw, offset) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const turn = raw as Record<string, unknown>;
    const states = Array.isArray(turn.players)
      ? turn.players.slice(0, MAX_ANALYSIS_PLAYERS).map(safePlayer)
        .filter((player): player is NonNullable<ReturnType<typeof safePlayer>> => player !== null)
        .map(player => ({ ...player, teamId: teamById.get(player.playerId) }))
      : [];
    const turnsById = new Map<string, Record<string, unknown>>();
    for (const action of Array.isArray(turn.playerTurns) ? turn.playerTurns.slice(0, MAX_ANALYSIS_PLAYERS) : []) {
      if (!action || typeof action !== 'object' || Array.isArray(action)) continue;
      const item = action as Record<string, unknown>;
      const id = boundedText(item.playerId);
      if (!id) continue;
      turnsById.set(id, {
        from: point({ x: item.fromX, y: item.fromY }), to: point({ x: item.toX, y: item.toY }),
        direction: boundedInteger(item.direction, 0, 3),
        ateBean: item.ateBean === true, eliminated: item.wasEliminated === true,
        healthRestored: boundedInteger(item.healthRestored, 0, 2_147_483_647),
        reason: SnakeEliminationReason.isValid(item.eliminationReason) ? item.eliminationReason : 'unknown',
        eliminatedPlayerIds: Array.isArray(item.eliminatedPlayerIds)
          ? item.eliminatedPlayerIds.map(id => boundedText(id)).filter(id => knownPlayerIds.has(id)).slice(0, MAX_ANALYSIS_PLAYERS) : [],
      });
    }
    const beans = Array.isArray(turn.beans) ? turn.beans.slice(0, 2500).map(point).filter(Boolean) : [];
    const previousRaw = turns[start + offset - 1];
    const previousStates = previousRaw && typeof previousRaw === 'object' && !Array.isArray(previousRaw)
      && Array.isArray((previousRaw as Record<string, unknown>).players)
      ? ((previousRaw as Record<string, unknown>).players as unknown[]).slice(0, MAX_ANALYSIS_PLAYERS)
        .map(safePlayer).filter((player): player is NonNullable<ReturnType<typeof safePlayer>> => player !== null)
      : [];
    const healthBeforeById = new Map(previousStates.map(player => [player.playerId, player.health]));
    const initialHealth = boundedInteger(replay.maximumHealth, 100, 2_147_483_647);
    const actions = new Map([...turnsById].map(([id, action]) => {
      const state = states.find(player => player!.playerId === id);
      const healthAfter = state?.health ?? null;
      const healthBefore = healthBeforeById.get(id) ?? initialHealth;
      return [id, { ...action, healthBefore, healthAfter,
        healthChange: healthAfter === null ? null : healthAfter - healthBefore }];
    }));
    const target = states.find(player => player!.playerId === players[seat]!.playerId);
    const dangerRadius = 6;
    const nearby = target ? states.filter(player => player!.playerId !== target.playerId)
      .map(player => {
        const distance = Math.abs(player!.x - target.x) + Math.abs(player!.y - target.y);
        const nearbySegments = player!.segments.filter(segment => segment
          && Math.abs(segment.x - target.x) + Math.abs(segment.y - target.y) <= dangerRadius);
        return { playerId: player!.playerId, teamId: teamById.get(player!.playerId), distance, alive: player!.alive, direction: player!.direction,
          length: player!.length, segments: nearbySegments,
          action: actions.get(player!.playerId) ?? null };
      }).sort((a, b) => a.distance - b.distance).slice(0, 4) : [];
    return {
      turn: boundedInteger(turn.turnNumber, start + offset + 1, 1_000_000),
      gameOver: turn.isGameOver === true,
      beans,
      players: states.map(({ segments: _segments, ...player }) => player),
      targetPlayer: target ?? null,
      targetAction: target ? actions.get(target.playerId) ?? null : null,
      nearby,
    };
  }).filter(Boolean);
  const result = {
    game: 'snake01', formatVersion: boundedInteger(replay.formatVersion, 0, 100),
    width: boundedInteger(replay.width, 0, 100), height: boundedInteger(replay.height, 0, 100),
    seat, targetPlayer: players[seat],
    totalTurns: boundedInteger(replay.turnCount, turns.length, 1_000_000),
    players, frames,
  };
  if (Buffer.byteLength(JSON.stringify(result), UTF8_ENCODING) > MAX_REPLAY_ANALYSIS_BYTES) {
    throw new RangeError('录像片段过大，请缩小回合范围。');
  }
  return result;
}
