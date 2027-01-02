/** 手动运行。本机隔离包、临时端口和内存库，不使用模型或正式账号。 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import configuration from '../../config/agents/ra2.json' with { type: 'json' };

const require = createRequire(import.meta.url);
require('tsx/cjs');
const { createRa2Runtime, RA2_SERVICE, readRa2Review } = require('../features/agent_lab/ra2_simulation.ts');
const { ra2PackageRoot, setRa2TestTarget } = require('../features/agent_lab/ra2_target.ts');
const { ra2RulesFor } = require('../features/agent_lab/ra2_configuration.ts');
const root = resolve(process.argv[2] || ra2PackageRoot());
const load = createRequire(join(root, 'package.json'));
const { startServer } = await import(pathToFileURL(load.resolve('@ra2remake/server')).href);
const server = await startServer({ root, host: '127.0.0.1', port: 0, database: ':memory:', workers: 1 });
try {
  setRa2TestTarget({ root, port: Number(new URL(server.url).port) });
  const signal = AbortSignal.timeout(180000);
  const discovery = await RA2_SERVICE.availability(signal);
  assert.ok(discovery.available, discovery.message);
  const map = discovery.maps.find(item => item.players >= 8 && !item.requiredMods?.length && item.modes.includes('standard'));
  assert.ok(map, '需要一张有八个出生位的原版地图');
  const source = `export default class Fixture {
    decide(v) { return {build: [v.faction === 'soviet' ? 'napowr' : 'gapowr']}; }
  }`;
  const maps = [map.id];
  const stages = [
    { system: 'ranking', name: '四队混战', teamSize: 2, rounds: 2, placementPoints: [10, 6, 3, 0], advance: 6,
      partnerMode: 'round', gameMode: 'standard', timeoutRule: 'draw', maps },
    { system: 'ranking', name: '三队混战', teamSize: 2, maps },
    { system: 'ranking', name: '六人混战', teamSize: 1, maps },
  ];
  const rules = ra2RulesFor({ series: 'stages', format: 'duel', rounds: 1, stages, maps }, 8);
  rules.slots[0] = { country: 'americans', position: 3 };
  const runtime = createRa2Runtime({ ...configuration.simulation, practiceTicks: 600 }, RA2_SERVICE,
    { ...rules, slot: rules.slots[0] });
  assert.equal(await runtime.preflight(signal, rules), null);

  // 本席带一名强力搭档，三支对手队也全用强力 Bot。读取最后一席的私训录像。
  const saved = new Map();
  const workspace = {
    async writeReplayBatch(items) { for (const { id, replay } of items) saved.set(id, replay); },
    async readReplay(id) { return JSON.stringify(saved.get(id)); },
  };
  const training = await runtime.benchmark(source, '', 1, signal, workspace);
  const [match] = training.matches;
  assert.equal(training.passed, true, training.report);
  assert.deepEqual(match.teams, [1, 1, 2, 2, 3, 3, 4, 4]);
  assert.equal(match.roster[0].position, 3);
  assert.equal(new Set(match.roster.map(s => s.position)).size, 8);
  const { report } = await readRa2Review(workspace, new Set(saved.keys()),
    { replayId: match.replayId, section: 'overview', player: 8 });
  assert.equal(JSON.parse(report).items[0].players[0].player, 8);

  // 正式赛走 Worker 和每席独立的 QuickJS 控制器，短局覆盖超时并列与整队晋级。
  const bots = rules.slots.map((_, i) => ({ source, nickname: 'Bot' + i, playerId: 'bot-' + i }));
  const summary = (await runtime.simulateMatch(bots, '', rules, 120, 1931, signal, {
    starting() {}, checkpoint: async () => {}, save: async (id, replay) => saved.set(id, replay),
  })).summary;
  assert.deepEqual(summary.games.map(g => g.teams), [
    [1, 1, 2, 2, 3, 3, 4, 4], [1, 1, 2, 2, 3, 3, 4, 4], [1, 1, 2, 2, 3, 3], [1, 2, 3, 4, 5, 6],
  ]);
  for (const game of summary.games) {
    assert.ok(saved.get(game.replayId).recording);
    assert.deepEqual(game.roster.map(s => s.team), game.teams);
    assert.deepEqual(game.botFailures, {});
    assert.ok(game.ranks.every(rank => rank === 1));
    assert.equal(game.winnerTeam, null);
  }
  assert.ok(summary.stages[0].rows.every(r => r.points === 0 && r.draws === 2));
  assert.equal(summary.stages[0].rows.length, 8);
  console.log('混战训练与正式赛录像核对通过', map.id, '训练', match.tick, '帧', summary.games.map(g => g.stage + '@' + g.tick));

  // 同轮多场、继承战绩和决赛共用实际房间回放，平局打满系列赛。
  const roundRules = ra2RulesFor({ format: 'duel', series: 'stages', rounds: 1, maps, stages: [
    { name: '多场积分', system: 'ranking', teamSize: 1, gamesPerRound: 2, maps },
    { name: '带分瑞士', system: 'swiss', teamSize: 1, rounds: 2, swissSeed: true,
      swissBestOf: { '1-0': 1, '0-1': 1 }, advance: 2, maps },
    { name: '决赛', system: 'single', teamSize: 1, bestOf: 3, maps, mapPlan: maps },
  ] }, 4, true);
  const rounds = (await runtime.simulateMatch(bots.slice(0, 4), '', roundRules, 120, 128, signal, {
    starting() {}, checkpoint: async () => {}, save: async (id, replay) => saved.set(id, replay),
  })).summary;
  assert.deepEqual(rounds.games.slice(0, 2).map(g => g.round), [1, 1]);
  assert.deepEqual(rounds.games.slice(2, 4).map(g => g.swissRecord), ['1-0', '0-1']);
  assert.deepEqual(rounds.games.slice(-3).map(g => g.gameInSeries), [1, 2, 3]);
  assert.equal(rounds.stages.at(-1).rows.filter(r => r.qualified).length, 1);
  for (const game of rounds.games) {
    assert.ok(saved.get(game.replayId).recording);
    assert.equal(game.map, map.id);
    assert.deepEqual(game.botFailures, {});
  }
  console.log('多场积分、继承战绩瑞士轮和 BO3 决赛录像核对通过', rounds.games.length, '局');

  // 逐个核对分档签表、开房顺序和归档录像，避免页面抽签与实际出战不一致。
  const seeded = ra2RulesFor({ format: 'duel', series: 'stages', rounds: 1, maps, stages: [
    { name: '排位', system: 'ranking', teamSize: 1, maps },
    { name: '八进四', system: 'single', teamSize: 1, opponentDivisor: 4, advance: 4, bestOf: 1, maps },
    { name: '胜败分组', system: 'double', teamSize: 1, upperDivisor: 2, bestOf: 1, maps },
  ] }, 8, true);
  const drawn = (await runtime.simulateMatch(bots, '', seeded, 120, 1204, signal, {
    starting() {}, checkpoint: async () => {}, save: async (id, replay) => saved.set(id, replay),
  })).summary;
  for (const phase of [1, 2]) {
    const opening = drawn.games.filter(g => g.stageIndex === phase && g.round === 1);
    assert.deepEqual(opening[0].draw?.tables?.map(table => table.teams.flat()), opening.map(g => g.players));
    assert.equal(opening.length, phase === 1 ? 4 : 2);
  }
  for (const game of drawn.games) {
    assert.ok(saved.get(game.replayId).recording);
    assert.deepEqual(game.roster.map(s => s.team), game.teams);
    assert.deepEqual(game.botFailures, {});
  }
  console.log('首尾档抽签、胜败组分配和开房录像核对通过', drawn.games.length, '局');

  // 通过联机服务和原生录像验证玩法与超时取分，避免只在签表里变更显示名称。
  const special = discovery.maps.find(item => item.modes.includes('megawealth') && !item.modes.includes('standard'));
  assert.ok(special, '需要一张巨富专属地图');
  const seats = [source, 'export default class Idle { decide() { return {} } }'].map((code, i) => ({
    country: 'americans', position: i, team: i + 1, source: code,
  }));
  for (const [arena, gameMode, timeoutRule] of [[map, 'standard', 'remaining'], [special, 'megawealth', 'destroyed']]) {
    const result = await RA2_SERVICE.play(configuration.simulation, seats, arena.id, 1931, 603, signal,
      undefined, undefined, arena.requiredMods, undefined, { gameMode, timeoutRule });
    const { summary: game, replay } = result;
    assert.equal(game.reason, 'time-limit');
    assert.equal(game.gameMode, gameMode);
    assert.equal(game.timeoutRule, timeoutRule);
    assert.equal(game.tick, 603);
    assert.equal(replay.samples.at(-1).tick, 603);
    assert.deepEqual(game.botFailures, {});
    if (timeoutRule === 'remaining') {
      assert.ok(game.timeoutScores[0] > game.timeoutScores[1]);
      assert.deepEqual(game.ranks, [1, 2]);
      assert.equal(game.winnerTeam, 1);
    } else {
      assert.deepEqual(game.timeoutScores, [0, 0]);
      assert.deepEqual(game.ranks, [1, 1]);
      assert.equal(game.winnerTeam, null);
    }
    console.log('原生录像判定通过', arena.id, gameMode, timeoutRule, game.timeoutScores, '判定帧', game.tick);
  }
} finally {
  await server.close();
}
