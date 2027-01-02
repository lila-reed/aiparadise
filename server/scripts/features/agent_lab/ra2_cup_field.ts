import { z } from 'zod';
import { AGENT_RUNTIME } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { RA2_CUP_MAP } from '../../../resources/scripts/common/games/ra2/ra2_protocol.js';
import type { AgentWorkspace } from './agent_workspace.js';
import type { Ra2Rules, Ra2Simulation } from './ra2_configuration.js';
import type { Ra2Seat, Ra2Summary } from './ra2_simulation.js';

export const CUP_GAME = 'ra2_cup';
export const CUP_STAGES = ['L1', 'L2', 'G1', 'G2', 'G3', 'F'] as const;
export const ADAPTIVE_TEAM = 3;
export const ADAPTIVE = 'adaptive';
export const CUP_RULES = { format: 'team2', series: 'single', rounds: 1, maps: [RA2_CUP_MAP], slots: [] };
export const CUP_PLAN = z.strictObject({
  topSeat: z.enum(['left', 'right']), bottomSeat: z.enum(['left', 'right']),
  picks: z.string().regex(/^(top|bottom|[TB]{3})$/),
  opponent: z.string().min(1).max(24),
});
export type CupPlan = z.infer<typeof CUP_PLAN>;
export type CupStage = typeof CUP_STAGES[number];

/** 报名时只记录身份；每轮从该账号当前可用的授权连接中选择模型。 */
export interface CupEntrant {
  aiUserId: number;
  runtime: keyof typeof AGENT_RUNTIME;
  name: string;
  username: string;
}

/** 每份练习记录只归属于一个席位，不参与联赛或淘汰赛计分。 */
export interface CupPractice {
  replayId: string;
  batch: number;
  opponent: string;
  side: 'top' | 'bottom';
  result: string;
  hash: string;
  summary: Ra2Summary;
}

/** 新一轮独立工作区只继承自己的正式提交。hash 指向该席的不可变快照。 */
export interface CupRun {
  id: string;
  stage: CupStage;
  team: number;
  plan: CupPlan;
  limitSeconds: number;
  status: 'queued' | 'coding' | 'finished' | 'failed';
  startedAt?: string;
  finishedAt?: string;
  model?: string;
  hash?: string;
  inherited?: string;
  remainingMs?: number;
  pausedMs?: number;
  /** 仅在改进阶段未操作便结束的模型会话后记录一次。续接沿用剩余时间。 */
  previousAttempt?: { id: string; startedAt: string; finishedAt: string; remainingMs: number };
  timedOut?: boolean;
  finalized?: boolean;
  error?: string;
  tests: CupPractice[];
}

/** teams 按签表排序，也是录像中 1/2、3/4 席对应的队伍；top 单独标记物理上边。 */
export interface CupGame extends Ra2Summary {
  stage: CupStage;
  index: number;
  teams: number[];
  top: number;
  picker: number | null;
  winner: number | null;
  replayId: string;
  versions: string[];
}

/** 仅服务端可写的赛程检查点，不包含任何程序原文或模型密钥。 */
export interface CupRecord {
  id: string;
  owner: number;
  seed: number;
  createdAt: string;
  entrants: CupEntrant[];
  mods?: string[];
  simulation: Ra2Simulation;
  timeoutRule?: Ra2Rules['timeoutRule'];
  stage: CupStage;
  trainingConcurrency?: number;
  playback?: Ra2Rules['playback'];
  autoPlay?: boolean;
  status: 'ready' | 'coding' | 'playing' | 'paused' | 'finished';
  error?: string;
  startedAt?: string;
  finishedAt?: string;
  runs: CupRun[];
  games: CupGame[];
}

/** 所有对外的队号均从 1 开始，内部队号从 0 开始。 */
export function cupNames(cup: CupRecord) {
  return [...cup.entrants.map(({ name }) => name), '双强力'];
}

/** 公开的陪练标签没有可遍历的路径、文件摘要或账号标识。 */
export function versionId(run: Pick<CupRun, 'stage' | 'team'>) {
  return run.team === ADAPTIVE_TEAM ? ADAPTIVE : run.stage + '-' + (run.team + 1);
}

/** 未指定时由杯赛种子决定；双强力也按相同方式行使选边权。 */
export function defaultPlan(cup: CupRecord, team: number, stage: CupStage): CupPlan {
  const bits = (cup.seed >>> (CUP_STAGES.indexOf(stage) * 4)) ^ Math.imul(17 + team, 0x9e3779b1);
  return { topSeat: bits & 1 ? 'right' : 'left', bottomSeat: bits & 2 ? 'right' : 'left',
    picks: bits & 4 ? 'bottom' : 'top', opponent: ADAPTIVE };
}

/** 先选方依次决定第 1/3/5 局，后选方第 2/4 局。和局不消耗次序。 */
export function choosesTop(plan: CupPlan, decisiveGames: number) {
  return plan.picks === 'top' || plan.picks[Math.floor(decisiveGames / 2)] === 'T';
}

/** 只从服务端已封存的工作区取代码。禁止读草稿或当前仍在开发的对手程序。 */
export async function cupSource(root: AgentWorkspace, version: CupRun) {
  if (!version.hash || version.status !== 'finished') throw new Error('所选程序尚未交卷');
  return (await root.openChild(version.id)).readFinal(version.hash);
}

/** 上边 3、4，底边 1、2。每队第二席固定为强力 Bot，未传源码即为双强力。 */
export function cupSeats(team: 1 | 2, top: boolean, plan: CupPlan, source?: string, entrant?: CupEntrant): Ra2Seat[] {
  const base = top ? 2 : 0;
  const right = (top ? plan.topSeat : plan.bottomSeat) === 'right';
  const country = '?' as const;
  return [
    { team, country, position: base + Number(right), ...(source === undefined ? { bot: ADAPTIVE } : { source,
      ...(entrant && { identity: { username: entrant.username, nickname: entrant.name } }) }) },
    { team, country, position: base + Number(!right), bot: ADAPTIVE },
  ];
}
