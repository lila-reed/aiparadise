import { GridPosition } from './dataStructures/gridPosition.js';
import { SnakeDirection } from './dataStructures/snakeDirection.js';

const WALLS_PER_AXIS = 2;
const MAX_HEALTH = 2147483647;

/** 两种页面共用的可编辑规则、合法范围与演示默认值。 */
export const SNAKE_RULE_FIELDS = Object.freeze([
  { key: 'width', id: 'config-width', label: '地图宽度', min: 4, max: 99, initial: 20 },
  { key: 'height', id: 'config-height', label: '地图高度', min: 4, max: 99, initial: 20 },
  { key: 'minimumBeansPerGeneration', id: 'config-min-beans', label: '最少生成豆子', min: 0, max: 100, initial: 1 },
  { key: 'maximumBeansPerGeneration', id: 'config-max-beans', label: '最多生成豆子', min: 0, max: 100, initial: 2 },
  { key: 'beanGenerationIntervalTurns', id: 'config-bean-interval', label: '豆子生成间隔（回合）', min: 0, max: 1000, initial: 5 },
  { key: 'beanGenerationMaxLimit', id: 'config-bean-limit', label: '豆子最大数量', min: 10, max: 1000, initial: 10 },
  { key: 'maximumHealth', id: 'config-maximum-health', label: '最大生命值', min: 1, max: MAX_HEALTH, initial: 100 },
  { key: 'beanHealthRestore', id: 'config-bean-health-restore', label: '吃豆回复生命值', min: 0, max: MAX_HEALTH, initial: 10 },
  { key: 'healthCostPerTurn', id: 'config-health-cost-per-turn', label: '每回合消耗生命值', min: 1, max: MAX_HEALTH, initial: 1 },
]);

/** 返回首个规则错误及对应表单字段。 */
export function findSnakeRuleError(rules, playerCount = 0) {
  for (const { key, label, min, max } of SNAKE_RULE_FIELDS) {
    if (!Number.isSafeInteger(rules[key]) || rules[key] < min || rules[key] > max) {
      return { key, message: `${label}必须是 ${min} 到 ${max} 之间的整数。` };
    }
  }
  if (rules.maximumBeansPerGeneration < rules.minimumBeansPerGeneration) {
    return { key: 'maximumBeansPerGeneration', message: '最多生成豆子不能少于最少生成豆子。' };
  }
  if ((rules.width - WALLS_PER_AXIS) * (rules.height - WALLS_PER_AXIS) < playerCount) {
    return { key: 'width', message: '棋盘内部空间不足，无法放置所有玩家。' };
  }
  return null;
}

/** 在棋盘内部均匀摆放各席位，初始方向朝向棋盘中心。 */
export function createSnakeSeats(width, height, playerCount) {
  const innerWidth = width - WALLS_PER_AXIS;
  const innerHeight = height - WALLS_PER_AXIS;
  let columns = Math.min(innerWidth, Math.ceil(Math.sqrt(playerCount)));
  let rows = Math.ceil(playerCount / columns);
  if (rows > innerHeight) {
    rows = innerHeight;
    columns = Math.ceil(playerCount / rows);
  }
  return Array.from({ length: playerCount }, (_, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const x = columns === 1 ? Math.floor(width / 2) : 1 + Math.round(column * (innerWidth - 1) / (columns - 1));
    const y = rows === 1 ? Math.floor(height / 2) : 1 + Math.round(row * (innerHeight - 1) / (rows - 1));
    const distanceX = width / 2 - x;
    const distanceY = height / 2 - y;
    let direction = distanceY >= 0 ? SnakeDirection.up : SnakeDirection.down;
    if (Math.abs(distanceX) > Math.abs(distanceY)) direction = distanceX >= 0 ? SnakeDirection.right : SnakeDirection.left;
    return { position: new GridPosition(x, y), direction };
  });
}
