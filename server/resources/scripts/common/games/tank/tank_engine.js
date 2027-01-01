"use strict";

import { createTankWalls, getSpawnPoints } from "./tank_map.js";
import { TANK_ARENAS, TANK_FIELD, TANK_MAX_SEATS } from "./tank_protocol.js";

/** 俯视坦克的公共物理参数；速度单位为像素/秒，计时单位为 tick。 */
export const TANK_RULES = Object.freeze({
  ...TANK_FIELD,
  tickRate: 30,
  decisionTicks: 3,
  maxTicks: 2700,
  radius: 15,
  moveSpeed: 150,
  reverseSpeed: 90,
  turnSpeed: 2.8,
  shellSpeed: 300,
  cooldown: 18,
  maxAmmo: 5,
  ammoRegenTicks: 90,
  bulletRadius: 4,
  bulletBounces: 2,
  bulletLife: 150,
  spawnShieldTicks: 45,
  pickupLife: 900,
  pickupInterval: 180,
  maxPickups: 3,
  powerTicks: 240,
});

const ARENA_NAMES = Object.keys(TANK_ARENAS);
const PICKUP_TYPES = ["shield", "spread", "rapid"];


/** 使用状态内随机数生成器，避免依赖宿主运行时。 */
function nextRandom(state) {
  let value = state.randomState >>> 0;
  value ^= value << 13;
  value ^= value >>> 17;
  value ^= value << 5;
  state.randomState = value >>> 0 || 0x9e3779b9;
  return state.randomState / 0x100000000;
}

/** 创建包含 2 至 6 个座位的可序列化对局状态。 */
export function createTankGame({ seed = 1, teams, maxTicks = TANK_RULES.maxTicks, arena } = {}) {
  if (!Array.isArray(teams) || teams.length < 2 || teams.length > TANK_MAX_SEATS
    || teams.some((team) => !Number.isSafeInteger(team) || team < 0 || team >= TANK_MAX_SEATS)
    || new Set(teams).size < 2) {
    throw new TypeError("teams 必须包含 2 至 6 个座位和至少两个阵营，队号范围为 0 至 5。");
  }
  if (!Number.isSafeInteger(maxTicks) || maxTicks < 1 || maxTicks > TANK_RULES.maxTicks) {
    throw new RangeError("maxTicks 超出单局允许帧数。");
  }
  const normalizedSeed = Number.isFinite(seed) ? seed >>> 0 : 1;
  const chosenArena = arena ?? ARENA_NAMES[normalizedSeed % ARENA_NAMES.length];
  if (!ARENA_NAMES.includes(chosenArena)) throw new RangeError("arena 必须是 depot、canal 或 maze。");
  const spawnPoints = getSpawnPoints(teams.length);
  const state = {
    tick: 0,
    seed: normalizedSeed,
    randomState: normalizedSeed || 0x6d2b79f5,
    arena: chosenArena,
    maxTicks,
    tanks: teams.map((team, id) => ({
      id,
      team,
      x: spawnPoints[id].x,
      y: spawnPoints[id].y,
      angle: Math.atan2(TANK_RULES.height / 2 - spawnPoints[id].y, TANK_RULES.width / 2 - spawnPoints[id].x),
      alive: true,
      ammo: TANK_RULES.maxAmmo,
      cooldown: 0,
      ammoTicks: 0,
      shield: false,
      power: null,
      powerTicks: 0,
      kills: 0,
      deaths: 0,
      // 赛后复盘用的物理事件，不进入 Bot 的视图，也不影响输入录像。
      shots: 0,
      firstShot: null,
      fatalHit: null,
      spawnShieldTicks: TANK_RULES.spawnShieldTicks,
      forfeited: false,
    })),
    bullets: [],
    pickups: [],
    walls: createTankWalls(chosenArena, normalizedSeed),
    result: /** @type {{winnerTeam: number|null, reason: 'elimination'|'draw'|'timeout', tick: number}|null} */ (null),
    nextBulletId: 0,
    nextPickupId: 0,
  };
  // 开场双方可争夺相同种类的补给，短局也能用上道具。左右各留一条通行带。
  const type = PICKUP_TYPES[normalizedSeed % PICKUP_TYPES.length];
  for (const x of [278, TANK_RULES.width - 278]) {
    state.pickups.push({ id: state.nextPickupId++, x, y: TANK_RULES.height / 2, type, life: TANK_RULES.pickupLife });
  }
  return state;
}

/** 检查圆形是否与实心矩形相交。 */
function circleTouchesWall(x, y, radius, wall) {
  const closestX = Math.max(wall.x, Math.min(x, wall.x + wall.w));
  const closestY = Math.max(wall.y, Math.min(y, wall.y + wall.h));
  const dx = x - closestX;
  const dy = y - closestY;
  return dx * dx + dy * dy < radius * radius;
}

/** 移动坦克并避免车身越界、穿过掩体或与其他坦克重叠。 */
function moveTank(tank, action, state) {
  const turn = action.turn ?? 0;
  tank.angle = (tank.angle + turn * TANK_RULES.turnSpeed / TANK_RULES.tickRate + Math.PI * 2) % (Math.PI * 2);
  const throttle = action.throttle ?? 0;
  const speed = throttle >= 0 ? throttle * TANK_RULES.moveSpeed : throttle * TANK_RULES.reverseSpeed;
  const nextX = Math.max(TANK_RULES.radius, Math.min(TANK_RULES.width - TANK_RULES.radius,
    tank.x + Math.cos(tank.angle) * speed / TANK_RULES.tickRate));
  const nextY = Math.max(TANK_RULES.radius, Math.min(TANK_RULES.height - TANK_RULES.radius,
    tank.y + Math.sin(tank.angle) * speed / TANK_RULES.tickRate));
  const hitsWall = state.walls.some((wall) => circleTouchesWall(nextX, nextY, TANK_RULES.radius, wall));
  const hitsTank = state.tanks.some((other) => other.id !== tank.id && other.alive
    && Math.hypot(other.x - nextX, other.y - nextY) < TANK_RULES.radius * 2);
  if (!hitsWall && !hitsTank) {
    tank.x = nextX;
    tank.y = nextY;
  }
}

/** 向对局加入普通炮弹或三枚散射炮弹。 */
function fireTank(tank, state) {
  const spread = tank.power === "spread" && tank.powerTicks > 0;
  const offsets = spread ? [-0.22, 0, 0.22] : [0];
  const shells = offsets.map((offset) => {
    const angle = tank.angle + offset;
    return {
      angle,
      x: tank.x + Math.cos(angle) * (TANK_RULES.radius + TANK_RULES.bulletRadius + 1),
      y: tank.y + Math.sin(angle) * (TANK_RULES.radius + TANK_RULES.bulletRadius + 1),
    };
  }).filter((shell) => shell.x >= TANK_RULES.bulletRadius
    && shell.x <= TANK_RULES.width - TANK_RULES.bulletRadius
    && shell.y >= TANK_RULES.bulletRadius
    && shell.y <= TANK_RULES.height - TANK_RULES.bulletRadius
    && !state.walls.some((wall) => circleTouchesWall(shell.x, shell.y, TANK_RULES.bulletRadius, wall)));
  if (shells.length === 0) return false;
  // 状态帧序号在本轮末递增。散射计一次，炮口被完全挡住不算开火。
  tank.shots += 1;
  tank.firstShot ??= state.tick + 1;
  for (const shell of shells) {
    state.bullets.push({
      id: state.nextBulletId++,
      x: shell.x,
      y: shell.y,
      vx: Math.cos(shell.angle) * TANK_RULES.shellSpeed,
      vy: Math.sin(shell.angle) * TANK_RULES.shellSpeed,
      owner: tank.id,
      bounces: 0,
      life: TANK_RULES.bulletLife,
    });
  }
  tank.ammo -= 1;
  tank.ammoTicks = 0;
  tank.cooldown = tank.power === "rapid" && tank.powerTicks > 0
    ? Math.ceil(TANK_RULES.cooldown / 2)
    : TANK_RULES.cooldown;
}

/** 处理单枚炮弹与墙壁、场地边缘的反弹，并检测坦克命中。 */
function moveBullets(state, pendingDeaths) {
  const survivors = [];
  const substeps = 3;
  for (const bullet of state.bullets) {
    let removed = false;
    for (let substep = 0; substep < substeps && !removed; substep += 1) {
      const dx = bullet.vx / TANK_RULES.tickRate / substeps;
      const dy = bullet.vy / TANK_RULES.tickRate / substeps;
      const oldX = bullet.x;
      const oldY = bullet.y;
      let nextX = oldX + dx;
      let nextY = oldY + dy;
      let hitX = false;
      let hitY = false;
      let collisionWall = null;
      if (nextX < TANK_RULES.bulletRadius || nextX > TANK_RULES.width - TANK_RULES.bulletRadius) {
        hitX = true;
      }
      if (nextY < TANK_RULES.bulletRadius || nextY > TANK_RULES.height - TANK_RULES.bulletRadius) {
        hitY = true;
      }
      for (const wall of state.walls) {
        if (!circleTouchesWall(nextX, nextY, TANK_RULES.bulletRadius, wall)) continue;
        const xOnly = circleTouchesWall(nextX, oldY, TANK_RULES.bulletRadius, wall);
        const yOnly = circleTouchesWall(oldX, nextY, TANK_RULES.bulletRadius, wall);
        collisionWall = wall;
        if (xOnly && !yOnly) hitX = true;
        else if (yOnly && !xOnly) hitY = true;
        else if (Math.abs(dx) >= Math.abs(dy)) hitX = true;
        else hitY = true;
      }
      if (hitX) bullet.vx *= -1;
      if (hitY) bullet.vy *= -1;
      if (hitX || hitY) {
        bullet.bounces += 1;
        if (bullet.bounces > TANK_RULES.bulletBounces) {
          removed = true;
          break;
        }
        nextX = oldX + bullet.vx / TANK_RULES.tickRate / substeps;
        nextY = oldY + bullet.vy / TANK_RULES.tickRate / substeps;
        if (collisionWall && hitX) {
          nextX = dx > 0 ? collisionWall.x - TANK_RULES.bulletRadius - 0.01
            : collisionWall.x + collisionWall.w + TANK_RULES.bulletRadius + 0.01;
        } else if (hitX) {
          nextX = Math.max(TANK_RULES.bulletRadius, Math.min(TANK_RULES.width - TANK_RULES.bulletRadius, nextX));
        }
        if (collisionWall && hitY) {
          nextY = dy > 0 ? collisionWall.y - TANK_RULES.bulletRadius - 0.01
            : collisionWall.y + collisionWall.h + TANK_RULES.bulletRadius + 0.01;
        } else if (hitY) {
          nextY = Math.max(TANK_RULES.bulletRadius, Math.min(TANK_RULES.height - TANK_RULES.bulletRadius, nextY));
        }
      }
      bullet.x = nextX;
      bullet.y = nextY;
      for (const tank of state.tanks) {
        if (!tank.alive || tank.forfeited || pendingDeaths.has(tank.id) || tank.spawnShieldTicks > 0
          || (bullet.owner === tank.id && bullet.bounces === 0)) continue;
        const tx = bullet.x - tank.x;
        const ty = bullet.y - tank.y;
        const reach = TANK_RULES.radius + TANK_RULES.bulletRadius;
        if (tx * tx + ty * ty >= reach * reach) continue;
        if (tank.shield) {
          tank.shield = false;
          tank.power = null;
          tank.powerTicks = 0;
        } else {
          pendingDeaths.add(tank.id);
          tank.fatalHit = { owner: bullet.owner, bounces: bullet.bounces };
          const owner = state.tanks[bullet.owner];
          if (owner && owner.team !== tank.team) owner.kills += 1;
        }
        removed = true;
        break;
      }
    }
    bullet.life -= 1;
    if (!removed && bullet.life > 0) survivors.push(bullet);
  }
  state.bullets = survivors;
}

/** 在未被墙、坦克或已有道具占据的位置生成道具。 */
function spawnPickup(state) {
  const candidates = [];
  for (let y = 82; y <= TANK_RULES.height - 82; y += 82) {
    for (let x = 82; x <= TANK_RULES.width - 82; x += 82) candidates.push({ x, y });
  }
  while (candidates.length) {
    const index = Math.floor(nextRandom(state) * candidates.length);
    const point = candidates[index];
    candidates.splice(index, 1);
    if (state.walls.some((wall) => circleTouchesWall(point.x, point.y, 20, wall))) continue;
    if (state.tanks.some((tank) => tank.alive && Math.hypot(tank.x - point.x, tank.y - point.y) < 72)) continue;
    if (state.pickups.some((pickup) => Math.hypot(pickup.x - point.x, pickup.y - point.y) < 30)) continue;
    state.pickups.push({
      id: state.nextPickupId++,
      x: point.x,
      y: point.y,
      type: PICKUP_TYPES[Math.floor(nextRandom(state) * PICKUP_TYPES.length)],
      life: TANK_RULES.pickupLife,
    });
    return;
  }
}

/** 汇总同一帧的命中和弃权后结算对局结果。 */
function resolveResult(state) {
  const aliveTeams = [...new Set(state.tanks.filter((tank) => tank.alive).map((tank) => tank.team))];
  if (aliveTeams.length <= 1) {
    state.result = { winnerTeam: aliveTeams[0] ?? null, reason: aliveTeams.length ? "elimination" : "draw", tick: state.tick };
    return;
  }
  if (state.tick >= state.maxTicks) {
    const scores = aliveTeams.map((team) => ({
      team,
      alive: state.tanks.filter((tank) => tank.alive && tank.team === team).length,
      kills: state.tanks.filter((tank) => tank.team === team).reduce((sum, tank) => sum + tank.kills, 0),
    }));
    scores.sort((a, b) => b.alive - a.alive || b.kills - a.kills);
    const tied = scores.length > 1 && scores[0].alive === scores[1].alive && scores[0].kills === scores[1].kills;
    state.result = { winnerTeam: tied ? null : scores[0].team, reason: tied ? "draw" : "timeout", tick: state.tick };
  }
}

/** 推进坦克和炮弹一个固定的 1/30 秒物理帧。 */
export function stepTankGame(state, actions = {}) {
  if (state.result) return state;
  const normalized = state.tanks.map((tank) => {
    const raw = actions?.[tank.id];
    const action = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const throttle = Number.isFinite(action.throttle) ? Math.max(-1, Math.min(1, action.throttle)) : 0;
    const turn = Number.isFinite(action.turn) ? Math.max(-1, Math.min(1, action.turn)) : 0;
    return { throttle, turn, fire: action.fire === true, use: action.use === true };
  });
  for (const tank of state.tanks) {
    if (!tank.alive || tank.forfeited) continue;
    if (tank.cooldown > 0) tank.cooldown -= 1;
    if (tank.ammo < TANK_RULES.maxAmmo) {
      tank.ammoTicks += 1;
      if (tank.ammoTicks >= TANK_RULES.ammoRegenTicks) {
        tank.ammo += 1;
        tank.ammoTicks = 0;
      }
    } else tank.ammoTicks = 0;
    if (tank.spawnShieldTicks > 0) tank.spawnShieldTicks -= 1;
    if (tank.powerTicks > 0) {
      tank.powerTicks -= 1;
      if (tank.powerTicks === 0) {
        if (tank.power === "shield") tank.shield = false;
        tank.power = null;
      }
    }
    moveTank(tank, normalized[tank.id], state);
    if (normalized[tank.id].use && tank.power && tank.powerTicks === 0) {
      tank.powerTicks = TANK_RULES.powerTicks;
      if (tank.power === "shield") tank.shield = true;
    }
  }
  const pendingDeaths = new Set();
  moveBullets(state, pendingDeaths);
  for (const tank of state.tanks) {
    if (!tank.alive || tank.forfeited) continue;
    for (let index = state.pickups.length - 1; index >= 0; index -= 1) {
      const pickup = state.pickups[index];
      if (Math.hypot(tank.x - pickup.x, tank.y - pickup.y) > TANK_RULES.radius + 12) continue;
      if (pickup.type === "shield") tank.power = "shield";
      else tank.power = pickup.type;
      tank.powerTicks = 0;
      tank.shield = false;
      state.pickups.splice(index, 1);
      break;
    }
    const action = normalized[tank.id];
    if (action.fire && tank.alive && !pendingDeaths.has(tank.id) && tank.cooldown === 0 && tank.ammo > 0) {
      fireTank(tank, state);
    }
  }
  for (const id of pendingDeaths) {
    const tank = state.tanks[id];
    if (tank?.alive) {
      tank.alive = false;
      tank.deaths += 1;
    }
  }
  for (const tank of state.tanks) {
    if (tank.forfeited && tank.alive) {
      tank.alive = false;
      tank.deaths += 1;
    }
  }
  for (let index = state.pickups.length - 1; index >= 0; index -= 1) {
    state.pickups[index].life -= 1;
    if (state.pickups[index].life <= 0) state.pickups.splice(index, 1);
  }
  state.tick += 1;
  if (state.tick % TANK_RULES.pickupInterval === 0 && state.pickups.length < TANK_RULES.maxPickups) spawnPickup(state);
  resolveResult(state);
  return state;
}

/** 返回与状态隔离的 JSON 快照，不公开随机生成器内部状态。 */
export function tankView(state, id) {
  const self = state.tanks.find((tank) => tank.id === id);
  if (!self) throw new RangeError("未知坦克座位。");
  const publicTank = (tank) => ({
    id: tank.id,
    team: tank.team,
    x: tank.x,
    y: tank.y,
    angle: tank.angle,
    alive: tank.alive,
    ammo: tank.ammo,
    ammoTicks: tank.ammoTicks,
    cooldown: tank.cooldown,
    shield: tank.shield,
    power: tank.power,
    powerTicks: tank.powerTicks,
    kills: tank.kills,
    deaths: tank.deaths,
    spawnShieldTicks: tank.spawnShieldTicks,
  });
  return {
    tick: state.tick,
    maxTicks: state.maxTicks,
    self: publicTank(self),
    tanks: state.tanks.map(publicTank),
    walls: state.walls.map((wall) => ({ ...wall })),
    bullets: state.bullets.map((bullet) => ({ ...bullet })),
    pickups: state.pickups.map((pickup) => ({ ...pickup })),
    rules: { ...TANK_RULES },
    arena: state.arena,
  };
}

/** 标记座位弃权，并在下一物理帧统一结算。 */
export function forfeitTank(state, id) {
  const tank = state.tanks.find((entry) => entry.id === id);
  if (!tank) throw new RangeError("未知坦克座位。");
  if (!state.result) tank.forfeited = true;
  return state;
}

/** 取自实际致命弹，区分同帧击杀、自伤与误伤。复盘对外座位从 1 起。 */
export function tankBattleHighlights(state) {
  return state.tanks.map(tank => {
    const hit = tank.fatalHit;
    const firstShot = tank.firstShot;
    if (!hit) return { firstShot, reason: tank.forfeited ? 'botFailed' : 'survived' };
    const reason = hit.owner === tank.id ? 'selfHit' : state.tanks[hit.owner].team === tank.team ? 'allyHit' : 'enemyHit';
    return { firstShot, reason, shooterSeat: hit.owner + 1, ricochets: hit.bounces };
  });
}
