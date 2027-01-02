import { decisionHistogram } from '../features/agent_lab/decision_time.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import configuration from '../../config/agents/tank.json' with { type: 'json' };
import { tankBattleHighlights, tankView } from '../../resources/scripts/common/games/tank/tank_engine.js';
import { tankReplayGames, TankMatch, TankPlayback } from '../../resources/scripts/common/games/tank/tank_match.js';
import { createTankRuntime } from '../features/agent_lab/tank_simulation.js';
import { playTankArena } from '../features/agent_lab/tank_arena.js';
import type { ArenaSeat } from '../features/agent_lab/arena_types.js';

const IDLE = 'export default class Bot { decide() { return {}; } }';
const DRIVER = 'export default class Bot { decide(view) { return { turn: .8, throttle: .8, fire: true, use: Boolean(view.self.power) }; } }';
const seats: ArenaSeat[] = [
  { playerId: 'a', username: 'a', nickname: 'A', source: DRIVER },
  { playerId: 'b', username: 'b', nickname: 'B', source: IDLE },
  { playerId: 'c', username: 'c', nickname: 'C', source: null },
];
const runtime = createTankRuntime(configuration.simulation);

test('arena runs a mixed player and trusted baseline lineup and exports native playback', async () => {
  const fixture = { teams: [1, 2, 3], seed: 8128, map: 'canal' };
  const live: unknown[] = [];
  const result = await playTankArena(configuration.simulation, {}, seats, fixture, AbortSignal.timeout(20_000), item => live.push(item));
  assert.equal((live[0] as { tick: number }).tick, 1);
  assert.equal((live[0] as { stats: unknown[] }).stats.length, seats.length);
  assert.ok(!JSON.stringify(live).includes(DRIVER));
  assert.equal(result.replay.game, 'tank');
  assert.equal(result.replay.arena, fixture.map);
  assert.deepEqual(result.replay.teams, [0, 1, 2]);
  assert.equal(result.summary.ranks.length, seats.length);
  assert.equal(result.summary.stats.length, seats.length);
  assert.equal(result.summary.decisions?.length, seats.length);
  for (const time of result.summary.decisions ?? []) {
    assert.ok(time && time.count > 0 && time.totalUs >= 0 && time.maxUs >= time.medianUs);
    assert.equal(decisionHistogram(time).reduce((count: number, [, n]: [number, number]) => count + n, 0), time.count);
  }
  assert.ok(!('decisions' in result.replay));
  assert.ok(result.summary.stats.every(stats => ['kills', 'survival', 'shots', 'alive'].every(key => key in stats)));
  assert.ok(result.summary.stats[0].shots >= 1);
  assert.equal(result.summary.winnerTeam === null || result.summary.winnerTeam >= 1, true);
  const [replay] = tankReplayGames(result.replay);
  const playback = new TankPlayback(replay);
  playback.seek(replay.tick);
  assert.equal(playback.state?.result?.tick, result.summary.tick);
  assert.equal(playback.state?.result?.winnerTeam === null ? null : playback.state!.result!.winnerTeam + 1, result.summary.winnerTeam);
  assert.deepEqual(playback.state?.tanks.map(tank => tank.kills), result.summary.scores);
  assert.deepEqual(playback.state?.tanks.map(tank => tank.shots), result.summary.stats.map(s => s.shots));
  assert.deepEqual(tankBattleHighlights(playback.state), result.summary.highlights);
  assert.equal(result.summary.highlights?.[0].firstShot, 1);
  assert.equal(result.summary.highlights?.[1].firstShot, null);
  assert.ok(!('firstShot' in tankView(playback.state, 0).self));
  const window = runtime.readArenaReplay(result.replay, 0, 1, Math.min(100, result.summary.tick));
  assert.equal(window.seat, 0);
  assert.ok(window.frames.length <= 42);
  assert.ok(window.static.walls.length > 0);
  assert.ok(window.frames.every(frame => frame.self && Array.isArray(frame.bullets) && Array.isArray(frame.pickups)
    && !('walls' in frame)
    && Array.isArray(frame.allies) && Array.isArray(frame.enemies)
    && 'action' in frame && typeof frame.self.alive === 'boolean'
    && Number.isInteger(frame.self.ammoTicks) && Number.isInteger(frame.self.spawnShieldTicks)
    && Number.isInteger(frame.self.cooldown)));
  assert.ok(window.frames.every(frame => frame.self.x * 10 === Math.round(frame.self.x * 10)
    && frame.self.y * 10 === Math.round(frame.self.y * 10)));
  assert.equal(window.decisionEveryTicks, 3);
  assert.equal(JSON.stringify(window).includes(DRIVER), false);
  assert.throws(() => runtime.readArenaReplay(result.replay, 0, 1, 121));
});

test('team placements use 1-based fixture teams and malformed seat or map inputs are rejected', async () => {
  const groupSeats = [...seats, { playerId: 'd', nickname: 'D', source: IDLE }];
  const result = await runtime.playArena({ maxTicks: 90 }, groupSeats, {
    teams: [1, 1, 2, 2], seed: 9, map: 'maze',
  }, AbortSignal.timeout(20_000));
  assert.deepEqual(result.summary.ranks.slice(0, 2), [result.summary.ranks[0], result.summary.ranks[0]]);
  assert.deepEqual(result.summary.ranks.slice(2), [result.summary.ranks[2], result.summary.ranks[2]]);
  await assert.rejects(runtime.playArena({}, seats, {
    teams: [1, 2, 3], seed: 1, map: 'no-map',
  }, AbortSignal.timeout(2_000)), /无效/);
  await assert.rejects(runtime.playArena({}, seats.slice(0, 2), {
    teams: [1, 1], seed: 1, map: 'canal',
  }, AbortSignal.timeout(2_000)), /无效/);
});

test('a timeout tie follows the engine alive-and-kill decision exactly', async () => {
  const [first, second] = seats.map(seat => ({ ...seat, source: IDLE }));
  const shortRuntime = createTankRuntime({ ...configuration.simulation, maxTicks: 2 });
  const result = await shortRuntime.playArena({}, [first, second], {
    teams: [6, 2], seed: 51, map: 'depot',
  }, AbortSignal.timeout(20_000));
  assert.equal(result.summary.winnerTeam, null);
  assert.equal(result.summary.tick, 2);
  assert.deepEqual(result.summary.ranks, [1, 1]);
  assert.deepEqual(result.summary.scores, [0, 0]);
});

test('replay analysis reports the exact eliminated tick for a Bot that fails on its first decision', async () => {
  const failed = [
    { playerId: 'failed', nickname: '失败 Bot', source: 'export default class Bot { decide() { throw Error("bad"); } }' },
    { playerId: 'idle', nickname: '静止 Bot', source: IDLE },
  ];
  const result = await runtime.playArena({ maxTicks: 60 }, failed, { teams: [1, 2], seed: 71, map: 'depot' },
    AbortSignal.timeout(20_000));
  const window = runtime.readArenaReplay(result.replay, 0, 1, result.summary.tick);
  assert.equal(result.summary.tick, 1);
  assert.equal(window.eliminatedAt, 1);
  assert.equal(result.summary.highlights?.[0].reason, 'botFailed');
  assert.equal(window.frames[0].tick, 1);
  assert.equal(window.frames[0].self.eliminated, true);
  assert.deepEqual(window.frames[0].action, { turn: 0, throttle: 0, fire: false, use: false, forfeited: true });
});

test('replay window samples every decision interval and describes bullets, pickups, and static walls once', () => {
  const players = [
    { playerId: 'first', username: '', nickname: '甲' },
    { playerId: 'second', username: '', nickname: '乙' },
  ];
  const match = new TankMatch({ seed: 29, teams: [0, 1], arena: 'canal', maxTicks: 30 } as never, players, [null, null]);
  for (let tick = 0; tick < 9; tick++) {
    match.step([
      { turn: 0.123456, throttle: 0.7, fire: true, use: false },
      { turn: 0, throttle: 0, fire: false, use: false },
    ]);
  }
  const replay = match.exportReplay();
  const window = runtime.readArenaReplay(replay, 0, 1, 9);
  assert.deepEqual(window.frames.map(frame => frame.tick), [1, 3, 6, 9]);
  assert.equal(window.decisionEveryTicks, 3);
  assert.ok(window.static.walls.length > 0);
  assert.ok(window.frames.every(frame => !('walls' in frame)));
  assert.ok(window.frames[0].bullets.length > 0);
  assert.ok(window.frames[0].bullets.every(bullet => Number.isInteger(bullet.bounces) && Number.isInteger(bullet.life)
    && 'ownerTeam' in bullet && bullet.vx * 10 === Math.round(bullet.vx * 10)));
  assert.equal(window.frames[0].pickups.length, 2);
  assert.ok(window.frames[0].pickups.every(pickup => Number.isInteger(pickup.life) && typeof pickup.type === 'string'));
  assert.equal(window.frames[0].self.ammo, 4);
  assert.equal(window.frames[0].self.cooldown, 18);
  assert.equal(window.frames[1].self.cooldown, 16);
  assert.equal(window.frames[0].action.turn, 0.123);
  assert.equal(window.eliminatedAt, null);
});

test('致命炮弹按实际发射座位区分反弹自伤、误伤和敌方命中', () => {
  const tanks = [
    { id: 0, team: 0, firstShot: 20, fatalHit: { owner: 0, bounces: 1 } },
    { id: 1, team: 0, firstShot: null, fatalHit: { owner: 0, bounces: 0 } },
    { id: 2, team: 1, firstShot: 3, fatalHit: { owner: 1, bounces: 2 } },
    { id: 3, team: 2, firstShot: null, fatalHit: null },
  ];
  assert.deepEqual(tankBattleHighlights({ tanks }), [
    { firstShot: 20, reason: 'selfHit', shooterSeat: 1, ricochets: 1 },
    { firstShot: null, reason: 'allyHit', shooterSeat: 1, ricochets: 0 },
    { firstShot: 3, reason: 'enemyHit', shooterSeat: 2, ricochets: 2 },
    { firstShot: null, reason: 'survived' },
  ]);
});
