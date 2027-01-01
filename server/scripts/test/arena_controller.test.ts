import assert from 'node:assert/strict';
import test from 'node:test';
import tankConfig from '../../config/agents/tank.json' with { type: 'json' };
import { createTankGame, tankView } from '../../resources/scripts/common/games/tank/tank_engine.js';
import { ArenaControllers } from '../features/agent_lab/arena_controller.js';

const SNAKE_SOURCE = `
import { ISnakeGameBot } from './iSnakeGameBot.js';
export default class Bot extends ISnakeGameBot {
  count = 0;
  getDirection() { this.count += 1; return this.count % 2 ? 1 : 2; }
}`;
const TANK_SOURCE = `
export default class Bot {
  count = 0;
  decide(view) {
    this.count += 1;
    return { turn: 0.25, throttle: this.count % 2 ? 0.5 : -0.5, fire: true, use: Boolean(view.self.power) };
  }
}`;
const SNAKE_SNAPSHOT = {
  width: 10, height: 10, turnCount: 0, beansGenerated: 1, beansEaten: 0, beans: [{ x: 7, y: 7 }],
  players: [{ playerId: 'seat-a', isAlive: true, isWinner: false, position: { x: 2, y: 2 }, direction: 1,
    length: 1, segments: [{ x: 2, y: 2 }], health: 10, survivalTurns: 0, beansEaten: 0, eliminatedPlayers: 0 }],
};

test('persistent snake and tank workers preserve a stateful Bot instance and return validated commands', async () => {
  const controllers = new ArenaControllers();
  const snake = await controllers.open(4, 'snake01', {
    width: 10, height: 10, minimumBeansPerGeneration: 0, maximumBeansPerGeneration: 2,
    beanGenerationIntervalTurns: 5, beanGenerationMaxLimit: 10, maximumHealth: 10, beanHealthRestore: 1,
    healthCostPerTurn: 1, maxTurns: 60, turnTimeoutMs: 40, loadTimeoutMs: 300, workerTimeoutMs: 5_000,
    workerHeapLimitMb: 96, workerYoungGenerationLimitMb: 24, sandboxMemoryLimitBytes: 12_582_912,
    sandboxStackLimitBytes: 524_288, benchmarkSeeds: [1, 2],
  }, SNAKE_SOURCE, 0, 7);
  const tank = await controllers.open(4, 'tank', tankConfig.simulation, TANK_SOURCE, 1, 8);
  try {
    assert.deepEqual(await controllers.decide(4, 'snake01', snake.id, SNAKE_SNAPSHOT), { command: 1 });
    assert.deepEqual(await controllers.decide(4, 'snake01', snake.id, SNAKE_SNAPSHOT), { command: 2 });
    const state = createTankGame({ seed: 8, teams: [0, 1], arena: 'canal' } as never);
    assert.deepEqual(await controllers.decide(4, 'tank', tank.id, tankView(state, 0)),
      { command: { turn: 0.25, throttle: 0.5, fire: true, use: false } });
    assert.deepEqual(await controllers.decide(4, 'tank', tank.id, tankView(state, 0)),
      { command: { turn: 0.25, throttle: -0.5, fire: true, use: false } });
  } finally {
    await controllers.stop();
  }
});

test('controllers reject cross-owner, cross-game, unknown, closed, and concurrent access', async () => {
  const controllers = new ArenaControllers();
  const opened = await controllers.open(11, 'snake01', {
    width: 10, height: 10, minimumBeansPerGeneration: 0, maximumBeansPerGeneration: 2,
    beanGenerationIntervalTurns: 5, beanGenerationMaxLimit: 10, maximumHealth: 10, beanHealthRestore: 1,
    healthCostPerTurn: 1, maxTurns: 60, turnTimeoutMs: 40, loadTimeoutMs: 300, workerTimeoutMs: 5_000,
    workerHeapLimitMb: 96, workerYoungGenerationLimitMb: 24, sandboxMemoryLimitBytes: 12_582_912,
    sandboxStackLimitBytes: 524_288, benchmarkSeeds: [1, 2],
  }, SNAKE_SOURCE, 0, 1);
  try {
    await assert.rejects(controllers.decide(12, 'snake01', opened.id, SNAKE_SNAPSHOT), RangeError);
    await assert.rejects(controllers.decide(11, 'tank', opened.id, SNAKE_SNAPSHOT), RangeError);
    const pending = controllers.decide(11, 'snake01', opened.id, SNAKE_SNAPSHOT);
    await assert.rejects(controllers.decide(11, 'snake01', opened.id, SNAKE_SNAPSHOT), RangeError);
    await pending;
  } finally {
    await controllers.close(11, 'snake01', opened.id);
  }
  await assert.rejects(controllers.decide(11, 'snake01', opened.id, SNAKE_SNAPSHOT), RangeError);
  await assert.rejects(controllers.close(11, 'snake01', opened.id), RangeError);
  await controllers.stop();
});

test('an endless Bot is interrupted and its worker is immediately discarded', async () => {
  const controllers = new ArenaControllers();
  const settings = { ...tankConfig.simulation, turnTimeoutMs: 20, workerTimeoutMs: 5_000 };
  const opened = await controllers.open(2, 'tank', settings,
    'export default class Bot { decide() { while (true) {} } }', 0, 2);
  const state = createTankGame({ seed: 2, teams: [0, 1], arena: 'maze' } as never);
  try {
    await assert.rejects(controllers.decide(2, 'tank', opened.id, tankView(state, 0)), /失败|超时/);
    await assert.rejects(controllers.decide(2, 'tank', opened.id, tankView(state, 0)), RangeError);
  } finally {
    await controllers.stop();
  }
});

test('Snake01 also interrupts an endless decision and discards that controller', async () => {
  const controllers = new ArenaControllers();
  const settings = {
    width: 10, height: 10, minimumBeansPerGeneration: 0, maximumBeansPerGeneration: 2,
    beanGenerationIntervalTurns: 5, beanGenerationMaxLimit: 10, maximumHealth: 10, beanHealthRestore: 1,
    healthCostPerTurn: 1, maxTurns: 60, turnTimeoutMs: 20, loadTimeoutMs: 300, workerTimeoutMs: 5_000,
    workerHeapLimitMb: 96, workerYoungGenerationLimitMb: 24, sandboxMemoryLimitBytes: 12_582_912,
    sandboxStackLimitBytes: 524_288, benchmarkSeeds: [1, 2],
  };
  const opened = await controllers.open(5, 'snake01', settings,
    `import { ISnakeGameBot } from './iSnakeGameBot.js';
      export default class Bot extends ISnakeGameBot { getDirection() { while (true) {} } }`, 0, 2);
  try {
    await assert.rejects(controllers.decide(5, 'snake01', opened.id, SNAKE_SNAPSHOT), /失败|超时/);
    await assert.rejects(controllers.decide(5, 'snake01', opened.id, SNAKE_SNAPSHOT), RangeError);
  } finally {
    await controllers.stop();
  }
});

test('invalid tank actions terminate the controller without exposing the Bot error', async () => {
  const controllers = new ArenaControllers();
  const opened = await controllers.open(9, 'tank', tankConfig.simulation,
    'export default class Bot { decide() { return { turn: 2 }; } }', 0, 9);
  try {
    const state = createTankGame({ seed: 9, teams: [0, 1], arena: 'fort' } as never);
    await assert.rejects(controllers.decide(9, 'tank', opened.id, tankView(state, 0)), /失败|关闭/);
    await assert.rejects(controllers.decide(9, 'tank', opened.id, tankView(state, 0)), RangeError);
  } finally {
    await controllers.stop();
  }
});

test('per-owner and global controller caps are enforced and stop awaits cleanup', async () => {
  const controllers = new ArenaControllers();
  const opened: Array<{ owner: number; id: string }> = [];
  try {
    for (let owner = 1; owner <= 6; owner++) {
      for (let index = 0; index < 2; index++) {
        const controller = await controllers.open(owner, 'tank', tankConfig.simulation, TANK_SOURCE, index, owner + index);
        opened.push({ owner, id: controller.id });
      }
      if (owner === 1) {
        await assert.rejects(controllers.open(owner, 'tank', tankConfig.simulation, TANK_SOURCE, 2, 10), RangeError);
      }
    }
    await assert.rejects(controllers.open(7, 'tank', tankConfig.simulation, TANK_SOURCE, 0, 11), RangeError);
  } finally {
    await controllers.stop();
  }
  for (const item of opened) await assert.rejects(controllers.close(item.owner, 'tank', item.id), RangeError);
});

test('simultaneous opens reserve capacity before awaiting worker readiness', async () => {
  const controllers = new ArenaControllers();
  const attempts = await Promise.allSettled([
    controllers.open(30, 'tank', tankConfig.simulation, TANK_SOURCE, 0, 30),
    controllers.open(30, 'tank', tankConfig.simulation, TANK_SOURCE, 1, 31),
    controllers.open(30, 'tank', tankConfig.simulation, TANK_SOURCE, 2, 32),
  ]);
  try {
    assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 2);
    assert.equal(attempts.filter(result => result.status === 'rejected' && result.reason instanceof RangeError).length, 1);
  } finally {
    await controllers.stop();
  }
});

test('invalid source startup is hidden and releases the failed worker', async () => {
  const controllers = new ArenaControllers();
  const source = 'PRIVATE_SOURCE_SENTINEL export default class Bot {';
  await assert.rejects(controllers.open(1, 'tank', tankConfig.simulation, source, 0, 1),
    error => error instanceof Error && error.message.includes('初始化失败') && !error.message.includes(source));
  await controllers.stop();
});
