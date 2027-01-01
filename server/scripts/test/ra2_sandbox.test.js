import test from 'node:test';
import { createHash } from 'node:crypto';
import { prepareRa2Controller } from '../features/agent_lab/ra2_connector_runtime.mjs';
import assert from 'node:assert/strict';
import { getQuickJS } from 'quickjs-emscripten';
import { createRa2Bot, ra2Intents, ra2Terrain, ra2View } from '../features/agent_lab/ra2_orders.mjs';
import { ra2Room } from '../features/agent_lab/ra2_connection.mjs';
import { matchesRa2Room, ra2Ranks, reviewCommands } from '../features/agent_lab/ra2_replay.mjs';

const SETTINGS = {
  credits: 10000, loadTimeoutMs: 500, turnTimeoutMs: 150,
  sandboxMemoryLimitBytes: 16 * 1024 * 1024, sandboxStackLimitBytes: 512 * 1024,
};
const SEATS = [
  { player: 1, country: 'russians', team: 1, position: 1, source: 'private' },
  { player: 2, country: '?allies', team: 2, position: -1, bot: 'adaptive' },
];

test('静态通行图只含开放地形的行列分类，不含原始配置或实时占用', () => {
  assert.deepEqual(ra2Terrain({
    width: 3, tiles: ['abc', 'def'], obstacles: [3], terrain: {
      a: { foot: 10 }, b: { track: 100 }, c: { float: 50 }, d: { foot: 10 }, e: { foot: 1, track: 2 },
    },
  }), ['124', '030']);
});

test('私有房间只传出生位、队伍和国家配置，不含参赛代码', () => {
  const room = ra2Room({ hash: 'map', sourcePack: 'ww:ra2' }, SEATS, 123, SETTINGS);
  assert.equal(room.seat, 1);
  assert.deepEqual(room.slots, ['open', 'adaptive']);
  assert.equal(room.policies.publicReplay, false);
  assert.equal(room.policies.spectators, 'off');
  assert.equal(room.settings['ww:mechanics'].fog, '1');
  assert.equal(room.settings['ww:mechanics'].slots, '1,-1');
  assert.equal(room.settings['ww:mechanics'].sides, 'russians,?allies');
  assert.equal(room.settings['ww:mechanics'].teams, '1,2');
  assert.ok(!JSON.stringify(room).includes('private'));
});

test('录像须与指定的阵营、抽签、地图版本、队伍和内置对手逐一相符', () => {
  const options = { seats: SEATS, map: 'test', seed: 2 };
  const roster = [SEATS[0], { team: 2, position: 0, country: 'americans' }];
  const map = { hash: 'approved', players: 2 };
  const file = { kind: 'replay', seed: 2, bots: ['manual', 'adaptive'], launch: {
    map: { name: 'test', hash: map.hash }, options: { sides: 'russians,americans', slots: '1,0', teams: '1,2' },
  } };
  assert.equal(matchesRa2Room(file, roster, options, map), true);
  assert.equal(matchesRa2Room(file, roster, options, { ...map, hash: 'changed' }), false);
  assert.equal(matchesRa2Room({ ...file, bots: ['manual', 'classic'] }, roster, options, map), false);
  for (const change of [{ team: 1 }, { country: '?soviet' }, { country: 'french' }, { position: 1 }]) {
    const seats = [SEATS[0], { ...SEATS[1], ...change }];
    assert.equal(matchesRa2Room(file, roster, { ...options, seats }, map), false);
  }
  file.launch.options.slots = '0,1';
  assert.equal(matchesRa2Room(file, roster, options, map), false);
});

test('每个席位的沙箱互相独立，拒绝导入和异步指令，能中断超时决策', async () => {
  const js = await getQuickJS();
  const make = source => createRa2Bot(js, source, SETTINGS, 1234);
  assert.throws(() => make("import fs from 'node:fs'; export default class Bot {decide(){return {fs}}}"));
  assert.throws(() => make("import bot from '@ra2remake/bots'; export default class Bot {decide(){return {bot}}}"));
  const source = `export default class Bot {
    n = 0;
    decide(v) { v.credits = -1; return { n: ++this.n, globals:[typeof process,typeof fetch,typeof require,typeof WebSocket], roll:Math.random() }; }
  }`;
  const first = make(source), second = make(source);
  const view = { credits: 10000 };
  try {
    const result = first.decide(view);
    assert.equal(view.credits, 10000);
    assert.deepEqual(result.globals, Array(4).fill('undefined'));
    assert.equal(first.decide(view).n, 2);
    assert.deepEqual(second.decide(view), result);
  } finally { first.close(); second.close(); }
  for (const method of ['decide(){ for(;;){} }', 'async decide(){return {}}', "decide(){return {orders:'x'.repeat(17000)}}"]) {
    const bot = make('export default class Bot {' + method + '}');
    try { assert.throws(() => bot.decide({})); } finally { bot.close(); }
  }
});

test('原生房间的零队号各自为战，控制器只绑定一次并尊重基地车的移动命令', async () => {
  const source = `export default class Bot {
    decide(state) {
      if (state.team !== 2 || state.starts.map(s => s.team).join() !== '2,3,1,1'
        || state.enemies.length !== 3 || state.allies.length || JSON.stringify(state).includes('private')) throw Error();
      return state.tick ? {} : { orders: [{ action: 'move', ids: [10], x: 2, y: 0 }] };
    }
  }`;
  const ref = { api: 'ap.ra2.bot.v1', controllerId: 'ap:test', version: createHash('sha256').update(source).digest('hex') };
  const roster = [0, 0, 1, 1].map((team, i) => ({ player: i + 1, team, country: 'americans', extra: 'private' }));
  const context = { roster, player: 1, seed: 5, roomId: 'test' };
  const map = {
    width: 4, tiles: ['....'], terrain: {}, minerals: [], sites: [], starts: roster.map((_, x) => ({ x, y: 0 })),
    units: { base: { tags: ['yard'] }, truck: { tags: ['mcv'] } }, products: {},
  };
  const view = {
    nextTick: 0, info: { player: 1, economy: { harvested: 0, passiveIncome: 0, queues: {}, available: [], fields: [] } },
    rows: roster.map(({ player }) => ({ owner: player, id: player * 10, type: 'truck', combat: { moving: false } })),
  };
  const orders = [];
  const seat = { output: { query: () => view }, input: { submit: command => orders.push(command) } };
  await assert.rejects(prepareRa2Controller(source + ' ', ref, context), /BOT_REVOKED/);
  const controller = await prepareRa2Controller(source, ref, context);
  const bind = ctx => controller.createBot(ref.controllerId, seat, map, ctx);
  try {
    assert.throws(() => bind({ ...context, player: 2 }), /BOT_INIT_FAILED/);
    const bot = bind(context);
    assert.throws(() => bind(context), /BOT_INIT_FAILED/);
    bot.step();
    view.nextTick += bot.cadence;
    view.rows[0].combat.moving = true;
    bot.step();
    view.rows[0].combat.moving = false;
    bot.step();
    view.rows[0].type = 'base';
    bot.step();
    view.rows[0].type = 'truck';
    bot.step();
    assert.deepEqual(orders, [
      { type: 'order:move', payload: { entity: 10, x: 2, y: 0 } },
      { type: 'order:deploy', payload: { entity: 10 } },
    ]);
    assert.deepEqual(roster.map(row => row.team), [0, 0, 1, 1]);
    view.info.player = 2;
    assert.throws(() => bot.step(), /BOT_ACCESS_DENIED/);
    controller.dispose();
    assert.throws(() => bot.step(), /BOT_STEP_FAILED/);
  } finally { controller.dispose(); }
});

test('观察过滤席位私有数据，生产与指令只接受己方且每人每轮最多一条', () => {
  const terrain = {
    width: 100, tiles: Array(80), starts: [{ x: 8, y: 9 }, { x: 42, y: 73 }],
    products: { htnk: { group: 'vehicle' }, e2: { group: 'infantry' } },
    units: { htnk: { tags: [] }, e2: { tags: [] } }, minerals: [], sites: [], secret: 'hidden',
  };
  const view = {
    nextTick: 15, info: { player: 1, economy: { harvested: 5, passiveIncome: 20, available: ['htnk', 'e2'],
      queues: { vehicle: [], infantry: [] }, fields: [], prices: { htnk: 900, e2: 100 } } },
    rows: [
      { id: 12, type: 'htnk', owner: 1, own: { order: { kind: 'guard' } } },
      { id: 13, type: 'e2', owner: 2, own: { order: { kind: 'hidden' } } },
      { id: 14, type: 'htnk', owner: 1 },
    ],
  };
  const state = ra2View(view, terrain, SEATS);
  assert.ok(!/private|hidden|adaptive/.test(JSON.stringify(state)));
  assert.equal(state.mine[0].order, 'guard');
  assert.equal(state.enemies[0].order, undefined);
  assert.equal(state.income, 25);
  assert.equal(state.home.x, 8);
  const commands = ra2Intents({
    build: ['e2', 'e2', 'invalid', 'htnk'],
    orders: [
      { ids: [13], action: 'move', x: 3, y: 5 },
      { ids: [12], action: 'attack', target: 999 },
      { ids: [12, 12], action: 'attack', target: 13 },
      { ids: [12, 14], action: 'advance', x: -3, y: 112 },
    ],
  }, state, view, terrain);
  assert.deepEqual(commands, [
    { type: 'build:queue', payload: { type: 'e2' } },
    { type: 'build:queue', payload: { type: 'htnk' } },
    { type: 'order:attack', payload: { entity: 12, target: 13 } },
    { type: 'order:advance', payload: { entity: 14, x: 0, y: 79 } },
  ]);
  assert.throws(() => ra2Intents({ orders: [{ ids: [12], action: 'inject' }] }, state, view, terrain), /未知单位/);
});

test('战报按队伍最后出局时间排名，录像指令只投影公开字段', () => {
  assert.deepEqual(ra2Ranks([1, 1, 2, 2, 3, 3], [50, null, 211, 90, 10, 88], 1), [1, 1, 2, 2, 3, 3]);
  assert.deepEqual(ra2Ranks([1, 2, 3, 4], [null, null, 120, 120], null), [1, 1, 3, 3]);
  const command = { tick: 9, playerId: 2, sequence: 7, type: 'order:advance', payload: { entity: 123, x: 4, y: 8, hidden: true } };
  const recording = 'RTS-LAB\n' + JSON.stringify({ data: { input: { runs: [{ batch: { commands: [command] } }] } } });
  assert.deepEqual(JSON.parse(JSON.stringify(reviewCommands(recording))), [{ tick: 9, player: 2, sequence: 7, type: 'order:advance', entity: 123, x: 4, y: 8 }]);
});
