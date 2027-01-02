/** 每位选手在一次编程窗口内的独立工具额度。 */
export interface Ra2ProgrammingBudget {
  minutes: number;
  training: number;
  matchesPerTest: number;
  knowledge: number;
  reviews: number;
  opponents: boolean;
}
export interface Ra2Stage {
  name: string;
  system: "league" | "groups" | "swiss" | "single" | "double" | "ranking";
  teamSize: 1 | 2 | 3 | 4;
  melee: boolean;
  /** 缺省沿用旧版组队和队伍计分。 */
  partnerMode?: "preset" | "game" | "round" | "fixed";
  /** 本阶段参赛顺序从零开始的排列，依次按 teamSize 组成队伍。 */
  partners?: number[];
  /** 排名赛每轮从名单抽选的队伍数，与 teamsPerGame 互斥。 */
  sampleTeams?: number;
  /** 混战积分赛和混战瑞士轮每场的完整队伍数。 */
  teamsPerGame?: number;
  /** 按第一名至末名排列，同队成员共用一份积分。 */
  placementPoints?: number[];
  rounds: number;
  groups: number;
  /** 晋级选手总人数，0表示全部晋级。 */
  advance: number;
  maps: string[];
  mods: string[];
  gameMode?: string;
  maxTicks?: number;
  timeoutRule?: 'draw' | 'remaining' | 'destroyed';
  opening?: Ra2ProgrammingBudget;
  intermission?: Ra2ProgrammingBudget & { every: number };
}
export const STAGE_SYSTEMS: Readonly<Record<Ra2Stage['system'], string>>;
export interface Ra2StagedFixture {
  index: number;
  round: number;
  stage: string;
  bracket?: 'upper' | 'lower' | 'final' | 'reset';
  group?: number;
  /** 同一轮多场混战的局号，从 1 开始，每轮重新分配。 */
  table?: number;
  stageIndex: number;
  players: number[];
  teams: number[];
  seed: number;
  map: string;
}
export interface Ra2StageStanding {
  team: number;
  players: number[];
  rank: number;
  played: number;
  wins: number;
  losses: number;
  draws: number;
  points: number;
  qualified: boolean;
  group: number;
  groupRank: number;
  score: number;
  byes: number;
  /** 淘汰轮次，尚未淘汰时为零。 */
  out: number;
  placements?: Array<{ index: number; round: number; rank: number; points: number }>;
}
export function stageCapacity(stage: Ra2Stage, entrants: number): number;
export function stagedError(stages: Ra2Stage[], count: number): string | null;
export function stagedGameCount(stages: Ra2Stage[], count: number): number;
export function stagedSchedule(stages: Ra2Stage[], count: number, seed: number, results: Array<Ra2StagedFixture & { winnerTeam: number | null; ranks: number[]; scores: number[] }>): Ra2StagedFixture | null;
export function stagedStandings(stages: Ra2Stage[], count: number, seed: number, results: Array<Ra2StagedFixture & { winnerTeam: number | null; ranks: number[]; scores: number[] }>): Array<{ stageIndex: number; complete: boolean; rows: Ra2StageStanding[] }>;
