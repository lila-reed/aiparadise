/** 手动运行。本机隔离包、临时端口和内存库，不使用模型或正式账号。 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import configuration from '../../config/agents/ra2.json' with { type: 'json' };

const require = createRequire(import.meta.url);
require('tsx/cjs');
const { createRa2Runtime, RA2_SERVICE, readRa2Review } = require('../features/agent_lab/ra2_simulation.ts');
const { ra2RulesFor } = require('../features/agent_lab/ra2_configuration.ts');
const root = resolve(process.env.RA2_PACKAGE_ROOT || '.bin/ra2remake');
const load = createRequire(join(root, 'package.json'));
const { startServer } = await import(pathToFileURL(load.resolve('@ra2remake/server')).href);
const server = await startServer({ root, host: '127.0.0.1', port: 0, database: ':memory:', workers: 1 });
try {
  process.env.RA2_PACKAGE_ROOT = root;
  process.env.RA2_SERVER_PORT = new URL(server.url).port;
  const signal = AbortSignal.timeout(180000);
  const discovery = await RA2_SERVICE.availability(signal);
  assert.ok(discovery.available, discovery.message);
  const map = discovery.maps.find(item => item.players >= 8 && !item.requiredMods?.length);
  assert.ok(map, '需要一张有八个出生位的原版地图');
  const source = `export default class Fixture {
    decide(v) { return {build: [v.faction === 'soviet' ? 'napowr' : 'gapowr']}; }
  }`;
  const maps = [map.id];
  const stages = [
    { system: 'ranking', name: '四队混战', teamSize: 2, rounds: 2, placementPoints: [10, 6, 3, 0], advance: 6, maps },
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
  console.log('混战训练与正式赛录像核对通过', map.id, '训练', match.tick, '帧', summary.games.map(g => g.stage + '@' + g.tick));
} finally {
  await server.close();
}
