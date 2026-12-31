/**
 * 俯视坦克大战的确定性基准 Bot，每个实例只服务一辆坦克。
 * 决策只读取隔离视图，不保存对局状态，也不使用随机数。
 */
export default class TankBot {
  /** 生成供下一决策间隔使用的控制量。 */
  decide(view) {
    const self = view?.self;
    if (!self?.alive) return { turn: 0, throttle: 0, fire: false, use: false };

    const enemies = (view.tanks || []).filter((tank) => tank.alive && tank.team !== self.team);
    const target = nearest(self, enemies);
    const pickup = bestPickup(self, view.pickups || [], view.walls || []);
    let goal = target ? { x: target.x, y: target.y } : null;
    let goalIsPickup = false;

    if (pickup && (!goal || distance(self, pickup) < distance(self, goal) * 0.72 + 70)) {
      goal = pickup;
      goalIsPickup = true;
    }

    if (!goal) {
      return { turn: 0, throttle: 0.5, fire: false, use: powerReady(self) };
    }

    const walls = view.walls || [];
    const waypoint = chooseWaypoint(self, goal, walls, view.rules?.radius || 15);
    const desiredAngle = Math.atan2(waypoint.y - self.y, waypoint.x - self.x);
    const angleError = wrapAngle(desiredAngle - self.angle);
    const danger = projectileDanger(self, view.bullets || [], self.id);
    let turn = clamp(angleError / 0.72, -1, 1);
    let throttle = Math.abs(angleError) > 1.95 ? -0.42 : (Math.abs(angleError) > 1.15 ? 0.35 : 1);

    if (danger.level > 0) {
      // 避开最近的预计弹道，同时尽量保持前进。
      const dodgeAngle = Math.atan2(self.y - danger.y, self.x - danger.x);
      const dodgeError = wrapAngle(dodgeAngle - self.angle);
      turn = clamp(turn * 0.58 + Math.sign(dodgeError || 1) * 0.5, -1, 1);
      throttle = Math.max(throttle, 0.78);
    }

    const aligned = target && Math.abs(wrapAngle(Math.atan2(target.y - self.y, target.x - self.x) - self.angle)) < 0.19;
    const teammateInLane = target && (view.tanks || []).some((tank) =>
      tank.alive && tank.team === self.team && tank.id !== self.id &&
      segmentDistance(tank.x, tank.y, self.x, self.y, target.x, target.y) < (view.rules?.radius || 15) + 8 &&
      distance(self, tank) < distance(self, target));
    const targetVisible = target && !lineBlocked(self, target, walls, view.rules?.radius || 15);
    const firingPhase = (self.id % 6) * 4;
    const staggerReady = view.tick % 24 >= firingPhase && view.tick % 24 < firingPhase + 4;
    const fire = Boolean(!goalIsPickup && target && target.spawnShieldTicks <= 0 && targetVisible && aligned && !teammateInLane && staggerReady && self.ammo > 0 && self.cooldown <= 0);

    let use = false;
    if (powerReady(self)) {
      use = self.power === 'shield' || Boolean(target && targetVisible && self.ammo > 0 && distance(self, target) < 440);
    }
    return { turn, throttle, fire, use };
  }
}

function powerReady(self) {
  return Boolean(self.power && (self.powerTicks || 0) <= 0);
}

function nearest(origin, values) {
  let selected = null;
  let best = Infinity;
  for (const value of values) {
    const score = distance(origin, value) - Math.min(80, (value.kills || 0) * 4);
    if (score < best) { best = score; selected = value; }
  }
  return selected;
}

function bestPickup(self, pickups, walls) {
  let selected = null;
  let best = Infinity;
  for (const pickup of pickups) {
    const d = distance(self, pickup);
    const useful = pickup.type === 'shield' ? !self.shield : !self.power || self.powerTicks < 45;
    if (!useful || d > 330 || lineBlocked(self, pickup, walls, 0)) continue;
    const score = d + (pickup.type === 'shield' ? -24 : -8);
    if (score < best) { best = score; selected = pickup; }
  }
  return selected;
}

function chooseWaypoint(self, goal, walls, radius) {
  if (!lineBlocked(self, goal, walls, radius + 2)) return goal;
  const escape = wallEscapePoint(self, walls, radius);
  if (escape) return escape;
  // 只有直线路径被挡时，才建立小型可见性图，按最短折线路径绕过多墙。
  const pad = radius + 10;
  const nodes = [{ x: self.x, y: self.y }, { x: goal.x, y: goal.y }];
  for (const wall of walls) {
    const corners = [
      { x: wall.x - pad, y: wall.y - pad }, { x: wall.x + wall.w + pad, y: wall.y - pad },
      { x: wall.x - pad, y: wall.y + wall.h + pad }, { x: wall.x + wall.w + pad, y: wall.y + wall.h + pad },
    ];
    for (const point of corners) {
      if (point.x < radius || point.x > 960 - radius || point.y < radius || point.y > 576 - radius) continue;
      if (walls.some((other) => point.x > other.x - pad && point.x < other.x + other.w + pad && point.y > other.y - pad && point.y < other.y + other.h + pad)) continue;
      if (!nodes.some((node) => distance(node, point) < 0.5)) nodes.push(point);
    }
  }

  const costs = nodes.map(() => Infinity);
  const previous = nodes.map(() => -1);
  const visited = nodes.map(() => false);
  costs[0] = 0;
  for (let count = 0; count < nodes.length; count++) {
    let current = -1;
    for (let i = 0; i < nodes.length; i++) if (!visited[i] && (current < 0 || costs[i] < costs[current])) current = i;
    if (current < 0 || !Number.isFinite(costs[current])) break;
    if (current === 1) break;
    visited[current] = true;
    for (let next = 1; next < nodes.length; next++) {
      if (visited[next] || next === current || lineBlocked(nodes[current], nodes[next], walls, radius + 2)) continue;
      const cost = costs[current] + distance(nodes[current], nodes[next]);
      if (cost < costs[next]) { costs[next] = cost; previous[next] = current; }
    }
  }
  if (!Number.isFinite(costs[1])) return goal;
  let next = 1;
  while (previous[next] > 0) next = previous[next];
  return nodes[next];
}

function wallEscapePoint(self, walls, radius) {
  let best = null;
  let bestDistance = Infinity;
  for (const wall of walls) {
    const closestX = clamp(self.x, wall.x, wall.x + wall.w);
    const closestY = clamp(self.y, wall.y, wall.y + wall.h);
    const awayX = self.x - closestX;
    const awayY = self.y - closestY;
    const distanceFromWall = Math.hypot(awayX, awayY);
    if (distanceFromWall < 1 || distanceFromWall > radius + 12 || distanceFromWall >= bestDistance) continue;
    const reach = radius + 13;
    const point = {
      x: closestX + (awayX / distanceFromWall) * reach,
      y: closestY + (awayY / distanceFromWall) * reach,
    };
    if (!lineBlocked(self, point, walls, radius)) {
      best = point;
      bestDistance = distanceFromWall;
    }
  }
  return best;
}

function lineBlocked(a, b, walls, pad) {
  for (const wall of walls) {
    const left = wall.x - pad;
    const top = wall.y - pad;
    const right = wall.x + wall.w + pad;
    const bottom = wall.y + wall.h + pad;
    if (!segmentIntersectsRect(a.x, a.y, b.x, b.y, left, top, right, bottom)) continue;
    if (insideRect(a.x, a.y, left, top, right, bottom) && !insideRect(b.x, b.y, left, top, right, bottom)) {
      // 坦克贴近墙边时先允许沿远离墙面的方向脱离安全缓冲区，避免路径图卡在起点。
      const closestX = clamp(a.x, wall.x, wall.x + wall.w);
      const closestY = clamp(a.y, wall.y, wall.y + wall.h);
      const awayX = a.x - closestX;
      const awayY = a.y - closestY;
      const safeRadius = Math.max(0, pad - 2);
      const movingOut = (b.x - a.x) * awayX + (b.y - a.y) * awayY > 0;
      if (awayX * awayX + awayY * awayY >= safeRadius * safeRadius && movingOut) continue;
    }
    return true;
  }
  return false;
}

function insideRect(x, y, left, top, right, bottom) {
  return x >= left && x <= right && y >= top && y <= bottom;
}

function segmentIntersectsRect(x1, y1, x2, y2, left, top, right, bottom) {
  let low = 0;
  let high = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 - left, right - x1, y1 - top, bottom - y1];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-8) { if (q[i] < 0) return false; continue; }
    const t = q[i] / p[i];
    if (p[i] < 0) low = Math.max(low, t); else high = Math.min(high, t);
    if (low > high) return false;
  }
  return true;
}

function projectileDanger(self, bullets, selfId) {
  let danger = { level: 0, x: self.x, y: self.y, score: Infinity };
  for (const bullet of bullets) {
    // 未反弹的自方炮弹沿枪口方向离开，反弹后则可能返回伤及自己。
    if (bullet.owner === selfId && bullet.bounces === 0) continue;
    const speedSquared = bullet.vx * bullet.vx + bullet.vy * bullet.vy;
    if (speedSquared < 1) continue;
    const t = clamp(((self.x - bullet.x) * bullet.vx + (self.y - bullet.y) * bullet.vy) / speedSquared, 0, 0.9);
    const x = bullet.x + bullet.vx * t;
    const y = bullet.y + bullet.vy * t;
    const miss = Math.hypot(self.x - x, self.y - y);
    const score = miss + t * 100;
    if (miss < 62 && score < danger.score) danger = { level: miss < 38 ? 2 : 1, x, y, score };
  }
  return danger;
}

function segmentDistance(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = dx * dx + dy * dy;
  const t = length ? clamp(((px - x1) * dx + (py - y1) * dy) / length, 0, 1) : 0;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
function clamp(value, low, high) { return Math.max(low, Math.min(high, value)); }
function wrapAngle(angle) { while (angle > Math.PI) angle -= Math.PI * 2; while (angle < -Math.PI) angle += Math.PI * 2; return angle; }
