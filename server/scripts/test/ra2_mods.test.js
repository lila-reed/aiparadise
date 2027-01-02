import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { packMaps } from '../../resources/scripts/common/games/ra2/ra2_modes.js';
import { createRa2Catalog, resolveRa2Mods } from '../features/agent_lab/ra2_mods.mjs';

const dirs = [];
async function makePackage(name, mod, entries) {
  const dir = await mkdtemp(join(tmpdir(), 'ap-ra2-mods-'));
  dirs.push(dir);
  await mkdir(join(dir, 'maps'), { recursive: true });
  if (entries) await writeFile(join(dir, 'maps', 'index.json'), JSON.stringify(entries));
  return { name, dir, mod };
}
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

test('catalog preserves unique legacy map IDs and makes duplicate names unique', async () => {
  const ra2 = await makePackage('@ra2remake/official-maps', { id: 'ww:official-maps', version: '1' }, [
    { name: 'arena', hash: 'a'.repeat(64), players: 4, mapMod: 'ra2' },
    { name: 'same', hash: 'b'.repeat(64), players: 4, mapMod: 'ra2' },
  ]);
  const yr = await makePackage('@ra2remake/yr-maps', { id: 'ww:yr-maps', version: '2' }, [
    { name: 'same', hash: 'c'.repeat(64), players: 4, mapMod: 'yr' },
  ]);
  const catalog = createRa2Catalog(new Map([[ra2.name, ra2], [yr.name, yr]]), {
    maps: ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)],
    mods: [{ id: 'ww:official-maps', version: '1' }, { id: 'ww:yr-maps', version: '2' }, { id: 'ww:yr', version: '2' }],
  });
  assert.equal(catalog.maps.has('arena'), true);
  assert.equal(catalog.maps.has('same'), false);
  assert.equal(catalog.maps.size, 3);
  assert.deepEqual(catalog.maps.get('same:ww-official-maps').requiredMods, []);
  assert.deepEqual(catalog.maps.get('same:ww-yr-maps').requiredMods, ['ww:yr']);
});

test('resolves selected MOD dependency closure and map requirements', async () => {
  const catalog = { mods: new Map([
    ['ww:mechanics', { id: 'ww:mechanics', version: '1', requires: {} }],
    ['ww:ra2', { id: 'ww:ra2', version: '1', requires: {} }],
    ['lab:bots', { id: 'lab:bots', version: '1', requires: {} }],
    ['ww:yr-mechanics', { id: 'ww:yr-mechanics', version: '1', requires: {} }],
    ['ww:yr', { id: 'ww:yr', version: '1', requires: { 'ww:ra2': '1', 'ww:yr-mechanics': '1' } }],
    ['custom:future', { id: 'custom:future', version: '1', requires: { 'ww:ra2': '1' } }],
  ]) };
  assert.deepEqual(resolveRa2Mods(catalog, ['ww:yr', 'custom:future'], { requiredMods: [] }), [
    'ww:mechanics', 'ww:ra2', 'lab:bots', 'ww:yr-mechanics', 'ww:yr', 'custom:future',
  ]);
  assert.throws(() => resolveRa2Mods(catalog, ['unknown:mod'], { requiredMods: [] }), /未安装或不支持/);
  assert.throws(() => resolveRa2Mods(catalog, ['ww:yr', 'ww:yr'], { requiredMods: [] }), /MOD 选择无效/);
  catalog.mods.get('custom:future').requires = { 'ww:map': '1', 'ww:yr': '1' };
  assert.deepEqual(resolveRa2Mods(catalog, ['custom:future'], {}).slice(-3), ['ww:yr-mechanics', 'ww:yr', 'custom:future']);
  catalog.mods.get('ww:yr-mechanics').version = '2';
  assert.throws(() => resolveRa2Mods(catalog, ['custom:future'], {}), /缺少匹配/);
  catalog.mods.get('custom:future').requires = { 'custom:future': '1' };
  assert.throws(() => resolveRa2Mods(catalog, ['custom:future'], {}), /依赖循环/);
});

test('社区地图保留来源，切换地图包只显示所选来源且不覆盖官方编号', async () => {
  const packs = ['ww:official-maps', 'ww:community-maps'];
  const mods = packs.map(id => ({ id, version: '1' }));
  const hashes = ['a', 'b', 'c'].map(x => x.repeat(64));
  const stock = await makePackage('stock', mods[0], [
    { name: 'arena', hash: hashes[0], players: 4, mapMod: 'ra2' },
  ]);
  const community = await makePackage('community', mods[1], [
    { name: 'arena', hash: hashes[1], players: 8, mapMod: 'community' },
    { name: '冰天 雪地', hash: hashes[2], players: 6, mapMod: 'community' },
    { name: 'missing', hash: 'd'.repeat(64), players: 6, mapMod: 'community' },
  ]);
  const catalog = createRa2Catalog(new Map([[0, stock], [1, community]]), { mods, maps: hashes });
  const maps = [...catalog.maps.values()];
  assert.deepEqual(packMaps(maps, [packs[0]]).map(m => m.id), ['arena']);
  const extras = packMaps(maps, [packs[1]]);
  assert.equal(extras.length, 2);
  assert.ok(extras.every(m => /^map:[a-f0-9]+$/.test(m.id) && !m.requiredMods.length));
  assert.equal(packMaps(maps, packs).length, 3);
  assert.deepEqual(packMaps(maps, []), []);
  assert.equal(packMaps([{ id: 'legacy' }], []).length, 1);
});
