import assert from 'node:assert/strict';
import test from 'node:test';
import TankBot from '../../resources/scripts/common/games/tank/tank_bot.js';
import { TANK_RULES } from '../../resources/scripts/common/games/tank/tank_engine.js';
import { TankMatch, TankPlayback, tankCommand, tankReplayGames } from '../../resources/scripts/common/games/tank/tank_match.js';
import { TANK_ARENAS, TANK_MAX_GAMES } from '../../resources/scripts/common/games/tank/tank_protocol.js';

/** 构造与浏览器相同的真人空位和系统驾驶位。 */
function createMatch(teams, controllers, arena = 'canal') {
  const players = teams.map((_, id) => ({ playerId: 'seat-' + id, nickname: '玩家 ' + (id + 1) }));
  return new TankMatch({ teams, arena, seed: 7 }, players, controllers);
}

test('真人每帧控制，Bot 每三帧决策，导出半场和终局均可反复定位', () => {
  const ticks = [];
  const bot = new TankBot();
  const opponent = {
    decide(view) {
      ticks.push(view.tick);
      const command = bot.decide(view);
      view.walls.length = 0;
      view.tanks[1].alive = false;
      return command;
    },
  };
  const match = createMatch([0, 1], [opponent, null]);
  for (let i = 0; i < 10; i++) match.step([null, { throttle: 1, fire: i === 1 }]);
  assert.deepEqual(ticks, [0, 3, 6, 9]);
  assert.ok(match.state.tanks[1].alive && match.state.walls.length);
  assert.equal(match.state.tanks[1].ammo, TANK_RULES.maxAmmo - 1);
  assert.ok(match.state.tanks[1].x > 90);
  const partial = match.exportReplay();
  assert.deepEqual(partial.commands.filter(([, seat]) => seat === 1).map(([tick]) => tick), [0, 1, 2]);
  const middle = structuredClone(match.state);
  while (!match.state.result) match.step([null, { turn: .3, fire: true }]);
  const replay = new TankPlayback(JSON.parse(JSON.stringify(match.exportReplay())));
  replay.seek(match.state.tick);
  assert.deepEqual(replay.state, match.state);
  replay.seek(10);
  assert.deepEqual(replay.state, middle);
  const preview = new TankPlayback(partial);
  preview.seek(10);
  assert.ok(preview.finished);
  assert.deepEqual(preview.state, middle);
  assert.throws(() => preview.seek(-1), RangeError);
  assert.throws(() => preview.seek(11), RangeError);
});

test('同帧弃权统一结算，其余座位不得提前看到异常或操作结果', () => {
  const observed = [];
  const bad = { decide() { throw new Error('故障'); } };
  const second = { decide(view) { observed.push(view.tanks[0].alive); return Promise.resolve({}); } };
  const match = createMatch([0, 1, 2], [bad, second, { decide() { return { turn: 15 }; } }]);
  match.step();
  assert.deepEqual(observed, [true]);
  assert.deepEqual(match.commands, [[0, 0], [0, 1], [0, 2]]);
  assert.equal(Object.keys(match.failures).length, 3);
  assert.equal(match.state.result.winnerTeam, null);
  const replay = new TankPlayback(match.exportReplay());
  replay.step();
  assert.deepEqual(replay.state, match.state);
});

test('同队双人和六辆 Bot 的混战均可用同一播放器从整套录像恢复', () => {
  const matches = [];
  for (const arena of Object.keys(TANK_ARENAS)) {
    const teams = [0, 1, 2, 3, 4, 5];
    const match = createMatch(teams, teams.map(() => new TankBot()), arena);
    while (!match.state.result) match.step();
    assert.deepEqual(match.failures, {});
    assert.ok(match.state.tanks.some(tank => tank.deaths));
    matches.push(match);
  }
  const duo = createMatch([0, 0, 1, 1], [null, null, new TankBot(), new TankBot()]);
  while (!duo.state.result) duo.step([{ throttle: 1, fire: true }, { turn: .4, throttle: .4, fire: true }]);
  matches.push(duo);
  const series = { game: 'tank', formatVersion: 1, games: matches.map(match => match.exportReplay()) };
  tankReplayGames(series).forEach((game, index) => {
    const player = new TankPlayback(game);
    player.seek(game.tick);
    assert.deepEqual(player.state, matches[index].state);
  });
});

test('拒绝畸形、超长、重复、乱序和跨游戏录像，操作只能为同步协议数据', () => {
  const match = createMatch([0, 1], [null, null]);
  match.step([{ throttle: .7 }, { use: true }]);
  const game = match.exportReplay();
  assert.equal(tankReplayGames(game).length, 1);
  for (const change of [
    { game: 'snake01' }, { seed: -1 }, { tick: 0 }, { maxTicks: TANK_RULES.maxTicks + 1 },
    { arena: ['maze'] }, { arena: 'constructor' }, { teams: [0, 0] }, { teams: [0, 6] },
    { players: [game.players[0], game.players[0]] }, { players: [null, null] },
    { commands: [[0, -1]] }, { commands: [[1, 0]] }, { commands: [[0, 0], [0, 0]] },
    { commands: [[0, 1], [0, 0]] }, { commands: [[0, 0, 0, 0, 'yes', true]] },
    { formatVersion: 2 }, { games: [] }, { games: Array(TANK_MAX_GAMES + 1).fill(game) },
  ]) assert.throws(() => tankReplayGames({ ...game, ...change }));
  for (const cmd of [null, [], true, { throttle: NaN }, { turn: Infinity }, { fire: 1 }, { use: null }]) {
    assert.throws(() => tankCommand(cmd));
  }
});
