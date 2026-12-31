import assert from 'node:assert/strict';
import test from 'node:test';
import TankBot from '../../resources/scripts/common/games/tank/tank_bot.js';
import { createTankGame, stepTankGame, tankView, TANK_RULES } from '../../resources/scripts/common/games/tank/tank_engine.js';

function runBots({ seed, teams, arena, maxTicks = 900, humanSeat = null }) {
  const state = createTankGame({ seed, teams, arena, maxTicks });
  const bots = state.tanks.map(() => new TankBot());
  const actions = {};
  const lastDecided = new Array(state.tanks.length).fill(-Infinity);
  let decisions = 0;
  while (!state.result) {
    for (const tank of state.tanks) {
      if (!tank.alive) continue;
      if (state.tick - lastDecided[tank.id] >= TANK_RULES.decisionTicks) {
        const view = tankView(state, tank.id);
        if (tank.id === humanSeat) {
          actions[tank.id] = { throttle: 1, turn: 0, fire: state.tick % 18 === 0, use: false };
        } else {
          actions[tank.id] = bots[tank.id].decide(view);
        }
        lastDecided[tank.id] = state.tick;
        decisions++;
      }
    }
    stepTankGame(state, actions);
  }
  return { state, decisions };
}

test('tank baseline emits bounded controls from an isolated view and supports a human seat', () => {
  const game = createTankGame({ seed: 31, teams: [0, 1], arena: 'depot', maxTicks: 240 });
  const bot = new TankBot();
  const view = tankView(game, 0);
  const action = bot.decide(view);
  assert.equal(typeof action.fire, 'boolean');
  assert.ok(action.turn >= -1 && action.turn <= 1);
  assert.ok(action.throttle >= -1 && action.throttle <= 1);
  assert.equal(typeof action.use, 'boolean');
  view.self.x = -500;
  assert.notEqual(tankView(game, 0).self.x, -500, 'decision view is independent of game state');

  const shieldView = tankView(game, 0);
  shieldView.self.power = 'shield';
  shieldView.self.powerTicks = 0;
  shieldView.self.shield = false;
  assert.equal(bot.decide(shieldView).use, true, 'an unactivated shield pickup should be activated');

  const bouncedView = {
    ...tankView(game, 0),
    self: { ...tankView(game, 0).self, x: 100, y: 100, angle: 0 },
    tanks: [
      { ...tankView(game, 0).self, x: 100, y: 100, angle: 0 },
      { ...tankView(game, 1).self, team: 1, x: 300, y: 100, angle: Math.PI },
    ],
    bullets: [{ id: 0, x: 130, y: 100, vx: -300, vy: 0, owner: 0, bounces: 1, life: 20 }],
  };
  assert.ok(bot.decide(bouncedView).turn > 0, 'a bounced friendly shell returning toward us should trigger a dodge');

  const result = runBots({ seed: 42, teams: [0, 1], arena: 'canal', maxTicks: 240, humanSeat: 0 });
  assert.ok(result.decisions >= 4);
  assert.ok(result.state.result?.reason, 'the mixed human and bot match should reach a terminal result');
  assert.ok(result.state.tick <= 240);
});

test('bots pursue, fire, and finish matches across maps and seat counts', () => {
  const cases = [
    ...['depot', 'canal', 'maze'].flatMap((arena) => [17, 42, 811].map((seed) => ({ seed, teams: [0, 1], arena }))),
    { seed: 301, teams: [0, 1, 2], arena: 'depot' },
    { seed: 302, teams: [0, 1, 0, 1], arena: 'canal' },
    { seed: 303, teams: [0, 1, 2, 0, 1], arena: 'maze' },
    { seed: 304, teams: [0, 1, 2, 0, 1, 2], arena: 'depot' },
    { seed: 305, teams: [0, 1, 2, 3, 4, 5], arena: 'canal' },
  ];
  let totalDeaths = 0;
  let eliminatedMatches = 0;
  let timeoutDraws = 0;
  for (const scenario of cases) {
    const { state, decisions } = runBots({ ...scenario, maxTicks: 1200 });
    assert.ok(state.result, `${scenario.arena} should end by timeout or elimination`);
    assert.ok(state.result.tick <= 1200);
    assert.ok(decisions >= scenario.teams.length * 15, 'each match should make regular decisions');
    assert.equal(state.tanks.length, scenario.teams.length);
    assert.equal(state.tanks.every((tank) => Number.isFinite(tank.x) && Number.isFinite(tank.y)), true);
    totalDeaths += state.tanks.reduce((sum, tank) => sum + tank.deaths, 0);
    if (state.result.reason === 'elimination') eliminatedMatches++;
    if (state.result.reason === 'draw' && state.tick === state.maxTicks) timeoutDraws++;
  }
  assert.ok(totalDeaths > 0, 'representative matches should include a tank elimination');
  assert.ok(eliminatedMatches >= cases.length - 1, 'most representative matches should end through combat');
  assert.ok(timeoutDraws <= 1, 'timeout draws should remain uncommon across representative matches');
});
