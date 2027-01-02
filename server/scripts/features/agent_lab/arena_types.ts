import type { DecisionTime } from './decision_time.mjs';

/** 仅在服务端传递的参赛席位。系统陪练不需要源码。 */
export interface ArenaSeat {
  playerId: string;
  username?: string;
  nickname: string;
  source: string | null;
}

/** 局内队号从 1 起算，数组顺序就是引擎出生位。 */
export interface ArenaFixture {
  teams: number[];
  seed: number;
  map: string;
}

/** 局内仅转发计数与公共战绩，未结束的比赛不计入积分。 */
export interface ArenaLive {
  tick: number;
  stats: Record<string, number>[];
}

/** 每席的战术复盘线索，事件按可播放的 1 起始帧号定位。 */
export interface ArenaHighlight {
  reason: string;
  lastBean?: number | null;
  firstShot?: number | null;
  shooterSeat?: number;
  ricochets?: number;
}

/** 每项数组按出生位排列。score 使用个人击杀数，stats 记录各游戏的细分指标。 */
export interface ArenaResult {
  summary: {
    winnerTeam: number | null;
    ranks: number[];
    scores: number[];
    tick: number;
    stopReason?: 'timeout' | 'elimination';
    /** 超时判定时按队号排列的比较值。 */
    timeoutScores?: number[];
    stats: Record<string, number>[];
    highlights?: ArenaHighlight[];
    botFailures: Record<string, string>;
    /** 各席实际决策调用的耗时，空值表示没有调用或旧档未记录。 */
    decisions?: (DecisionTime | null)[];
  };
  replay: Record<string, unknown>;
}
