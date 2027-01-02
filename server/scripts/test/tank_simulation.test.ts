import assert from 'node:assert/strict';
import test from 'node:test';
import configuration from '../../config/agents/tank.json' with { type: 'json' };
import { TankPlayback, tankReplayGames } from '../../resources/scripts/common/games/tank/tank_match.js';
import { createTankRuntime } from '../features/agent_lab/tank_simulation.js';
import type { CompetitionBot } from '../features/agent_lab/simulation_worker.js';

const runtime = createTankRuntime(configuration.simulation);
const rules = { format: 'duel', arena: 'canal', rounds: 1 };
const NOOP = 'export default class Bot { decide() { return {}; } }';

/** 每个程序只能访问自己的快照和堆，种子由宿主固定。 */
const DRIVER = `
export default class Driver {
  constructor() {
    if (typeof process !== 'undefined' || typeof fetch !== 'undefined' || typeof require !== 'undefined') throw Error('宿主对象可见');
    if (globalThis.entered) throw Error('不同席位共享上下文');
    globalThis.entered = true;
  }
  decide(view) {
    if (!view.walls.length || !view.self.alive) throw Error('视图被其他程序改写');
    view.walls.length = 0;
    return { throttle: .8, turn: Math.random() * .6 - .3, fire: true, use: Boolean(view.self.power) };
  }
}`;

function competitor(source: string, i: number): CompetitionBot {
  return { source, playerId: 'driver-' + i, username: 'test-' + i, nickname: '选手 ' + i };
}

test('多名 AI 的组队、混战和循环联赛在独立沙箱中运行，换边后整套录像可精确回放', async () => {
  const bots = [DRIVER, DRIVER, DRIVER].map(competitor);
  const signal = AbortSignal.timeout(60_000);
  for (const format of ['team', 'melee', 'league']) {
    const options = { ...rules, format, rounds: 2 };
    const { summary, replay } = await runtime.simulateMatch(bots, '', options, 120, 0xffffffff, signal);
    const games = tankReplayGames(replay);
    assert.equal(games.length, format === 'league' ? 6 : 2);
    assert.equal(summary.standings.length, bots.length);
    assert.equal(JSON.stringify(replay).includes('decide('), false);
    for (const [index, record] of games.entries()) {
      const game = summary.games[index];
      const playback = new TankPlayback(record);
      playback.seek(record.tick);
      assert.ok(playback.state?.result);
      assert.equal(playback.state.result.winnerTeam, game.winnerTeam);
      assert.equal(playback.state.tick, game.tick);
      assert.deepEqual(playback.state.tanks.map(t => t.kills), game.kills);
      assert.deepEqual(playback.state.tanks.map(t => t.alive), game.survivors);
      assert.deepEqual(game.botFailures, {});
      assert.equal(game.decisions?.length, game.players.length);
      assert.ok(game.decisions?.every((time: { count: number } | null) => time && time.count > 0));
      if (game.round === 2) {
        const first = summary.games[index - games.length / 2];
        assert.equal(game.seed, first.seed);
        assert.deepEqual(game.players, [...first.players].reverse());
      }
    }
  }
  const repeat = () => runtime.simulateMatch(bots.slice(0, 2), '', rules, 30, 777, signal);
  const first = await repeat();
  const second = await repeat();
  const withoutTiming = (value: typeof first) => ({
    ...value, summary: { ...value.summary, games: value.summary.games.map(({ decisions: _decisions, ...game }) => game) },
  });
  assert.deepEqual(withoutTiming(first), withoutTiming(second));
});

test('异常、超时、异步、违规导入和非法操作只淘汰当局故障车，且可回放', async () => {
  const signal = AbortSignal.timeout(30_000);
  for (const source of [
    "import 'node:fs'; " + NOOP,
    'export default class { constructor() { throw Error("加载失败"); } }',
    'export default class { async decide() { return {}; } }',
    'export default class { decide() { while (true) {} } }',
    'export default class { decide() { return { turn: NaN }; } }',
    'export default class { decide() { return { throttle: -1.01 }; } }',
    'export default class { decide() { return { fire: "true" }; } }',
  ]) {
    const { summary, replay } = await runtime.simulateMatch([source, DRIVER].map(competitor), '', rules, 20, 7, signal);
    const [game] = summary.games;
    assert.deepEqual(Object.keys(game.botFailures), ['driver-0']);
    assert.equal(game.winnerTeam, 1);
    assert.equal(game.tick, 1);
    const playback = new TankPlayback(replay.games[0]);
    playback.step();
    assert.equal(playback.state?.result?.winnerTeam, 1);
  }
});

test('坦克资格测试检查驾驶和开火，支持取消，拒绝贪吃蛇模式', async () => {
  const signal = AbortSignal.timeout(30_000);
  const spec = await runtime.readSpec();
  assert.match(spec.rules, /循环联赛/);
  assert.ok(spec.botInterface.includes('decide(view)'));
  const passive = await runtime.benchmark(NOOP, '', 3, signal);
  assert.equal(passive.passed, false);
  assert.equal(JSON.parse(passive.report).fired, false);
  const active = await runtime.benchmark(DRIVER, '', 3, signal);
  assert.equal(active.passed, true);
  assert.deepEqual(JSON.parse(active.report).results.map((game: { mode: string }) => game.mode), ['duel', 'team', 'melee']);
  assert.throws(() => runtime.readMode('solo'));
  assert.throws(() => runtime.readRules({ ...rules, format: 'league', rounds: 3 }));
  assert.throws(() => runtime.readRules({ ...rules, turnTimeoutMs: 500 }));
  const abort = new AbortController();
  const pending = runtime.simulateMatch([NOOP, NOOP].map(competitor), '', rules, 2700, 1, abort.signal);
  abort.abort();
  await assert.rejects(pending, /取消/);
});
