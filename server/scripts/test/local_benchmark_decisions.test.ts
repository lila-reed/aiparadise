import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import snakeAgents from '../../lilanode/server/config/agents/games/snake01.json' with { type: 'json' };
import tankConfig from '../../config/agents/tank.json' with { type: 'json' };
import { createSnakeRuntime } from '../features/agent_lab/snake_simulation.js';
import { createTankRuntime } from '../features/agent_lab/tank_simulation.js';
import type { AgentWorkspace } from '../features/agent_lab/agent_workspace.js';
import type { BenchmarkMatch } from '../features/agent_lab/simulation_worker.js';

test('蛇和坦克的每场训练均先保存原生录像再登记耗时', async () => {
  const snake = createSnakeRuntime({ ...snakeAgents[0].simulation, maxTurns: 4 });
  const tank = createTankRuntime({ ...tankConfig.simulation, maxTicks: 6 });
  const source = (await readFile(new URL('../../resources/scripts/common/games/snake01/snakeGameBotExample.js', import.meta.url), 'utf8'))
    .replace('export class SnakeGameBotExample', 'export default class SnakeGameBotExample');
  const api = (await snake.readSpec()).botInterface;
  for (const [runtime, bot, expected] of [
    [snake, source, 2], [tank, 'export default class { decide() { return {}; } }', 2],
  ] as const) {
    const saved = new Map<string, object>();
    const registered: BenchmarkMatch[] = [];
    const workspace = { async writeReplay(id: string, replay: object) { saved.set(id, replay); } } as AgentWorkspace;
    // 蛇的单人对照包含候选和系统各一局，另有轮换双人局。
    const result = await runtime.benchmark(bot, api, 2, AbortSignal.timeout(30_000), workspace, async item => {
      const match = item as BenchmarkMatch;
      assert.ok(saved.has(match.replayId));
      registered.push(match);
    });
    assert.equal(result.matches.length, runtime === snake ? expected + 1 : expected);
    assert.deepEqual(registered, result.matches);
    assert.deepEqual(registered.map(match => match.candidateSeat), runtime === snake ? [0, null, 0] : [0, 0]);
    for (const match of registered) {
      assert.ok(['胜', '负', '平'].includes(match.result));
      assert.ok(match.decisions?.every(time => time && time.count > 0 && time.maxUs >= time.medianUs));
      assert.ok(!('decisions' in saved.get(match.replayId)!));
    }
  }
});
