/** 直播只传公开战场状态，Bot 源码、私有运行时和历史事件不进入帧。 */
export interface LocalFrame {
  /** 当前游戏回合或物理帧。 */
  tick: number;
  /** 多局赛程的零起始局序。 */
  index: number;
  state: LocalSnakeState | LocalTankState;
}

/** 只有正式比赛显式订阅时才启用直播。 */
export interface LocalProgress {
  onView?: (frame: LocalFrame) => void;
}

/** 将正常播放的等待时间加入进程总时限，单次 Bot 限时保持原值。 */
export function localLiveLimits<T extends { workerTimeoutMs: number }>(
  settings: T, progress: LocalProgress | undefined, maxTicks: number, tickRate: number,
) {
  if (!progress?.onView) return settings;
  return {
    ...settings,
    workerTimeoutMs: settings.workerTimeoutMs + Math.ceil(maxTicks * 1000 / tickRate),
    onLive: (frame: unknown) => progress.onView?.(frame as LocalFrame),
  };
}

/** 蛇场公开坐标。 */
interface Point { x: number; y: number }

/** Snake01 原生公开状态。 */
export interface LocalSnakeState {
  width: number;
  height: number;
  beans: Point[];
  players: Array<{
    playerId: string; nickname: string; teamId?: number;
    position: Point; segments: Point[]; direction: number;
    isAlive: boolean; isWinner: boolean; length: number; health: number;
    survivalTurns: number; beansEaten: number; eliminatedPlayers: number;
  }>;
}

/** 坦克原生渲染器使用的公开战场状态。 */
export interface LocalTankState {
  tick: number; maxTicks: number; seed: number; arena: string; nextBulletId: number;
  tanks: Array<{
    id: number; team: number; nickname: string; x: number; y: number; angle: number;
    alive: boolean; ammo: number; ammoTicks: number; cooldown: number; shield: boolean;
    power: string | null; powerTicks: number; kills: number; deaths: number; spawnShieldTicks: number;
  }>;
  walls: Array<{ x: number; y: number; w: number; h: number }>;
  bullets: Array<Record<string, number>>;
  pickups: Array<Record<string, number | string>>;
  rules: Record<string, number>;
}
