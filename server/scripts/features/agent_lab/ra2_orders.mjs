import { openBotSandbox } from './bot_sandbox.mjs';

/** 沙箱只接收一个 JSON 快照，不传端口、地图库、模拟对象或任何宿主回调。 */
const HARNESS = `
import Bot from './bot.js';
const bot = new Bot();
if (typeof bot.decide !== 'function') throw new Error('请默认导出含 decide(view) 的类');
export function decide(json) {
  const plan = bot.decide(JSON.parse(json));
  if (!plan || typeof plan !== 'object' || Array.isArray(plan) || typeof plan.then === 'function')
    throw new TypeError('decide 必须同步返回对象');
  return JSON.stringify(plan);
}`;

const MAX_PLAN_BYTES = 16 * 1024;
const BUILDING_LANES = ['structure', 'defense'];
const POINT_ORDERS = new Set(['move', 'advance', 'rally', 'harvest', 'special', 'bombard']);
const TARGET_ORDERS = new Set(['attack', 'enter', 'follow', 'disguise']);
const UNIT_ORDERS = new Set(['stop', 'guard', 'unload', 'repair', 'sell', 'return', 'deploy']);
const MAX_MINERALS = 40;
const MAX_COMMANDS = 36;
const ORE_BY_TERRAIN = new WeakMap();

/** 同一局内保留 Bot 实例，不同席位和下一场均使用独立的 QuickJS 堆。 */
export function createRa2Bot(quickJS, source, settings, seed) {
  const sandbox = openBotSandbox(quickJS, { modules: new Map([['bot.js', source]]), harness: HARNESS, settings, seed });
  return {
    close: sandbox.close,
    decide(snapshot) {
      return sandbox.call('decide', JSON.stringify(snapshot), settings.turnTimeoutMs, (ctx, result) => {
        if (ctx.typeof(result) !== 'string') throw new Error('Bot 未返回方案');
        const text = ctx.getString(result);
        if (Buffer.byteLength(text) > MAX_PLAN_BYTES) throw new Error('Bot 方案超过 16 KiB');
        return JSON.parse(text);
      });
    },
  };
}

function distance(a, b) { return (a.x - b.x) ** 2 + (a.y - b.y) ** 2; }
function point(value) { return Number.isFinite(value?.x) && Number.isFinite(value?.y); }

/** 仅对公开静态地形做通行分类，不包含实时单位、战争迷雾下的建筑或完整规则表。 */
export function ra2Terrain(terrain) {
  const mask = new Set(terrain.obstacles);
  const classes = Object.fromEntries(Object.entries(terrain.terrain).map(([key, entry]) => [
    key, String((entry.foot ? 1 : 0) | (entry.track ? 2 : 0) | (entry.float ? 4 : 0)),
  ]));
  return terrain.tiles.map((line, y) => Array.from(line, (key, x) =>
    mask.has(y * terrain.width + x) ? '0' : classes[key] ?? '0').join(''));
}

/** 初始矿区在一局内固定，沿用本席位第一次计算的距离顺序。 */
function initialOre(terrain, player, home) {
  let cached = ORE_BY_TERRAIN.get(terrain);
  if (!cached) ORE_BY_TERRAIN.set(terrain, cached = new Map());
  if (!cached.has(player)) cached.set(player, terrain.minerals.slice()
    .sort((a, b) => distance(a, home) - distance(b, home)).slice(0, MAX_MINERALS));
  return cached.get(player);
}

/** 公开简报提供初始部署区，实时实体严格来自这一个联机席位的观察。 */
export function ra2View(view, terrain, seats, initial = false) {
  const { nextTick: tick, info: { player, economy: e }, rows } = view;
  const own = seats[player - 1];
  const team = own.team;
  const starts = seats.map(({ player: id, team, country }, index) => {
    const { x, y } = terrain.starts[index];
    return { id, team, country, x, y };
  });
  const home = starts[player - 1];
  const mine = [], allies = [], enemies = [], neutral = [];
  for (const r of rows) {
    const { id, owner, type, x, y, hp, maxHp, combat, own } = r;
    const product = terrain.products[type];
    const unit = terrain.units[type];
    const self = owner === player;
    // 中立风景不占用决策窗口。可占领的科技建筑仍需在当前视野内才能指定目标。
    if (!owner && !product?.capturable) continue;
    const target = self ? mine : !owner ? neutral : team && seats[owner - 1]?.team === team ? allies : enemies;
    target.push({
      id, owner, type, x, y, hp, maxHp, group: product?.group, air: unit?.movement === 'air',
      armed: Boolean(unit?.weapons?.length), miner: unit?.tags.includes('miner'),
      building: BUILDING_LANES.includes(product?.group), deployed: combat?.deployed, passengers: combat?.passengers,
      moving: Boolean(combat?.moving), disabled: combat?.disabled, constructing: Boolean(combat?.construction),
      ...(self ? { order: own?.order?.kind, mission: own?.status?.mission?.kind, blocked: own?.status?.pathBlocked,
        repairing: own?.status?.repairing, ammo: own?.status?.ammo, charge: own?.status?.charge,
        charged: Boolean(product?.special && own?.status?.charge >= product.charge) } : {}),
    });
  }
  const queues = Object.fromEntries(Object.entries(e.queues).map(([lane, list]) => [lane, list.map(job => ({
    type: job.type, paid: job.paid, cost: job.cost, stuck: job.stuck, paused: job.paused,
    ready: job.work >= terrain.products[job.type].time * 1000,
  }))]));
  return {
    tick, player, team, country: e.country, faction: e.faction, home, starts, width: terrain.width, height: terrain.tiles.length,
    credits: e.credits, income: e.harvested + e.passiveIncome, supply: e.supply, demand: e.demand, lowPower: e.low,
    available: e.available, prices: Object.fromEntries(e.available.map(id => [id, e.prices[id] ?? terrain.units[id]?.cost])),
    queues, mine, allies, enemies, neutral, eliminated: e.eliminatedPlayers,
    minerals: e.fields.filter(p => p.amount > 0).sort((a, b) => distance(a, home) - distance(b, home)).slice(0, MAX_MINERALS),
    ore: initialOre(terrain, player, home),
    ...(initial && { passability: ra2Terrain(terrain) }),
    sites: terrain.sites, incoming: e.incoming ?? [],
  };
}

/** 在可见、可建范围内按目标点选址。优先留出通道，严禁遮住工厂出口。 */
function findSite(briefing, terrain, view, type, target) {
  const { rows, info: { player, visible, economy } } = view;
  const { width, height, adjacent } = terrain.products[type];
  const mask = briefing.placementMask(terrain, rows, economy.fields, new Set(economy.breached), economy.rubble);
  const sight = new Set(visible);
  const anchors = rows.filter(row => row.owner === player && terrain.products[row.type]?.anchor);
  for (const row of anchors) {
    const { exit } = terrain.products[row.type];
    if (exit) mask.add((row.y + exit.y + exit.dy) * terrain.width + row.x + exit.x + exit.dx);
  }
  let best, bestScore = Infinity;
  const seen = new Set();
  for (const anchor of anchors) {
    const d = terrain.products[anchor.type];
    for (let y = anchor.y - height - adjacent; y <= anchor.y + d.height + adjacent; y++) {
      for (let x = anchor.x - width - adjacent; x <= anchor.x + d.width + adjacent; x++) {
        const key = y * terrain.width + x;
        if (seen.has(key)) continue;
        seen.add(key);
        const at = { x, y };
        let score = distance(target, { x: x + (width - 1) / 2, y: y + (height - 1) / 2 });
        if (score >= bestScore || !briefing.canPlace(terrain, rows, player, type, at, mask, sight)) continue;
        // 边缘留白只是鼠标落点的选择偏好，狭窄地形仍可紧贴建设。
        for (let yy = y - 1; yy <= y + height; yy++) {
          for (let xx = x - 1; xx <= x + width; xx++) {
            if (mask.has(yy * terrain.width + xx)) score += 15;
          }
        }
        if (score < bestScore) { bestScore = score; best = at; }
      }
    }
  }
  return best;
}

/** 方案只能转成许可的纯标量意图。任何入队、移动与目标归属仍由对战服务器复核。 */
export function ra2Intents(plan, state, view, terrain, briefing) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new TypeError('Bot 方案应为对象');
  const { build = [], orders = [], cancel = [], placeNear = {} } = plan;
  if (![build, orders, cancel].every(Array.isArray)) throw new TypeError('build、orders、cancel 应为数组');
  const commands = [];
  const taken = new Set();
  for (const [lane, [job]] of Object.entries(state.queues)) {
    if (!job) continue;
    taken.add(lane);
    if (cancel.includes(lane)) {
      commands.push({ type: 'build:cancel', payload: { lane } });
    } else if (BUILDING_LANES.includes(lane) && job.ready) {
      const near = placeNear?.[job.type];
      const site = findSite(briefing, terrain, view, job.type, point(near) ? near : state.home);
      if (site) commands.push({ type: 'build:place', payload: { type: job.type, ...site } });
    }
  }
  for (const type of build) {
    if (!state.available.includes(type)) continue;
    const lane = terrain.products[type].group;
    if (taken.has(lane) || !Object.hasOwn(state.queues, lane)) continue;
    taken.add(lane);
    commands.push({ type: 'build:queue', payload: { type } });
  }
  const own = new Set(state.mine.map(r => r.id));
  const visible = new Set(view.rows.map(r => r.id));
  const ordered = new Set();
  for (const order of orders) {
    const { action, ids, target } = order ?? {};
    if (!Array.isArray(ids) || typeof action !== 'string') throw new TypeError('每组命令都需要 action 与 ids 数组');
    const args = {};
    if (POINT_ORDERS.has(action)) {
      if (!point(order)) continue;
      args.x = Math.max(0, Math.min(state.width - 1, Math.round(order.x)));
      args.y = Math.max(0, Math.min(state.height - 1, Math.round(order.y)));
      if (action === 'special' && Number.isInteger(order.fromX) && Number.isInteger(order.fromY)) {
        args.fromX = order.fromX;
        args.fromY = order.fromY;
      }
    } else if (TARGET_ORDERS.has(action)) {
      if (!visible.has(target)) continue;
      args.target = target;
    } else if (!UNIT_ORDERS.has(action)) {
      throw new Error('未知单位操作 ' + action.slice(0, 32));
    } else if (action === 'deploy' && typeof order.deployed === 'boolean') args.deployed = order.deployed;
    for (const entity of ids) {
      if (!own.has(entity) || ordered.has(entity)) continue;
      ordered.add(entity);
      commands.push({ type: 'order:' + action, payload: { entity, ...args } });
      if (commands.length >= MAX_COMMANDS) return commands;
    }
  }
  return commands;
}
