/** 将赛程种子和局号混合为稳定的无符号整数。 */
function mix(seed, salt) {
  let value = (seed ^ salt) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d) >>> 0;
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

/**
 * 为一个阶段创建地图选择器。按赛程顺序调用，每次调用代表一局。
 * 同一轮或同一系列赛使用同一张地图，使用次数按实际局数累计。
 * @param {{ maps: string[], mapPlan?: string[], balancedMaps?: boolean, rotateMaps?: boolean }} stage 阶段地图配置。
 * @param {number} seed 赛程种子。
 * @returns {(slot: number, gameIndex: number) => string} 从 1 开始的轮号或系列赛编号，以及从 0 开始的全局局号。
 */
export function createRoundMapPicker(stage, seed) {
  const maps = [...new Set(stage.maps)];
  const counts = new Map(maps.map(map => [map, 0]));
  const selected = new Map();
  return (slot, gameIndex) => {
    let map = selected.get(slot);
    if (map === undefined) {
      map = stage.mapPlan?.[slot - 1] || undefined;
      if (!map && stage.rotateMaps && !stage.balancedMaps) map = maps[(slot - 1) % maps.length];
      if (map === undefined) {
        const random = mix(seed >>> 0, Math.imul(gameIndex + 1, 0x9e3779b1) >>> 0);
        if (stage.balancedMaps === true) {
          const minimum = Math.min(...counts.values());
          const candidates = maps.filter(id => counts.get(id) === minimum);
          map = candidates[mix(random, 0xa5a5a5a5) % candidates.length];
        } else {
          map = maps[mix(random, 0xa5a5a5a5) % maps.length];
        }
      }
      selected.set(slot, map);
    }
    counts.set(map, (counts.get(map) ?? 0) + 1);
    return map;
  };
}
