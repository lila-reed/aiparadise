import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadRa2Kit, playRa2 } from '../features/agent_lab/ra2_connection.mjs';
import { reviewRa2 } from '../features/agent_lab/ra2_replay.mjs';

const root = resolve(process.env.RA2_PACKAGE_ROOT || '.bin/ra2remake');
const load = createRequire(join(root, 'package.json'));
const { startServer } = await import(pathToFileURL(load.resolve('@ra2remake/server')).href);
const kit = loadRa2Kit(root);
const settings = { credits: 10000, decisionTicks: 15 };

async function run(server, mapId, mods, countries, withStats = false) {
  const options = {
    formal: withStats, map: mapId, mods, seed: 1801, settings, maxTicks: withStats ? 751 : 18,
    seats: countries.map((country, index) => ({ country, position: index, team: index + 1 })),
  };
  const controllers = countries.map(() => ({ decide: () => withStats ? { build: ['yapowr', 'gapowr'] } : {} }));
  const stats = [];
  const live = await playRa2(kit, Number(new URL(server.url).port), options, controllers, AbortSignal.timeout(60000),
    undefined, undefined, value => stats.push(value));
  assert.ok(live.recording);
  const { summary } = reviewRa2(kit, live, options);
  assert.equal(summary.map, mapId);
  if (withStats) {
    assert.ok(stats.some(row => row.player === 1 && row.structures > 0 && row.units === 0));
    for (const row of stats) assert.ok(summary.stats[row.player - 1].structures >= row.structures);
    console.log('尤里实时统计', stats.filter(row => row.player === 1).at(-1));
  } else assert.equal(stats.length, 0);
  return summary;
}

const server = await startServer({ root, host: '127.0.0.1', port: 0, database: ':memory:', workers: 1 });
try {
  const discovery = await (await import('../features/agent_lab/ra2_connection.mjs')).discoverRa2(
    kit, Number(new URL(server.url).port),
  );
  assert.ok(discovery.mods.some(mod => mod.id === 'ww:yr'));
  assert.ok(discovery.mods.some(mod => mod.id === 'ww:community-maps'));
  const yrMap = discovery.maps.find(map => map.id === 'xdeadman');
  assert.ok(yrMap?.requiredMods?.includes('ww:yr'));
  const yr = await run(server, yrMap.id, ['ww:yr'], ['yuricountry', 'americans'], true);
  assert.ok(yr.tick > 0);
  const oldMap = discovery.maps.find(map => map.id === 'xmp25du' && !map.requiredMods?.length);
  assert.ok(oldMap, 'legacy RA2 map ID was not preserved');
  const legacyMapCount = discovery.maps.filter(map => kit.maps.get(map.id)?.mapMod === 'ra2').length;
  assert.equal(legacyMapCount, 62, 'legacy base-rule map set changed');
  const other = await run(server, oldMap.id, ['ww:community-maps'], ['americans', 'russians']);
  assert.ok(other.tick > 0);
  const bonus = await run(server, oldMap.id, ['demo:subsidy'], ['americans', 'russians']);
  assert.ok(bonus.mods.includes('demo:subsidy'));
  const nativeYr = discovery.maps.find(m => kit.maps.get(m.id).sourcePack === 'ww:yr');
  assert.ok(nativeYr.requiredMods.includes('ww:yr'));
  assert.ok((await run(server, nativeYr.id, ['ww:yr'], ['yuricountry', 'americans'])).tick > 0);
  const cupMap = discovery.maps.find(map => map.id === 'doubletrouble');
  assert.ok(cupMap && !cupMap.requiredMods?.includes('ww:yr'), 'fixed cup map must keep its legacy no-YR setup');
  const cup = await run(server, cupMap.id, [], ['americans', 'russians']);
  assert.ok(cup.tick > 0);
  console.log('YR、额外兼容 MOD、62 张旧 RA2 地图和固定杯赛地图实测通过',
    `${yr.map}@${yr.tick}`, `${other.map}@${other.tick}`, `${cup.map}@${cup.tick}`);
} finally {
  await server.close();
}
