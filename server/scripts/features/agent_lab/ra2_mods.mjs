import { readFileSync } from 'node:fs';
import { RA2_CUP_MAP } from '../../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { ra2MapModes } from '../../../resources/scripts/common/games/ra2/ra2_modes.js';

const CUP_MAP_HASH = 'bfeae37bb9a58697b53418b861c2f4e804d5c2134ee35b99db620c2ca3cd0dd1';

const REQUIRED_MODS = ['ww:mechanics', 'ww:ra2', 'lab:bots'];

/** 与游戏相同的声明优先级。MOD 的内容 ID 可以不同于目录和 npm 包名称。 */
export function createRa2Catalog(packages, content) {
  const mods = new Map(content.mods.map(({ id, version }) => [id, { id, version, requires: {} }]));
  const mapRows = [];
  const hashes = new Set(content.maps);
  let modeDefinitions;
  for (const pkg of packages.values()) {
    let manifest = pkg.mod;
    for (const file of ['simulation.json', 'mod.json']) {
      try { manifest = JSON.parse(readFileSync(pkg.dir + '/' + file, 'utf8')); break; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    if (manifest && mods.has(manifest.id)) mods.get(manifest.id).requires = manifest.requires ?? {};
    // 模式由基础规则包声明，标签与模式 ID 并非一一对应。
    if (manifest?.id === 'ww:ra2' && manifest.definitions?.modes) modeDefinitions = manifest.definitions.modes;
    const indexPath = `${pkg.dir}/maps/index.json`;
    let entries;
    try { entries = JSON.parse(readFileSync(indexPath, 'utf8')); } catch { continue; }
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!entry || typeof entry.name !== 'string' || typeof entry.hash !== 'string'
        || !Number.isInteger(entry.players) || entry.players < 2 || entry.lobby
        || !hashes.has(entry.hash)) continue;
      // 固定杯赛已校验出生位和地图摘要，其他扩展不能占用它的 ID。
      if (entry.name === RA2_CUP_MAP && (entry.hash !== CUP_MAP_HASH || entry.players !== 4)) continue;
      const edition = entry.mapMod === 'community' ? 'ra2' : entry.mapMod;
      const sourcePack = entry.sourcePack ?? manifest?.id;
      if (edition !== 'ra2' && edition !== 'yr' && !mods.has(edition)) continue;
      if (!sourcePack) continue;
      const requiredMods = new Set(Array.isArray(entry.requiredMods)
        ? entry.requiredMods.filter(id => typeof id === 'string') : []);
      if (edition === 'yr' && !(entry.name === RA2_CUP_MAP && entry.hash === CUP_MAP_HASH)) requiredMods.add('ww:yr');
      if (edition !== 'ra2' && edition !== 'yr' && edition !== sourcePack) requiredMods.add(edition);
      for (const id of [...requiredMods]) {
        if (REQUIRED_MODS.includes(id) || (id === sourcePack && id !== 'ww:yr')) requiredMods.delete(id);
      }
      mapRows.push({ ...entry, sourcePack, requiredMods: [...requiredMods] });
    }
  }
  const nameCounts = new Map();
  for (const row of mapRows) if (row.mapMod !== 'community') nameCounts.set(row.name, (nameCounts.get(row.name) ?? 0) + 1);
  const maps = new Map();
  for (const row of mapRows) {
    // 社区地图的名称可能含中文、空格或重名，用稳定的短编号，保留原有官方地图编号。
    let id = row.name;
    if (!/^[a-zA-Z0-9_:.-]{1,160}$/.test(id) || row.mapMod === 'community') {
      id = 'map:' + row.hash.slice(0, 24);
    } else if (row.name !== RA2_CUP_MAP && nameCounts.get(row.name) > 1) {
      id = `${row.name}:${row.sourcePack.replace(/[^a-zA-Z0-9_.-]/g, '-')}`;
      if (maps.has(id)) id += `:${row.hash.slice(0, 8)}`;
    }
    maps.set(id, { ...row, id, modes: ra2MapModes(row, modeDefinitions) });
  }
  return { mods, maps };
}

/** 由受信任的本机清单补齐依赖，地图与场景是游戏在开局时提供的虚拟包。 */
export function resolveRa2Mods(catalog, selected, map) {
  if (!Array.isArray(selected) || selected.some(id => typeof id !== 'string') || new Set(selected).size !== selected.length) {
    throw new Error('MOD 选择无效');
  }
  const enabled = new Set(REQUIRED_MODS);
  const visiting = new Set();
  function add(id) {
    if (enabled.has(id)) return;
    const mod = catalog.mods.get(id);
    if (!mod) throw new Error('未安装或不支持 MOD ' + id);
    if (visiting.has(id)) throw new Error('MOD 依赖循环 ' + id);
    visiting.add(id);
    for (const [dependency, version] of Object.entries(mod.requires)) {
      if (dependency === 'ww:map' || dependency === 'ww:scenario') continue;
      if (catalog.mods.get(dependency)?.version !== version) throw new Error('缺少匹配的 MOD 依赖 ' + dependency);
      add(dependency);
    }
    visiting.delete(id);
    enabled.add(id);
  }
  for (const id of selected) add(id);
  for (const id of map.requiredMods ?? []) add(id);
  if (map.sourcePack) add(map.sourcePack);
  return [...enabled];
}

export { REQUIRED_MODS };
