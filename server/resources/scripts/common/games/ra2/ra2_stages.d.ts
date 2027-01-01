export interface Ra2Stage {
  name: string;
  system: "league" | "groups" | "swiss" | "single" | "double" | "ranking";
  teamSize: 1 | 2 | 3 | 4;
  melee: boolean;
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
  placements?: Array<{ index: number; round: number; rank: number; points: number }>;
}
export function stageCapacity(stage: Ra2Stage, entrants: number): number;
export function stagedError(stages: Ra2Stage[], count: number): string | null;
export function stagedGameCount(stages: Ra2Stage[], count: number): number;
export function stagedSchedule(stages: Ra2Stage[], count: number, seed: number, results: Array<Ra2StagedFixture & { winnerTeam: number | null; ranks: number[]; scores: number[] }>): Ra2StagedFixture | null;
export function stagedStandings(stages: Ra2Stage[], count: number, seed: number, results: Array<Ra2StagedFixture & { winnerTeam: number | null; ranks: number[]; scores: number[] }>): Array<{ stageIndex: number; complete: boolean; rows: Ra2StageStanding[] }>;
