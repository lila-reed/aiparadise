export interface Ra2Stage {
  name: string;
  system: "league" | "groups" | "swiss" | "single" | "double";
  teamSize: 1 | 2 | 3 | 4;
  melee: boolean;
  rounds: number;
  groups: number;
  /** 晋级选手总人数，0表示全部晋级。 */
  advance: number;
  maps: string[];
  mods: string[];
}
export interface Ra2StagedFixture {
  index: number;
  round: number;
  stage: string;
  bracket?: 'upper' | 'lower' | 'final' | 'reset';
  group?: number;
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
}
export function stagedError(stages: Ra2Stage[], count: number): string | null;
export function stagedGameCount(stages: Ra2Stage[], count: number): number;
export function stagedSchedule(stages: Ra2Stage[], count: number, seed: number, results: Array<Ra2StagedFixture & { winnerTeam: number | null; ranks: number[]; scores: number[] }>): Ra2StagedFixture | null;
export function stagedStandings(stages: Ra2Stage[], count: number, seed: number, results: Array<Ra2StagedFixture & { winnerTeam: number | null; ranks: number[]; scores: number[] }>): Array<{ stageIndex: number; complete: boolean; rows: Ra2StageStanding[] }>;
