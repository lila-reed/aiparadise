import { runSimulationWorker } from './simulation_worker.js';
import { localLiveLimits, type LocalFrame } from './local_live.js';
import type { ArenaFixture, ArenaHighlight, ArenaResult, ArenaSeat } from './arena_types.js';
import type { DecisionTime } from './decision_time.mjs';
import { TANK_ARENAS, TANK_GAME, TANK_REPLAY_VERSION } from '../../../resources/scripts/common/games/tank/tank_protocol.js';
import { TANK_RULES } from '../../../resources/scripts/common/games/tank/tank_engine.js';
import { tankReplayGames, TankPlayback } from '../../../resources/scripts/common/games/tank/tank_match.js';
import { TANK_SIMULATION_SCHEMA } from './tank_configuration.js';

const WORKER_URL = new URL('./tank_bot_worker.mjs', import.meta.url);

/** 在隔离 QuickJS 中执行一局，产出坦克播放器可直接使用的原生录像。 */
export async function playTankArena(settings: unknown, rules: unknown, seats: ArenaSeat[], fixture: ArenaFixture,
  signal: AbortSignal, onStats?: (stats: unknown) => void, onView?: (frame: LocalFrame) => void): Promise<ArenaResult> {
  const safeSettings = TANK_SIMULATION_SCHEMA.parse(settings);
  if (!Array.isArray(seats) || seats.length < 2 || seats.length > 6 || fixture.teams.length !== seats.length
    || fixture.teams.some(team => !Number.isSafeInteger(team) || team < 1 || team > 6)
    || new Set(fixture.teams).size < 2 || !Number.isSafeInteger(fixture.seed) || fixture.seed < 0 || fixture.seed > 0xffffffff
    || !Object.hasOwn(TANK_ARENAS, fixture.map)) throw new TypeError('坦克对局配置无效');
  const players = seats.map(seat => {
    if (!seat || typeof seat.playerId !== 'string' || !seat.playerId || typeof seat.nickname !== 'string'
      || (seat.source !== null && typeof seat.source !== 'string')) throw new TypeError('坦克席位配置无效');
    return { playerId: seat.playerId, username: seat.username ?? '', nickname: seat.nickname, source: seat.source };
  });
  void rules;
  const result = await runSimulationWorker<{
    summary: { winnerTeam: number | null; reason: string; tick: number; kills: number[]; survivors: boolean[];
      deathTicks: number[]; shots: number[]; highlights: ArenaHighlight[]; botFailures: Record<string, string>;
      decisions?: (DecisionTime | null)[] };
    replay: Record<string, unknown>;
  }>(WORKER_URL, { operation: 'arena', live: Boolean(onView), seats: players, settings: safeSettings, options: {
    seed: fixture.seed, teams: fixture.teams.map(team => team - 1), arena: fixture.map, maxTicks: safeSettings.maxTicks,
  } }, { ...localLiveLimits(safeSettings, { onView }, safeSettings.maxTicks, TANK_RULES.tickRate), onStats }, signal);
  const { summary, replay } = result;
  const rows = fixture.teams.map((team, index) => ({ team, index, alive: summary.survivors[index],
    kills: summary.kills[index], death: summary.deathTicks[index], shots: summary.shots[index] }));
  const teams = [...new Set(fixture.teams)].map(team => {
    const members = rows.filter(row => row.team === team);
    return { team, alive: members.filter(row => row.alive).length,
      kills: members.reduce((total, row) => total + row.kills, 0), death: Math.max(...members.map(row => row.death)) };
  });
  // 存活队按引擎的超时规则比较，已出局队只看最后一辆车的淘汰帧。全灭时同帧并列。
  const compare = (a: typeof teams[number], b: typeof teams[number]) =>
    b.alive - a.alive || (a.alive ? b.kills - a.kills : b.death - a.death);
  teams.sort(compare);
  const ranksByTeam = new Map<number, number>();
  let rank = 1;
  for (let index = 0; index < teams.length; index++) {
    const current = teams[index], previous = teams[index - 1];
    if (previous && compare(previous, current)) rank = index + 1;
    ranksByTeam.set(current.team, rank);
  }
  return { summary: {
    winnerTeam: summary.winnerTeam === null ? null : summary.winnerTeam + 1,
    ranks: fixture.teams.map(team => ranksByTeam.get(team)!),
    scores: summary.kills, tick: summary.tick,
    stats: rows.map(row => ({ kills: row.kills, survival: row.death, shots: row.shots,
      alive: Number(row.alive) })),
    botFailures: summary.botFailures, highlights: summary.highlights, decisions: summary.decisions,
  }, replay };
}

/** 按原生播放器重建有限时间窗，只返回公开状态与所选席位动作。 */
export function readTankArenaReplay(replay: Record<string, unknown>, seat: number, from: number, count: number) {
  if (!Number.isSafeInteger(from) || from < 1 || !Number.isSafeInteger(count) || count < 1 || count > 120) {
    throw new TypeError('坦克录像查询无效');
  }
  const [validated] = tankReplayGames(replay) as [{
    game: string; formatVersion: number; seed: number; arena: string; maxTicks: number; tick: number;
    teams: number[]; players: Array<{ playerId: string; username: string; nickname: string }>;
    commands: number[][];
  }];
  if (replay.game !== TANK_GAME || replay.formatVersion !== TANK_REPLAY_VERSION || !Array.isArray(replay.players)
    || replay.players.length < 2 || replay.players.length > 6
    || !Number.isSafeInteger(seat) || seat < 0 || seat >= replay.players.length || !Number.isSafeInteger(from) || from < 1
    ) throw new TypeError('坦克录像查询无效');
  const total = Number(replay.tick);
  const start = Math.min(from, total);
  const end = Math.min(total, start + count - 1);
  const commands = Array.isArray(replay.commands) ? replay.commands : [];
  const actions = new Map<number, { turn: number; throttle: number; fire: boolean; use: boolean; forfeited?: boolean }>();
  for (const command of commands) {
    if (command[1] !== seat) continue;
    actions.set(command[0], command.length === 2 ? { turn: 0, throttle: 0, fire: false, use: false, forfeited: true } : {
      turn: command[2], throttle: command[3], fire: command[4], use: command[5],
    });
  }
  const playback = new TankPlayback(validated);
  let active = { turn: 0, throttle: 0, fire: false, use: false } as {
    turn: number; throttle: number; fire: boolean; use: boolean; forfeited?: boolean;
  };
  let wasAlive = true;
  let eliminatedAt: number | null = null;
  const frames = [];
  const round = (value: number, digits = 1) => {
    if (!Number.isFinite(value)) return 0;
    const scale = 10 ** digits;
    const rounded = Math.round(value * scale) / scale;
    return Object.is(rounded, -0) ? 0 : rounded;
  };
  for (let tick = 1; tick <= end; tick++) {
    const command = actions.get(tick - 1);
    if (command) active = command;
    playback.step();
    const state = playback.state as unknown as {
      tick: number;
      tanks: Array<{ id: number; team: number; x: number; y: number; angle: number; alive: boolean; ammo: number;
        ammoTicks: number; spawnShieldTicks: number; cooldown: number; shield: boolean; power: string | null;
        powerTicks: number; kills: number; deaths: number }>;
      bullets: Array<{ id: number; owner: number; x: number; y: number; vx: number; vy: number; bounces: number; life: number }>;
      walls: Array<{ x: number; y: number; w: number; h: number }>;
      pickups: Array<{ id: number; x: number; y: number; type: string; life: number }>;
    } | undefined;
    if (!state) throw new Error('坦克录像无法重建');
    const self = state.tanks[seat];
    if (wasAlive && !self.alive) eliminatedAt = state.tick;
    wasAlive = self.alive;
    if (state.tick < start || (state.tick !== start && state.tick !== end && state.tick % TANK_RULES.decisionTicks !== 0)) continue;
    const publicTank = (tank: typeof self) => ({ id: tank.id, team: tank.team, x: round(tank.x), y: round(tank.y),
      angle: round(tank.angle, 3), alive: tank.alive, kills: tank.kills });
    frames.push({ tick: state.tick, self: { ...publicTank(self), ammo: self.ammo, ammoTicks: self.ammoTicks,
      cooldown: self.cooldown, shield: self.shield, spawnShieldTicks: self.spawnShieldTicks,
      power: self.power, powerTicks: self.powerTicks, deaths: self.deaths, eliminated: !self.alive },
      enemies: state.tanks.filter(tank => tank.team !== self.team).map(publicTank),
      allies: state.tanks.filter(tank => tank.id !== seat && tank.team === self.team).map(publicTank),
      bullets: state.bullets.filter(bullet => Math.hypot(bullet.x - self.x, bullet.y - self.y) < 300)
        .sort((a, b) => Math.hypot(a.x - self.x, a.y - self.y) - Math.hypot(b.x - self.x, b.y - self.y)).slice(0, 16)
        .map(bullet => ({ id: bullet.id, owner: bullet.owner, ownerTeam: state.tanks[bullet.owner]?.team ?? null,
          x: round(bullet.x), y: round(bullet.y), vx: round(bullet.vx), vy: round(bullet.vy),
          bounces: bullet.bounces, life: bullet.life })),
      pickups: state.pickups.map(pickup => ({ id: pickup.id, x: round(pickup.x), y: round(pickup.y),
        type: pickup.type, life: pickup.life })),
      action: { ...active, turn: round(active.turn, 3), throttle: round(active.throttle, 3) },
    });
  }
  return { game: TANK_GAME, arena: typeof replay.arena === 'string' ? replay.arena : '', seat, from: start, to: end,
    maxTicks: Number(replay.maxTicks), decisionEveryTicks: TANK_RULES.decisionTicks, eliminatedAt,
    players: replay.players.map((player: any) => ({ playerId: typeof player?.playerId === 'string' ? player.playerId.slice(0, 128) : '',
      nickname: typeof player?.nickname === 'string' ? player.nickname.slice(0, 80) : '' })),
    teams: validated.teams.slice(0, 6),
    static: { width: TANK_RULES.width, height: TANK_RULES.height,
      walls: (playback.state as any).walls.map((wall: { x: number; y: number; w: number; h: number }) =>
        ({ x: round(wall.x), y: round(wall.y), w: round(wall.w), h: round(wall.h) })) },
    frames };
}
