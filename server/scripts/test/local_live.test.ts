import assert from 'node:assert/strict';
import { test } from 'node:test';
import snakeAgents from '../../lilanode/server/config/agents/games/snake01.json' with { type: 'json' };
import tankConfig from '../../config/agents/tank.json' with { type: 'json' };
import { playSnakeArena } from '../features/agent_lab/snake_arena.js';
import { createSnakeRuntime } from '../features/agent_lab/snake_simulation.js';
import { playTankArena } from '../features/agent_lab/tank_arena.js';
import { createTankRuntime } from '../features/agent_lab/tank_simulation.js';
import type { LocalFrame } from '../features/agent_lab/local_live.js';

const snake = snakeAgents[0];
const seats = [
  { playerId: 'a', nickname: '甲', source: null },
  { playerId: 'b', nickname: '乙', source: null },
];
const fixture = { teams: [1, 2], seed: 41, map: 'board' };

// 同一输入的重播结果必须一致，实测的墙钟耗时只比较样本数量。
function comparable(value: unknown) {
  let timed = false;
  const json = JSON.stringify(value, (key, item) => {
    if (key !== 'decisions') return item;
    timed = true;
    return item.map((t: { count: number; maxUs: number; totalUs: number } | null) => {
      if (!t) return null;
      assert.ok(t.count > 0 && t.maxUs <= t.totalUs);
      return t.count;
    });
  });
  assert.ok(timed);
  return JSON.parse(json);
}

test('snake live frames advance at normal speed and match offline replay', async () => {
  const settings = { ...snake.simulation, maxTurns: 3 };
  const frames: LocalFrame[] = [];
  let first = 0, last = 0;
  const result = await playSnakeArena(settings, snake.rules, seats, fixture, new AbortController().signal, undefined, frame => {
    if (!frames.length) first = performance.now();
    last = performance.now();
    frames.push(frame);
  });
  const offline = await playSnakeArena(settings, snake.rules, seats, fixture, new AbortController().signal);
  assert.deepEqual(comparable(result), comparable(offline));
  assert.deepEqual(frames.map(frame => frame.tick), [0, 1, 2, 3]);
  assert.ok(last - first >= 250);
  const state = frames[1].state;
  assert.ok('players' in state);
  assert.equal(state.players[0].nickname, '甲');
  assert.ok(state.players[0].segments.length);
  assert.deepEqual(state.players[0].position, state.players[0].segments.at(-1));
  assert.ok(!JSON.stringify(frames).includes('source'));
});

test('tank live frames expose only public battlefield and match offline replay', async () => {
  const settings = { ...tankConfig.simulation, maxTicks: 4 };
  const frames: LocalFrame[] = [];
  let first = 0, last = 0;
  const tankFixture = { ...fixture, map: 'depot' };
  const result = await playTankArena(settings, {}, seats, tankFixture, new AbortController().signal, undefined, frame => {
    if (!frames.length) first = performance.now();
    last = performance.now();
    frames.push(frame);
  });
  const offline = await playTankArena(settings, {}, seats, tankFixture, new AbortController().signal);
  assert.deepEqual(comparable(result), comparable(offline));
  assert.deepEqual(frames.map(frame => frame.tick), [0, 1, 2, 3, 4]);
  assert.ok(last - first >= 100);
  const state = frames[1].state;
  assert.ok('tanks' in state);
  assert.equal(state.tanks[0].nickname, '甲');
  assert.ok(state.walls.length);
  for (const key of ['self', 'randomState', 'source', 'firstShot', 'fatalHit']) assert.equal(key in state, false);
  assert.equal('firstShot' in state.tanks[0], false);
});

test('live cancellation terminates workers and prevents further frames', async () => {
  for (const game of ['snake', 'tank'] as const) {
    const controller = new AbortController();
    let count = 0;
    const onView = () => { count++; controller.abort(); };
    const promise = game === 'snake'
      ? playSnakeArena(snake.simulation, snake.rules, seats, fixture, controller.signal, undefined, onView)
      : playTankArena(tankConfig.simulation, {}, seats, { ...fixture, map: 'depot' }, controller.signal, undefined, onView);
    await assert.rejects(promise, /取消/);
    assert.equal(count, 1);
  }
});

test('live tank bot still obeys its synchronous decision timeout', async () => {
  const hostile = 'export default class Bot { decide() { while (true) {} } }';
  const result = await playTankArena({ ...tankConfig.simulation, maxTicks: 2, turnTimeoutMs: 10 }, {},
    [{ ...seats[0], source: hostile }, seats[1]], { ...fixture, map: 'depot' },
    new AbortController().signal, undefined, () => {});
  assert.ok(Object.hasOwn(result.summary.botFailures, 'a'));
});

test('live snake bot still obeys its synchronous decision timeout', async () => {
  const hostile = `import { ISnakeGameBot } from './iSnakeGameBot.js';
    export default class Bot extends ISnakeGameBot { getDirection() { while (true) {} } }`;
  const result = await playSnakeArena({ ...snake.simulation, maxTurns: 2, turnTimeoutMs: 10 }, snake.rules,
    [{ ...seats[0], source: hostile }, seats[1]], fixture, new AbortController().signal, undefined, () => {});
  assert.ok(Object.hasOwn(result.summary.botFailures, 'a'));
});

test('legacy tank competition numbers frames by game and preserves replay', async () => {
  const runtime = createTankRuntime({ ...tankConfig.simulation, maxTicks: 2 });
  const source = 'export default class Bot { decide() { return {}; } }';
  const bots = seats.map(seat => ({ ...seat, source }));
  const frames: LocalFrame[] = [];
  const rules = { format: 'duel', arena: 'depot', rounds: 2 };
  const result = await runtime.simulateMatch(bots, '', rules, 2, 9, new AbortController().signal,
    { onView: frame => frames.push(frame) });
  const offline = await runtime.simulateMatch(bots, '', rules, 2, 9, new AbortController().signal);
  assert.deepEqual(comparable(result), comparable(offline));
  assert.deepEqual(frames.map(({ index, tick }) => [index, tick]), [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [1, 2]]);
});

test('legacy snake competition preserves results while streaming', async () => {
  const runtime = createSnakeRuntime(snake.simulation);
  const source = `import { ISnakeGameBot } from './iSnakeGameBot.js';
    export default class Bot extends ISnakeGameBot {
      getDirection() { return this.output.players[this.playerNumber - 1].direction; }
    }`;
  const bots = seats.map(seat => ({ ...seat, source }));
  const api = await runtime.readSpec();
  const frames: LocalFrame[] = [];
  const result = await runtime.simulateMatch(bots, api.botInterface, snake.rules, 2, 9, new AbortController().signal,
    { onView: frame => frames.push(frame) });
  const offline = await runtime.simulateMatch(bots, api.botInterface, snake.rules, 2, 9, new AbortController().signal);
  assert.deepEqual(comparable(result), comparable(offline));
  assert.deepEqual(frames.map(({ index, tick }) => [index, tick]), [[0, 0], [0, 1], [0, 2]]);
});
