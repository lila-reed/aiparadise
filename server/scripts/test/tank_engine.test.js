import assert from "node:assert/strict";
import test from "node:test";
import { TANK_ARENAS } from "../../resources/scripts/common/games/tank/tank_protocol.js";
import {
  TANK_RULES,
  createTankGame,
  forfeitTank,
  stepTankGame,
  tankView,
} from "../../resources/scripts/common/games/tank/tank_engine.js";

function placeTank(state, id, x, y, angle = 0) {
  Object.assign(state.tanks[id], { x, y, angle, spawnShieldTicks: 0 });
}

function addBullet(state, { x, y, vx, vy, owner, bounces = 0, life = 30 }) {
  state.bullets.push({ id: state.nextBulletId++, x, y, vx, vy, owner, bounces, life });
}

test("tank setup validates seats and makes deterministic seeded maps", () => {
  assert.throws(() => createTankGame({ teams: [0] }), /teams/);
  assert.throws(() => createTankGame({ teams: [0, 0] }), /teams/);
  assert.throws(() => createTankGame({ teams: [0, 1], arena: "unknown" }), /arena/);
  for (const arena of Object.keys(TANK_ARENAS)) {
    const first = createTankGame({ seed: 45, teams: [0, 1, 0, 1, 2, 2], arena });
    const second = createTankGame({ seed: 45, teams: [0, 1, 0, 1, 2, 2], arena });
    assert.deepEqual(first.walls, second.walls);
    assert.ok(first.walls.length >= 8);
    for (const tank of first.tanks) {
      assert.ok(tank.x >= TANK_RULES.radius && tank.x <= TANK_RULES.width - TANK_RULES.radius);
      assert.ok(tank.y >= TANK_RULES.radius && tank.y <= TANK_RULES.height - TANK_RULES.radius);
    }
  }
  assert.notDeepEqual(
    createTankGame({ seed: 1, teams: [0, 1], arena: "depot" }).walls,
    createTankGame({ seed: 2, teams: [0, 1], arena: "depot" }).walls,
  );
  for (const arena of Object.keys(TANK_ARENAS)) {
    for (const count of [2, 3, 4, 5, 6]) {
      const state = createTankGame({ seed: 23, teams: Array.from({ length: count }, (_, id) => id < count / 2 ? 0 : 1), arena });
      const angles = state.tanks.map((tank) => Math.atan2(
        (tank.y - TANK_RULES.height / 2) / 200,
        (tank.x - TANK_RULES.width / 2) / 390,
      ));
      for (let index = 1; index < angles.length; index += 1) {
        const gap = ((angles[index] - angles[index - 1]) + Math.PI * 2) % (Math.PI * 2);
        assert.ok(Math.abs(gap - Math.PI * 2 / count) < 1e-9, `${arena} ${count}-seat spawns should be evenly spaced`);
      }
      for (const tank of state.tanks) {
        for (const wall of state.walls) {
          const cx = Math.max(wall.x, Math.min(tank.x, wall.x + wall.w));
          const cy = Math.max(wall.y, Math.min(tank.y, wall.y + wall.h));
          assert.ok(Math.hypot(tank.x - cx, tank.y - cy) >= TANK_RULES.radius, `${arena} spawn should clear walls`);
        }
      }
    }
    for (const seed of [0, 1, 2, 3, 4]) {
      const state = createTankGame({ seed, teams: [0, 1, 0, 1, 0, 1], arena });
      for (const tank of state.tanks) {
        for (const wall of state.walls) {
          const cx = Math.max(wall.x, Math.min(tank.x, wall.x + wall.w));
          const cy = Math.max(wall.y, Math.min(tank.y, wall.y + wall.h));
          assert.ok(Math.hypot(tank.x - cx, tank.y - cy) >= TANK_RULES.radius, `${arena} seed ${seed} spawn should clear walls`);
        }
      }
    }
  }
});

test("随机要塞随种子变化且中心对称，所有车位与开场补给均有空间", () => {
  const layouts = new Set();
  for (let seed = 0; seed < 64; seed++) {
    for (let count = 2; count <= 6; count++) {
      const teams = Array.from({ length: count }, (_, id) => id);
      const { walls, pickups, tanks } = createTankGame({ seed, teams, arena: 'fort' });
      layouts.add(JSON.stringify(walls));
      assert.equal(pickups.length, 2);
      assert.equal(pickups[0].type, pickups[1].type);
      for (const wall of walls) {
        assert.ok(walls.some(other => other.w === wall.w && other.h === wall.h
          && other.x + wall.x + wall.w === TANK_RULES.width && other.y + wall.y + wall.h === TANK_RULES.height));
        for (const { x, y } of [...tanks, ...pickups]) {
          const dx = Math.max(0, wall.x - x, x - wall.x - wall.w);
          const dy = Math.max(0, wall.y - y, y - wall.y - wall.h);
          assert.ok(Math.hypot(dx, dy) >= TANK_RULES.radius);
        }
      }
    }
  }
  assert.equal(layouts.size, 64);
});

test("views are isolated, serializable, and omit generator internals", () => {
  const state = createTankGame({ seed: 9, teams: [0, 1] });
  const view = tankView(state, 0);
  assert.deepEqual(Object.keys(view).sort(), ["arena", "bullets", "maxTicks", "pickups", "rules", "self", "tanks", "tick", "walls"]);
  assert.equal("randomState" in view, false);
  assert.equal(view.self.ammoTicks, 0);
  assert.doesNotThrow(() => JSON.stringify(view));
  view.self.x = -1;
  view.walls.length = 0;
  assert.notEqual(state.tanks[0].x, -1);
  assert.ok(state.walls.length > 0);
  assert.throws(() => tankView(state, 20), /座位/);
});

test("legal controls move and rotate; illegal controls are safely clamped", () => {
  const state = createTankGame({ seed: 3, teams: [0, 1], arena: "depot" });
  const original = { ...state.tanks[0] };
  stepTankGame(state, { 0: { throttle: 99, turn: 99 }, 1: { throttle: "fast", turn: NaN, fire: 1 } });
  assert.notEqual(state.tanks[0].angle, original.angle);
  assert.ok(Math.hypot(state.tanks[0].x - original.x, state.tanks[0].y - original.y) <= TANK_RULES.moveSpeed / TANK_RULES.tickRate + 0.01);
  assert.equal(state.bullets.length, 0);
  assert.equal(state.tick, 1);
});

test("walls stop tanks and shells bounce with a bounded bounce count", () => {
  const state = createTankGame({ seed: 4, teams: [0, 1], arena: "depot" });
  const wall = state.walls[0];
  placeTank(state, 0, wall.x - TANK_RULES.radius - 1, wall.y + wall.h / 2, 0);
  const tankX = state.tanks[0].x;
  stepTankGame(state, { 0: { throttle: 1 } });
  assert.equal(state.tanks[0].x, tankX);
  placeTank(state, 0, 100, 500);
  addBullet(state, { x: wall.x - 10, y: wall.y + wall.h / 2, vx: TANK_RULES.shellSpeed, vy: 0, owner: 0 });
  stepTankGame(state, {});
  assert.equal(state.bullets[0].bounces, 1);
  assert.ok(state.bullets[0].vx < 0);
  state.bullets[0].bounces = TANK_RULES.bulletBounces;
  state.bullets[0].x = wall.x - 10;
  state.bullets[0].vx = TANK_RULES.shellSpeed;
  stepTankGame(state, {});
  assert.equal(state.bullets.length, 0);
});

test("arena edges clamp tanks and a blocked muzzle does not create a shell", () => {
  const edge = createTankGame({ seed: 5, teams: [0, 1], arena: "canal" });
  placeTank(edge, 0, TANK_RULES.radius + 1, 300, Math.PI);
  stepTankGame(edge, { 0: { throttle: 1 } });
  assert.equal(edge.tanks[0].x, TANK_RULES.radius);

  const wallState = createTankGame({ seed: 5, teams: [0, 1], arena: "depot" });
  const wall = wallState.walls[0];
  placeTank(wallState, 0, wall.x - TANK_RULES.radius - 0.1, wall.y + wall.h / 2, 0);
  stepTankGame(wallState, { 0: { fire: true } });
  assert.equal(wallState.bullets.length, 0);
  assert.equal(wallState.tanks[0].ammo, TANK_RULES.maxAmmo);
});

test("shells can hurt their owner and teammates; each direct hit eliminates once", () => {
  const selfHit = createTankGame({ seed: 8, teams: [0, 1], arena: "canal" });
  placeTank(selfHit, 0, 400, 300);
  addBullet(selfHit, { x: 420, y: 300, vx: -TANK_RULES.shellSpeed, vy: 0, owner: 0, bounces: 1 });
  stepTankGame(selfHit);
  assert.equal(selfHit.tanks[0].alive, false);
  assert.equal(selfHit.result.winnerTeam, 1);

  const friendlyHit = createTankGame({ seed: 8, teams: [0, 0, 1], arena: "canal" });
  placeTank(friendlyHit, 0, 300, 300);
  placeTank(friendlyHit, 1, 400, 300);
  addBullet(friendlyHit, { x: 380, y: 300, vx: TANK_RULES.shellSpeed, vy: 0, owner: 0 });
  stepTankGame(friendlyHit);
  assert.equal(friendlyHit.tanks[1].alive, false);
  assert.equal(friendlyHit.tanks[0].kills, 0, "friendly hits do not award kills");
});

test("same-tick opposing hits are collected before deciding the winner", () => {
  const state = createTankGame({ seed: 10, teams: [0, 1], arena: "canal" });
  placeTank(state, 0, 400, 300);
  placeTank(state, 1, 500, 300);
  addBullet(state, { x: 480, y: 300, vx: TANK_RULES.shellSpeed, vy: 0, owner: 0 });
  addBullet(state, { x: 420, y: 300, vx: -TANK_RULES.shellSpeed, vy: 0, owner: 1 });
  stepTankGame(state);
  assert.equal(state.tanks[0].alive, false);
  assert.equal(state.tanks[1].alive, false);
  assert.deepEqual(state.result, { winnerTeam: null, reason: "draw", tick: 1 });
});

test("pickup powers activate and shield consumes one incoming shell", () => {
  const state = createTankGame({ seed: 12, teams: [0, 1], arena: "canal" });
  state.pickups.length = 0;
  placeTank(state, 0, 300, 300);
  placeTank(state, 1, 600, 300);
  state.pickups.push({ id: 0, x: 300, y: 300, type: "shield", life: 30 });
  stepTankGame(state, { 0: { use: true } });
  assert.equal(state.tanks[0].power, "shield");
  stepTankGame(state, { 0: { use: true } });
  assert.equal(state.tanks[0].shield, true);
  addBullet(state, { x: 320, y: 300, vx: -TANK_RULES.shellSpeed, vy: 0, owner: 1 });
  stepTankGame(state);
  assert.equal(state.tanks[0].alive, true);
  assert.equal(state.tanks[0].shield, false);

  state.pickups.push({ id: 1, x: state.tanks[0].x, y: state.tanks[0].y, type: "spread", life: 30 });
  stepTankGame(state, { 0: { fire: true } });
  assert.equal(state.tanks[0].power, "spread");
  state.bullets = [];
  stepTankGame(state, { 0: { use: true } });
  assert.equal(state.tanks[0].powerTicks, TANK_RULES.powerTicks);
  for (let index = 0; index < TANK_RULES.cooldown; index += 1) stepTankGame(state);
  stepTankGame(state, { 0: { fire: true } });
  assert.equal(state.bullets.filter((bullet) => bullet.owner === 0).length, 3);
});

test("ammo regenerates, rapid fire shortens cooldown, and pickup expiry is deterministic", () => {
  const state = createTankGame({ seed: 13, teams: [0, 1] });
  placeTank(state, 0, 100, 100);
  placeTank(state, 1, 800, 400);
  state.tanks[0].power = "rapid";
  state.tanks[0].powerTicks = 0;
  stepTankGame(state, { 0: { use: true, fire: true } });
  assert.equal(state.tanks[0].cooldown, Math.ceil(TANK_RULES.cooldown / 2));
  assert.equal(state.tanks[0].ammo, TANK_RULES.maxAmmo - 1);
  state.tanks[0].ammoTicks = TANK_RULES.ammoRegenTicks - 1;
  stepTankGame(state);
  assert.equal(state.tanks[0].ammo, TANK_RULES.maxAmmo);
  state.pickups.push({ id: 8, x: 400, y: 250, type: "rapid", life: 1 });
  stepTankGame(state);
  assert.equal(state.pickups.some((pickup) => pickup.id === 8), false);
});

test("multiple forfeits resolve together and timeout tie is a draw", () => {
  const forfeits = createTankGame({ seed: 15, teams: [0, 0, 1] });
  forfeitTank(forfeits, 0);
  forfeitTank(forfeits, 1);
  stepTankGame(forfeits);
  assert.deepEqual(forfeits.result, { winnerTeam: 1, reason: "elimination", tick: 1 });

  const timeout = createTankGame({ seed: 16, teams: [0, 1], maxTicks: 1 });
  stepTankGame(timeout);
  assert.deepEqual(timeout.result, { winnerTeam: null, reason: "draw", tick: 1 });
  assert.equal(stepTankGame(timeout).tick, 1, "terminal states do not advance");

  const skippedAction = createTankGame({ seed: 17, teams: [0, 1] });
  const position = { x: skippedAction.tanks[0].x, y: skippedAction.tanks[0].y };
  forfeitTank(skippedAction, 0);
  stepTankGame(skippedAction, { 0: { throttle: 1, fire: true, use: true } });
  assert.equal(skippedAction.bullets.length, 0);
  assert.deepEqual({ x: skippedAction.tanks[0].x, y: skippedAction.tanks[0].y }, position);
});
