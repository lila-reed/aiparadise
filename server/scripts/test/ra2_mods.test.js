import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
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
