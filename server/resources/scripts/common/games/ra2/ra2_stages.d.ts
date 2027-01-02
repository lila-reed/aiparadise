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
  /** 新赛程按轮抽图和改稿。旧档保留原有的逐局语义。 */
  roundRules?: boolean;
  /** 启用按轮抽签并记录抽签结果。 */
  drawRules?: boolean;
  /** 双队淘汰赛首次抽签后固定晋级路线。 */
  fixedBracket?: boolean;
  /** 后续双败胜者组占上阶段晋级名单的 1/n。 */
  upperDivisor?: 2 | 3;
  /** 后续单败首轮前 1/n 对后 1/n。 */
  opponentDivisor?: 2 | 4 | 8;
  /** 排名赛每轮实际对局数，未指定时默认每队出场一次或随机抽一场。 */
  gamesPerRound?: number;
  /** 淘汰赛每场最多小局数。 */
  bestOf?: number;
  /** 瑞士轮继承上阶段的上半区胜场与下半区负场。 */
  swissSeed?: boolean;
  /** 达到相同数量的大场胜或负即离开配对池。 */
  swissWinsRequired?: number;
  /** 以开赛前胜负记录（如 2-1）索引的赛制。 */
  swissBestOf?: Record<string, number>;
  /** 按轮或淘汰赛场次排列，空字符串表示随机。 */
  mapPlan?: string[];
  /** 随机时优先本阶段累计小局较少的地图。 */
  balancedMaps?: boolean;
  rounds: number;
  groups: number;
  /** 晋级选手总人数，瑞士轮固定晋级半数。其他赛制中间阶段 0 表示全部晋级，末阶段只取冠军。 */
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
  /** 系列赛编号、当前小局和局数上限。 */
  seriesIndex?: number;
  /** 籍由赛程种子重建对阵，队员为全局报名下标。 */
  draw?: {
    seed: number;
    system?: Ra2Stage['system'];
    fixedBracket?: boolean;
    tables?: Array<{ bracket?: string; record?: string; teams: number[][] }>;
    byes?: number[][];
    ranking?: number[];
    divisor?: number;
    partners?: 'game' | 'round';
    routes?: Array<{ series: number; round: number; bracket: string; conditional?: boolean;
      slots: Array<{ players: number[] } | { winner: number } | { loser: number }> }>;
  };
  gameInSeries?: number;
  bestOf?: number;
  swissRecord?: string;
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
  /** 瑞士轮按系列计胜负，含初始战绩和轮空。 */
  swissWins?: number;
  swissLosses?: number;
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
