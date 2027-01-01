import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lookupRa2Units } from '../features/agent_lab/ra2_unit_facts.js';
import { searchRa2Knowledge } from '../features/agent_lab/ra2_knowledge.js';
import { aggregateStats } from '../../resources/scripts/common/games/ra2/ra2_stats.js';

test('显式启用 YR 时从尤里复仇包提取白名单单位公开数值', async t => {
  const installedRoot = await mkdtemp(join(tmpdir(), 'ra2-yr-facts-'));
  t.after(() => rm(installedRoot, { recursive: true, force: true }));
  const write = async (name: string, data: object) => {
    const dir = join(installedRoot, 'node_modules', '@ra2remake', name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'simulation.json'), JSON.stringify(data));
  };
  await write('ra2', { definitions: { units: {}, products: {} } });
  await write('yr', { patches: ['ytnk', 'disk', 'yarefn'].flatMap(id => [
    { op: 'add', path: ['units', id], value: { hp: 300, cost: 600, sight: 4, armor: 'light', script: 'private' } },
    { op: 'add', path: ['products', id], value: { tech: 1, power: 0, requires: [], countries: [], excluded: [], faction: 'yuri' } },
  ]) });
  assert.equal((await lookupRa2Units(installedRoot, '奴隶矿场', true))[0]?.id, 'yarefn');
  assert.deepEqual(await lookupRa2Units(installedRoot, 'ytnk'), []);
  const [gatling] = await lookupRa2Units(installedRoot, 'ytnk', true);
  const [disk] = await lookupRa2Units(installedRoot, 'disk', true);
  assert.equal(gatling?.id, 'ytnk');
  assert.match(gatling?.text ?? '', /费用\d+，耐久\d+/u);
  assert.match(gatling?.text ?? '', /阵营尤里/u);
  assert.equal(disk?.id, 'disk');
  assert.match(disk?.text ?? '', /费用\d+，耐久\d+/u);
  assert.doesNotMatch(JSON.stringify([gatling, disk]), /simulation\.json|script|behavior|patches/iu);
});

test('尤里阵营与 YR 运行时的检索说明清楚区分规则包和当前模式', () => {
  const faction = searchRa2Knowledge('尤里阵营生产链').entries[0];
  const runtime = searchRa2Knowledge('YR 运行时公开单位资料').entries[0];
  assert.equal(faction?.id, 'faction_yuri');
  assert.match(faction?.text ?? '', /yapowr.*yabrck.*yaweap/u);
  assert.equal(runtime?.id, 'yr_runtime_support');
  assert.match(runtime?.text ?? '', /未安装 YR 包时继续使用基础 RA2 资料/u);
});

test('三队局按赢家结果判负，两队局仅有每队一个有效席位时仍判平', () => {
  const threeTeams = aggregateStats([{
    players: [0, -1, 1, -1, 2, -1], teams: [1, 1, 2, 2, 3, 3], winnerTeam: 1,
    ranks: [1, 1, 2, 2, 2, 2], stats: Array.from({ length: 6 }, () => ({ kills: 0, losses: 0 })),
  }], 3);
  assert.deepEqual(threeTeams.map(({ wins, losses, draws }) => [wins, losses, draws]), [[1, 0, 0], [0, 1, 0], [0, 1, 0]]);

  const twoTeams = aggregateStats([{
    players: [0, -1, 1, -1], teams: [1, 1, 2, 2], winnerTeam: null,
    ranks: [1, 1, 1, 1], stats: Array.from({ length: 4 }, () => ({ kills: 0, losses: 0 })),
  }], 2);
  assert.deepEqual(twoTeams.map(({ wins, losses, draws }) => [wins, losses, draws]), [[0, 0, 1], [0, 0, 1]]);
});
