/** 与 ra2remake 基础规则的 modes 定义和中文名称一致。 */
export const RA2_MODES = Object.freeze({
  standard: '作战', duel: '抢地盘', navalwar: '海战', megawealth: '巨富',
  meatgrind: '生死斗', crates: '抢箱子', unholy: '邪恶联盟',
});

/** 基础规则中各模式接受的地图标签。 */
export const RA2_MODE_MAP_TAGS = Object.freeze({
  standard: ['standard'], duel: ['duel'], navalwar: ['navalwar'], megawealth: ['megawealth'],
  meatgrind: ['standard'], crates: ['standard'], unholy: ['standard'],
});

/** 未知扩展模式保留原 ID，便于展示。 */
export function ra2ModeName(mode) {
  return Object.hasOwn(RA2_MODES, mode) ? RA2_MODES[mode] : mode;
}

/** 将游戏地图索引的标签转换为可开局的模式 ID。 */
export function ra2MapModes(entry, definitions = RA2_MODE_MAP_TAGS) {
  const original = Array.isArray(entry.modes) ? entry.modes : entry.oil ? ['megawealth'] : entry.rush ? ['duel'] : ['standard'];
  const tags = new Set([...original, ...(Array.isArray(entry.modeTags) ? entry.modeTags : [])]);
  const fixed = entry.lobby?.fixedMode;
  return Object.entries(definitions).filter(([id, accepted]) => {
    const maps = Array.isArray(accepted) ? accepted : accepted?.maps;
    return (!fixed || id === fixed) && Array.isArray(maps) && maps.some(tag => tags.has(tag));
  }).map(([id]) => id).sort((a, b) => {
    const ai = original.indexOf(a), bi = original.indexOf(b);
    return Number(bi >= 0) - Number(ai >= 0) || ai - bi;
  });
}

// 旧版服务没有来源字段时保留原有地图。规则依赖在选图确认时补齐。
export function packMaps(maps, enabled) {
  return (maps ?? []).filter(map => !map.sourcePack || enabled.includes(map.sourcePack));
}

/** 已发布的地图清单包含归一化模式；旧清单缺失模式时按作战处理。 */
export function ra2AllowsMode(map, mode) {
  return !!map && (Array.isArray(map.modes) ? map.modes : ['standard']).includes(mode);
}

/** 从阶段的地图池选择同一模式，优先作战以兼容既有赛程。 */
export function ra2PoolMode(pool, maps) {
  if (!Array.isArray(pool?.maps) || !pool.maps.length || !Array.isArray(maps)) return undefined;
  const selected = pool.maps.map(id => maps.find(map => map.id === id));
  if (selected.some(map => !map)) return undefined;
  if (pool.gameMode !== undefined && pool.gameMode !== '') {
    return selected.every(map => ra2AllowsMode(map, pool.gameMode)) ? pool.gameMode : undefined;
  }
  const candidates = ['standard', ...(Array.isArray(selected[0].modes) ? selected[0].modes : [])];
  return candidates.find(mode => selected.every(map => ra2AllowsMode(map, mode)));
}

/** 返回可直接展示的阶段模式校验错误。 */
export function ra2ModeError(pool, maps) {
  if (!Array.isArray(pool?.maps) || !pool.maps.length) return '请至少选择一张地图';
  if (pool.gameMode !== undefined && (typeof pool.gameMode !== 'string' || !pool.gameMode)) return '游戏模式无效';
  return ra2PoolMode(pool, maps) ? null : '所选地图没有共同支持的游戏模式';
}
