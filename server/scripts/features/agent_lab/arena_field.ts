import { z } from 'zod';
import { AGENT_RUNTIME, MAX_MATCH_SEED, MAX_REPLAY_PLAYERS, SNAKE01_MATCH } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { ARENA_LIMITS, arenaError } from '../../../resources/scripts/common/games/shared/arena.js';
import { stageCapacity, STAGE_SYSTEMS } from '../../../resources/scripts/common/games/shared/tournament_stages.js';
import { TANK_ARENAS, TANK_GAME, TANK_MAX_SEATS } from '../../../resources/scripts/common/games/tank/tank_protocol.js';
import { findSnakeRuleError, SNAKE_RULE_FIELDS, type SnakeRules } from '../../../resources/scripts/common/games/snake01/snake_rules.js';
import type { AgentWorkspace } from './agent_workspace.js';
import type { ArenaFixture, ArenaResult } from './arena_types.js';

export const ARENA_GAME = z.enum([SNAKE01_MATCH.gameId, TANK_GAME] as const);
export type ArenaGame = 'snake01' | 'tank';
export const ARENA_SEED = z.int().nonnegative().max(MAX_MATCH_SEED);
const SEAT = z.strictObject({ aiUserId: z.int().positive(), runtime: z.enum(AGENT_RUNTIME) });
const STAGE = z.strictObject({
  name: z.string().trim().min(1).max(36).optional(), system: z.enum(Object.keys(STAGE_SYSTEMS) as [string, ...string[]]),
  teamSize: z.int().min(1).max(3), melee: z.boolean(), groups: z.int().min(1).max(MAX_REPLAY_PLAYERS),
  rounds: z.int().min(1).max(12), advance: z.int().nonnegative(), teamsPerGame: z.int().positive().optional(),
  maps: z.array(z.string().max(30)).min(1).max(4), mods: z.array(z.never()).max(0).default([]),
  rules: z.record(z.string(), z.int()).default({}), rotateSeats: z.boolean().default(true), rotateMaps: z.boolean().default(true),
  placementPoints: z.array(z.int()).max(MAX_REPLAY_PLAYERS).optional(),
  minutes: z.int().min(ARENA_LIMITS.minMinutes).max(ARENA_LIMITS.maxMinutes).default(ARENA_LIMITS.minutes),
});
export const ARENA_ENTRY = z.strictObject({
  name: z.string().trim().min(1).max(60), scoring: z.enum(['last', 'sum']),
  seats: z.array(SEAT).min(2).max(MAX_REPLAY_PLAYERS), stages: z.array(STAGE).min(1).max(ARENA_LIMITS.maxStages),
  configId: z.string().max(64).optional(), seed: ARENA_SEED.optional(),
});
export type ArenaEntry = z.infer<typeof ARENA_ENTRY>;
export type ArenaStage = z.infer<typeof STAGE>;
export type ArenaEntrant = z.infer<typeof SEAT> & { name: string; username: string };

export function arenaCapacity(game: ArenaGame) {
  return game === TANK_GAME ? TANK_MAX_SEATS : MAX_REPLAY_PLAYERS;
}

/** 先验算全部签表与每轮容量，再启动付费会话。客户端不能改变模拟预算或指定 Bot 源码。 */
export function validateArena(game: ArenaGame, entry: ArenaEntry) {
  const { seats, stages, scoring } = entry;
  if (new Set(seats.map(s => s.aiUserId)).size !== seats.length) return '同一位选手不可重复参赛';
  const error = arenaError(stages, seats.length, arenaCapacity(game), scoring);
  if (error) return error;
  let count = seats.length;
  for (const [index, stage] of stages.entries()) {
    const prefix = '第' + (index + 1) + '阶段';
    if (new Set(stage.maps).size !== stage.maps.length) return prefix + '地图重复';
    if (game === TANK_GAME) {
      if (stage.maps.some(map => !Object.hasOwn(TANK_ARENAS, map)) || Object.keys(stage.rules).length) {
        return prefix + '坦克地图或规则无效';
      }
    } else {
      if (stage.teamSize !== 1 || stage.maps.length !== 1 || stage.maps[0] !== 'board') return prefix + '贪吃蛇采用个人席位和棋盘地图';
      if (Object.keys(stage.rules).length !== SNAKE_RULE_FIELDS.length) return prefix + '棋盘规则不完整';
      const issue = findSnakeRuleError(stage.rules as unknown as SnakeRules, stageCapacity(stage, count));
      if (issue) return prefix + issue.message;
    }
    count = stage.advance || count;
  }
}

/** 可公开复核的单局数据，训练赛中的 -1 表示系统席位。 */
export interface ArenaGameResult extends ArenaFixture, ArenaResultSummary {
  index: number;
  stageIndex: number;
  stage: string;
  round: number;
  table?: number;
  group?: number;
  bracket?: string;
  players: number[];
  versions: string[];
  replayId: string;
  createdAt: string;
}
type ArenaResultSummary = ArenaResult['summary'];
export type ArenaTest = ArenaGameResult & {
  batch: number;
  hash: string;
  seat: number;
  /** 同场景复测所对照的本人训练局序号。 */
  repeatOf?: number;
};

/** 只记录便于复盘的操作摘要，模型原始输入、私密推理和草稿不随看板分发。 */
export interface ArenaRun {
  id: string;
  stage: number;
  player: number;
  status: 'queued' | 'coding' | 'finished' | 'failed';
  model?: string;
  limitSeconds: number;
  remainingMs?: number;
  pausedMs?: number;
  previousAttempt?: { remainingMs: number };
  /** 本次会话实际发出的训练批次，断线重试不重复发放额度。 */
  batches?: number;
  /** 最后一批完整通过的草稿哈希，允许断线后在同一阶段完成提交。 */
  verifiedHash?: string;
  startedAt?: string;
  finishedAt?: string;
  hash?: string;
  inherited?: string;
  timedOut?: boolean;
  finalized?: boolean;
  error?: string;
  opponents: string[];
  tests: ArenaTest[];
  actions: { time: string; type: string; text: string; hash?: string; replayId?: string; seat?: number; from?: number }[];
}

/** 每次完成一局或有效交卷就保存检查点，录像和代码按 ID 分开写入。 */
export interface ArenaRecord {
  id: string;
  owner: number;
  ownerKey: string;
  createdAt: string;
  finishedAt?: string;
  name: string;
  game: ArenaGame;
  scoring: ArenaEntry['scoring'];
  configId: string;
  simulation: object;
  maxTurns: number;
  seed: number;
  stages: ArenaStage[];
  entrants: ArenaEntrant[];
  stage: number;
  status: 'coding' | 'playing' | 'paused' | 'finished';
  error?: string;
  games: ArenaGameResult[];
  runs: ArenaRun[];
  exhibitions: ArenaGameResult[];
}

/** 对模型只开放已上场的阶段和选手编号。 */
export function arenaVersion(run: Pick<ArenaRun, 'stage' | 'player'>) {
  return 'S' + (run.stage + 1) + '-P' + (run.player + 1);
}

export async function arenaSource(root: AgentWorkspace, run: ArenaRun) {
  if (!run.hash || run.status !== 'finished') throw new Error('参赛版本尚未封存');
  return (await root.openChild(run.id)).readFinal(run.hash);
}
