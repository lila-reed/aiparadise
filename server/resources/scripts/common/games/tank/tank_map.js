import { TANK_FIELD, TANK_MAX_SEATS } from './tank_protocol.js';

/** 按座位数量将出生点等角度排布在场地中心周围。 */
export function getSpawnPoints(count) {
  const start = count === 2 ? 0 : -Math.PI / 2;
  return Array.from({ length: count }, (_, id) => {
    const angle = start + (Math.PI * 2 * id) / count;
    return {
      x: TANK_FIELD.width / 2 + Math.cos(angle) * 390,
      y: TANK_FIELD.height / 2 + Math.sin(angle) * 200,
    };
  });
}

/** 同一张要塞图应适用任何阵型。保留所有可能的出生位置和横向主通道。 */
const RESERVED = Array.from({ length: TANK_MAX_SEATS - 1 }, (_, i) => getSpawnPoints(i + 2)).flat();

/** 每个格位选取一道掩体并绕中心旋转复制，格位间至少留一车宽。 */
function createFort(seed) {
  const walls = [];
  let value = seed >>> 0;
  function pick(limit) {
    value = (Math.imul(1664525, value) + 1013904223) >>> 0;
    return Math.floor(value / 0x100000000 * limit);
  }
  const sizes = [[104, 28], [56, 56], [32, 76], [76, 44]];
  for (const cx of [200, 356]) {
    for (const cy of [96, 224, 352, 480]) {
      const [w, h] = sizes[pick(sizes.length)];
      const x = cx + pick(13) - 6 - w / 2;
      const y = cy + pick(13) - 6 - h / 2;
      const pair = [{ x, y, w, h }, { x: TANK_FIELD.width - x - w, y: TANK_FIELD.height - y - h, w, h }];
      if (pair.some(wall => RESERVED.some(point => {
        const dx = Math.max(0, wall.x - point.x, point.x - wall.x - w);
        const dy = Math.max(0, wall.y - point.y, point.y - wall.y - h);
        return dx * dx + dy * dy < 40 * 40;
      }))) continue;
      walls.push(...pair);
    }
  }
  const w = pick(2) ? 34 : 58;
  const h = w === 34 ? 72 : 38;
  const y = 160 + pick(26);
  const x = (TANK_FIELD.width - w) / 2;
  walls.push({ x, y, w, h }, { x, y: TANK_FIELD.height - y - h, w, h });
  return walls;
}

/** 生成固定风格并随种子轻微变化的原创坦克掩体布局。 */
export function createTankWalls(arena, seed) {
  if (arena === 'fort') return createFort(seed);
  const shift = (Math.abs(Math.trunc(Number(seed) || 0)) % 5 - 2) * 6;
  const layouts = {
    depot: [
      { x: 250, y: 182, w: 80, h: 34 }, { x: 630, y: 360, w: 80, h: 34 },
      { x: 250, y: 360, w: 80, h: 34 }, { x: 630, y: 182, w: 80, h: 34 },
      { x: 430 + shift, y: 156, w: 100, h: 36 }, { x: 430 - shift, y: 384, w: 100, h: 36 },
      { x: 350, y: 260, w: 70, h: 56 }, { x: 540, y: 260, w: 70, h: 56 },
      { x: 144, y: 320, w: 70, h: 34 }, { x: 746, y: 222, w: 70, h: 34 },
    ],
    canal: [
      { x: 168, y: 116, w: 26, h: 138 }, { x: 168, y: 322, w: 26, h: 138 },
      { x: 766, y: 116, w: 26, h: 138 }, { x: 766, y: 322, w: 26, h: 138 },
      { x: 300, y: 96 + shift, w: 30, h: 132 }, { x: 630, y: 348 - shift, w: 30, h: 132 },
      { x: 300, y: 348 - shift, w: 30, h: 132 }, { x: 630, y: 96 + shift, w: 30, h: 132 },
      { x: 430, y: 192, w: 100, h: 26 }, { x: 430, y: 358, w: 100, h: 26 },
    ],
    maze: [
      { x: 180, y: 114, w: 30, h: 180 }, { x: 180, y: 360, w: 30, h: 102 },
      { x: 750, y: 114, w: 30, h: 102 }, { x: 750, y: 282, w: 30, h: 180 },
      { x: 350, y: 96, w: 28, h: 152 }, { x: 582, y: 328, w: 28, h: 152 },
      { x: 350, y: 328, w: 28, h: 152 }, { x: 582, y: 96, w: 28, h: 152 },
      { x: 430 + shift, y: 248, w: 100, h: 28 }, { x: 102, y: 100, w: 96, h: 28 },
      { x: 762, y: 448, w: 96, h: 28 },
    ],
  };
  const source = layouts[arena];
  if (!source) throw new RangeError("未知坦克地图。");
  return source;
}
