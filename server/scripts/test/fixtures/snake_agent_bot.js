import { ISnakeGameBot } from './iSnakeGameBot.js';

/** 按引擎坐标系排列的方向和单位位移。 */
const STEPS = [
  { direction: 0, dx: 0, dy: 1 },
  { direction: 1, dx: 1, dy: 0 },
  { direction: 2, dx: 0, dy: -1 },
  { direction: 3, dx: -1, dy: 0 },
];

/** 离线集成测试的固定候选，供两个框架提交相同源码。 */
export default class SnakeAgentBot extends ISnakeGameBot {
  /** 广度优先寻找豆子，无路径时向附近可通行的格子移动。 */
  getDirection() {
    const { players, beans, width, height } = this.output;
    const me = players[this.playerNumber - 1];
    const head = me.position;
    const occupied = new Set(me.segments.slice(1).map(({ x, y }) => `${x},${y}`));
    const queue = [{ x: head.x, y: head.y, first: null }];
    const visited = new Set([`${head.x},${head.y}`]);
    let best = null;
    let bestDistance = Infinity;
    const targets = new Set(beans.map(({ x, y }) => `${x},${y}`));

    for (let index = 0; index < queue.length; index += 1) {
      const node = queue[index];
      if (targets.has(`${node.x},${node.y}`)) {
        best = node.first;
        break;
      }
      for (const step of STEPS) {
        if (node.first === null && step.direction === (me.direction + 2) % 4) continue;
        const x = node.x + step.dx;
        const y = node.y + step.dy;
        const key = `${x},${y}`;
        if (x < 0 || x >= width || y < 0 || y >= height || occupied.has(key) || visited.has(key)) continue;
        visited.add(key);
        queue.push({ x, y, first: node.first ?? step.direction });
      }
    }

    if (best !== null) return best;
    for (const step of STEPS) {
      if (step.direction === (me.direction + 2) % 4) continue;
      const x = head.x + step.dx;
      const y = head.y + step.dy;
      if (x < 0 || x >= width || y < 0 || y >= height || occupied.has(`${x},${y}`)) continue;
      const distance = beans.reduce((min, bean) => Math.min(min, Math.abs(bean.x - x) + Math.abs(bean.y - y)), Infinity);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = step.direction;
      }
    }
    return best ?? me.direction;
  }
}
