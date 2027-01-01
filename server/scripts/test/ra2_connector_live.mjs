/** 仅手动运行。需要隔离安装的 v1 游戏包，使用回环端口、临时目录与内存库。 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getQuickJS } from 'quickjs-emscripten';
import configuration from '../../config/agents/ra2.json' with { type: 'json' };
import { loadRa2Kit, playRa2, ra2Room } from '../features/agent_lab/ra2_connection.mjs';
import { createRa2Bot } from '../features/agent_lab/ra2_orders.mjs';
import { reviewRa2 } from '../features/agent_lab/ra2_replay.mjs';
import { inviteRa2 } from '../features/agent_lab/ra2_admin.mjs';

const AP = fileURLToPath(new URL('../../../', import.meta.url));
const ROOT = resolve(process.env.RA2_PACKAGE_ROOT || join(AP, '.bin/ra2remake'));
const PACKAGE = '@ra2remake/aiparadise-connector';
const PARENT = 'http://127.0.0.1:3120';
const settings = configuration.simulation;
const hash = text => createHash('sha256').update(text).digest('hex');
const example = `export default class Fixture {
  decide(state) {
    return {build: [state.faction === 'yuri' ? 'yapowr' : state.faction === 'soviet' ? 'napowr' : 'gapowr']};
  }
}`;

/** 在游戏原生大厅协议中动态选席，全程只接收公开描述。 */
export async function playPublished(kit, server, bots, mapId, ticks, yardStart = true) {
  const map = kit.maps.get(mapId);
  const yr = map.requiredMods?.includes('ww:yr');
  const seats = [null, ...bots].map((bot, i) => ({
    position: i, country: i % 2 ? yr ? 'yuricountry' : 'russians' : 'americans', team: yardStart ? (i ? 2 : 1) : 0, ...(bot && { bot: 'closed' }),
  }));
  const setup = ra2Room(map, seats, 9173, settings, yr ? ['ww:yr-mechanics', 'ww:yr'] : []);
  setup.enabled.push('ap:connector');
  if (!yardStart) setup.settings['ww:mechanics'].yardStart = '0';
  const result = Promise.withResolvers();
  let next = 0, stage = 'catalog', world;
  const timer = setTimeout(() => result.reject(new Error('原生房间超时 ' + stage)), 60000);
  const client = new kit.Connection(message => {
    try {
      if (message.type === 'welcome') {
        assert.equal(message.extensions?.provider, 'ap:connector');
        client.send({ type: 'create', room: setup });
      } else if (message.type === 'room') {
        const { room } = message;
        const { revision } = room;
        if (stage === 'catalog' && room.phase === 'lobby') {
          if (next > 0) assert.equal(room.seats[next].selection?.version, bots[next - 1].version);
          if (next < bots.length) {
            stage = 'select';
            client.send({ type: 'catalog', room: room.id, revision });
          } else {
            stage = 'prepare';
            client.send({ type: 'prepare', ready: true, revision });
          }
        } else if (stage === 'prepare' && room.seats[0].ready) {
          stage = 'start';
          client.send({ type: 'start' });
        } else if (stage === 'start' && room.phase === 'confirming') {
          stage = 'confirm';
          client.send({ type: 'confirm', accept: true, revision });
        }
      } else if (message.type === 'catalog' && stage === 'select') {
        const expected = bots[next++];
        assert.deepEqual(message.bots.find(item => item.controllerId === expected.controllerId), expected);
        assert.doesNotMatch(JSON.stringify(message), /source|export default|Bearer /);
        stage = 'catalog';
        client.send({ type: 'slot', seat: next + 1, controller: expected.controllerId });
      } else if (message.type === 'begin') {
        stage = 'play';
        const { room } = message;
        world = server.content.prepare({ ...setup, colors: room.launch.colors, slots: room.seats.map(s => s.bot ?? 'open'),
          settings: { 'ww:mechanics': room.launch.options } });
        const seat = client.bind(message, world.packs, world.id);
        seat.onFrame = () => {
          if (stage === 'play' && seat.match.nextTick >= ticks) {
            stage = 'recording';
            client.send({ type: 'leave' });
          }
        };
        client.ready(seat);
      } else if (message.type === 'recording') result.resolve(message.data);
      else if (['error', 'disconnect', 'left'].includes(message.type)) result.reject(new Error(message.code ?? message.reason));
    } catch (error) { result.reject(error); }
  });
  try {
    client.connect(server.url, 'ap_fixture', { mods: kit.content.mods, maps: kit.content.maps });
    const recording = await result.promise;
    assert.doesNotMatch(recording, /export default|seatTicket|connectionUser|Bearer /);
    const file = kit.records.readRecord(recording);
    const { data } = kit.records.openRecord(file);
    assert.deepEqual(file.bots, ['manual', ...bots.map(bot => bot.controllerId)]);
    const commands = data.input.runs.flatMap(r => r.batch.commands);
    const counts = bots.map((bot, i) => {
      assert.equal(file.competition.seats[i + 1].selection.version, bot.version);
      const own = commands.filter(c => c.playerId === i + 2);
      assert.ok(own.some(c => c.type === 'build:queue'), '动态席未下达生产指令');
      if (!yardStart) assert.ok(own.some(c => c.type === 'order:deploy'));
      if (yr) assert.ok(own.some(c => c.type === 'build:queue' && c.payload.type === 'yapowr'));
      return own.length;
    });
    const replay = kit.localMatch(world.packs, world.id, 0, false, { file });
    try {
      replay.advance(file.end);
      assert.equal(replay.stateHash(), data.finalHash);
    } finally { replay.close(); }
    console.log('动态席录像与终态校验通过', mapId, file.end, '各席命令数', counts);
  } finally { clearTimeout(timer); client.close(); }
}

/** 无密钥时保留旧席位模式。配置了错误的密钥则必须拒绝，训练即便登记也不能直播。 */
async function verifyAccess(kit, server, key) {
  const port = Number(new URL(server.url).port);
  const options = {
    formal: true, seed: 235, map: 'xmp08t2', settings, maxTicks: 25,
    seats: ['americans', 'russians'].map((country, i) => ({
      country, position: i, team: i + 1, identity: { username: 'tester' + i, nickname: '测试员' + i },
    })),
  };
  const engine = await getQuickJS();
  const play = async () => {
    const bots = options.seats.map((_, i) => createRa2Bot(engine, example, settings, i));
    try {
      const live = await playRa2(kit, port, options, bots, AbortSignal.timeout(20000), undefined,
        () => assert.fail('未授权或训练房间不应开放直播'));
      return reviewRa2(kit, live, options).summary;
    } finally { for (const bot of bots) bot.close(); }
  };
  delete process.env.RA2_ADMIN_KEY;
  assert.equal((await play()).competition, undefined);
  process.env.RA2_ADMIN_KEY = randomBytes(32).toString('hex');
  await assert.rejects(play(), /UNAUTHORIZED/);
  process.env.RA2_ADMIN_KEY = key;
  options.formal = false;
  assert.equal((await play()).competition.seats[0].identity.username, 'tester0');
  console.log('无密钥兼容、错误密钥拒绝及训练房间不开放观战校验通过');
}

/** 登记的两手动席加两内置强力，同一昵称、不同用户名，使用实际单次邀请和原生录像。 */
async function tournament(kit, server, key) {
  const port = Number(new URL(server.url).port);
  Object.assign(process.env, {
    RA2_ADMIN_KEY: key, RA2_ADMIN_PORT: String(server.adminPort), RA2_WEB_ORIGIN: 'http://127.0.0.1:3121', RA2_PARENT_ORIGIN: PARENT,
  });
  await verifyAccess(kit, server, key);
  const options = {
    formal: true, seed: 513, map: 'doubletrouble', settings, maxTicks: 110,
    seats: Array.from({ length: 4 }, (_, i) => ({
      country: '?', position: i, team: i < 2 ? 1 : 2, ...(i % 2 ? { bot: 'adaptive' }
        : { identity: { username: 'test' + i, nickname: '同名选手' } }),
    })),
  };
  const engine = await getQuickJS();
  const bots = options.seats.map((s, i) => !s.bot && createRa2Bot(engine, example, settings, i));
  let invitation, disconnects = 0;
  const Socket = globalThis.WebSocket;
  // 从传输层中断同一席两次，正常退房不会触发重新授权。
  globalThis.WebSocket = class extends Socket {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', event => {
        const m = JSON.parse(String(event.data));
        if (m.type === 'begin' && m.player === 3 && disconnects < 2) {
          setTimeout(() => { if (this.readyState === Socket.OPEN) { disconnects++; this.close(); } }, 300);
        }
      });
    }
  };
  try {
    const signal = AbortSignal.timeout(30000);
    const live = await playRa2(kit, port, options, bots, signal, undefined, room => {
      invitation = inviteRa2(room, signal);
      invitation.catch(() => {});
    });
    const grant = await invitation;
    assert.equal(disconnects, 2);
    assert.deepEqual(grant.grant.choices, [0, 1, 2, 3, 4]);
    const { summary, replay } = reviewRa2(kit, live, options);
    assert.equal(summary.competition.gameId, grant.gameId);
    assert.equal(summary.competition.seats[2].identity.username, 'test2');
    assert.ok(summary.stats[0].accepted && summary.stats[2].accepted);
    for (const privateField of [key, grant.ticket, 'seatTicket', 'connectionUser', 'export default']) {
      assert.ok(!JSON.stringify(replay).includes(privateField));
    }
    console.log('2v2 登记、同名选手、连续两次重连、受邀观战与录像校验通过');
  } finally {
    globalThis.WebSocket = Socket;
    for (const bot of bots) if (bot) bot.close();
  }
}

async function main() {
  const load = createRequire(join(ROOT, 'package.json'));
  const { startServer } = await import(pathToFileURL(load.resolve('@ra2remake/server')).href);
  const { createCatalog, MOD_ID } = load(PACKAGE);
  const kit = loadRa2Kit(ROOT);
  const key = randomBytes(32).toString('hex');
  const directory = await mkdtemp(join(tmpdir(), 'ap-ra2-live-'));
  const catalog = createCatalog(directory);
  process.env.AIPARADISE_ROOT = AP;
  process.env.AIPARADISE_BOT_DIR = directory;
  let server;
  try {
    server = await startServer({ root: ROOT, host: '127.0.0.1', port: 0, database: ':memory:', workers: 1,
      competition: { token: key, port: 0, parentOrigin: PARENT }, provider: { owner: MOD_ID, path: load.resolve(PACKAGE + '/provider') } });
    const bots = await Promise.all(['第一轮', '第二轮', '决赛'].map(stage => catalog.publish({
      key: hash(stage), author: { username: 'fixture', nickname: '模拟选手' },
      label: '模拟选手 · ' + stage, source: example + ' // ' + stage,
    })));
    await playPublished(kit, server, bots, 'doubletrouble', 70);
    await playPublished(kit, server, bots.slice(0, 1), 'xmp08t2', 120, false);
    if (kit.maps.has('xdeadman') && kit.mods.has('ww:yr')) {
      await playPublished(kit, server, bots.slice(0, 1), 'xdeadman', 70);
    }
    for (const { key } of await catalog.list()) await catalog.revoke(key);
    assert.deepEqual(await catalog.list(), []);
    await tournament(kit, server, key);
  } finally {
    await server?.close();
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
