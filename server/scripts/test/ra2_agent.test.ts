import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AGENT_LAB_API as API } from '../../resources/scripts/common/agent_lab_protocol.js';
import { RA2_GAME, RA2_REPLAY_VERSION } from '../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { getAgentManager, initializeAgentManager } from '../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { initializeAIUserManager } from '../ai_user/ai_user_manager.js';
import { AgentLab } from '../features/agent_lab/agent_lab.js';
import { ra2RulesFor } from '../features/agent_lab/ra2_configuration.js';
import { AgentWorkspace } from '../features/agent_lab/agent_workspace.js';
import { createRa2Runtime, ra2Availability, readRa2Review, rejectedRa2Orders, type Ra2Recording, type Ra2Service } from '../features/agent_lab/ra2_simulation.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { initializeUploadManager } from '../utility/upload_manager.js';
import { startAgentModelServer } from './fixtures/agent_model_server.js';
import configuration from '../../config/agents/ra2.json' with { type: 'json' };

const HOST = '127.0.0.1';
const ROOT = '/' + API.ra2Matches;
const RULES = {
  format: 'duel', series: 'league', rounds: 2, maps: ['xmp08t2', 'xmp06t2'],
  slots: [{ country: 'russians', position: 0 }, { country: '?allies', position: 1 }],
};

/** 在对战边界替换掉外部服务。模型、工具、比赛调度、权限、工作区和 HTTP 都走实际实现。 */
function localService(pauseFirst?: Promise<void>) {
  const state = { online: false, games: 0, failOn: 0, opponents: [] as string[] };
  const service: Ra2Service = {
    async availability() {
      const maps = RULES.maps.map(id => ({ id, players: 2, title: id }));
      return { available: state.online, port: 1, maps, opponents: ['adaptive', 'classic'], message: 'offline' };
    },
    async play(_settings, seats, map, seed, _ticks, signal, onProgress, broadcast) {
      signal.throwIfAborted();
      assert.ok('source' in seats[0] && seats[0].source.includes('EditedBot'));
      const opponent = seats[1];
      if ('bot' in opponent) {
        assert.equal(broadcast, undefined);
        state.opponents.push(opponent.bot);
      }
      else if (++state.games === state.failOn) throw new Error('测试连接断开');
      else {
        onProgress?.(600);
        if (state.games === 1 && pauseFirst) {
          for (const seat of seats) assert.equal(seat.identity?.username, 'ra2-' + seat.identity?.nickname);
          broadcast?.({ gameId: 'live-1', roomId: 'internal-room', players: [1, 2],
            webOrigin: 'https://game.example', parentOrigin: 'https://ap.example' });
          await pauseFirst;
          broadcast?.();
        }
      }
      const roster = seats.map(({ country, position, team }) => ({ country, position, team }));
      const summary = {
        map, title: map, seed, roster, tick: 900, tickRate: 15, winnerTeam: 1, reason: 'elimination', ranks: [1, 2],
        scores: [2, 1], botFailures: {}, stats: roster.map(() => ({
          accepted: 12, rejected: 1, produced: 5, kills: 2, losses: 2, income: 1600, defeatedAt: null,
        })),
      };
      const batch = { commands: [{ tick: 17, playerId: 1, type: 'build:queue', payload: { type: 'htnk', hidden: 'private' } }] };
      const recording = '{"magic":"RTS-LAB"}\n' + JSON.stringify({ data: { input: { runs: [{ batch }] } } });
      const samples = Array.from({ length: 20 }, (_, tick) => ({
        tick: tick * 30, players: [{ player: 1, credits: 1000 }, { player: 2, credits: 600 }],
        positions: [{ player: 1, x: tick, y: 12, type: 'htnk', hp: 400 }],
      }));
      const events = Array.from({ length: 50 }, (_, tick) => ({
        tick, player: tick % 2 + 1, kind: tick % 3 === 0 ? 'unit:destroyed' : 'production:delivered',
      }));
      const replay = { game: RA2_GAME, formatVersion: RA2_REPLAY_VERSION, summary, recording, samples, events, commandCount: 1 } as const;
      return { summary, replay };
    },
  };
  return { service, state };
}

test('录像拒单按席位、帧和序号关联，仅汇总可辨认单位，不暴露原始指令参数', async () => {
  const { service } = localService();
  const { replay } = await service.play(configuration.simulation, [
    { source: 'EditedBot', country: 'british', team: 1, position: 0 },
    { bot: 'adaptive', country: 'french', team: 2, position: 1 },
  ], 'test', 42, 900, new AbortController().signal);
  const commands = [[12, 1, 1, 5], [12, 2, 1, 6], [12, 1, 2, 6], [13, 1, 1, 6], [15, 1, 3, 5], [20, 1, 4, 6]]
    .map(([tick, playerId, sequence, target]) => ({
      tick, playerId, sequence, type: 'order:attack', payload: { entity: 4, target, hidden: 'private' },
    }));
  replay.recording = 'RTS-LAB\n' + JSON.stringify({ data: { input: { runs: [{ batch: { commands } }] } } });
  replay.events = [0, 4, 5].map(i => ({
    tick: commands[i].tick, kind: 'rejected', player: 1, sequence: commands[i].sequence, reason: 'NO_WEAPON',
  }));
  replay.samples = ['first', 'second'].map((type, index) => ({
    tick: index * 30, players: [], positions: [
      { player: 1, id: 4, type: 'mtnk' }, { player: 2, id: 5, type: 'jumpjet' }, { player: 2, id: 6, type },
    ],
  }));
  const groups = rejectedRa2Orders(replay);
  assert.deepEqual(groups[0], { player: 1, reason: 'NO_WEAPON', order: 'order:attack', actor: 'mtnk', target: 'jumpjet', count: 2, firstTick: 12 });
  assert.equal(groups[1].target, undefined);
  assert.equal(groups[1].count, 1);
  assert.equal(rejectedRa2Orders(replay, 15, 1)[0].count, 1);
  assert.deepEqual(rejectedRa2Orders(replay, 0, 2), []);
  assert.doesNotMatch(JSON.stringify(groups), /hidden|private|first"|second"/);
});

test('红警端口配置错误时提示实际配置项，不回退到默认端口', async () => {
  const previous = process.env.RA2_SERVER_PORT;
  try {
    process.env.RA2_SERVER_PORT = '65536';
    const status = await ra2Availability(new AbortController().signal);
    assert.equal(status.available, false);
    assert.equal(status.port, null);
    assert.match(status.message, /RA2_SERVER_PORT/);
  } finally {
    if (previous === undefined) delete process.env.RA2_SERVER_PORT;
    else process.env.RA2_SERVER_PORT = previous;
  }
});

test('红警的对照报告、录像翻页和代码隔离仅限本席位实际生成的测试', async t => {
  const { service } = localService();
  const runtime = createRa2Runtime(configuration.simulation, service);
  const spec = await runtime.readSpec();
  assert.doesNotMatch(JSON.stringify(spec), /@ra2remake|node_modules|import .*from |class Adaptive/);
  const id = randomUUID();
  const workspace = await AgentWorkspace.open('ra2_test_records', id, 10000, true);
  t.after(() => rm(new URL('../../../.bin/ra2_test_records/' + id, import.meta.url), { recursive: true, force: true }));
  const result = await runtime.benchmark('class EditedBot {}', '', 2, new AbortController().signal, workspace);
  assert.equal(result.passed, true);
  assert.equal(JSON.parse(result.report).wins, 2);
  assert.doesNotMatch(result.report, /recording|private|EditedBot/);
  assert.equal(result.matches.length, 2);
  const allowed = new Set(result.matches.map(m => m.replayId));
  const replayId = result.matches[1].replayId;
  const read = async (section: string, offset = 0, filters = {}) => JSON.parse((await readRa2Review(workspace, allowed, {
    section, replayId, offset, fromTick: 5, ...filters,
  })).report);
  assert.equal((await read('overview')).items[0].tick, 30);
  assert.equal((await read('overview')).nextOffset, 10);
  assert.equal((await read('overview')).items[0].positions, undefined);
  const positions = await read('positions');
  assert.equal(positions.sampleTick, 30);
  assert.equal(positions.items[0].x, 1);
  assert.equal((await read('events')).nextOffset, 40);
  assert.equal((await read('events', 40)).items.length, 5);
  const commands = await read('commands');
  assert.equal(commands.items[0].unit, 'htnk');
  assert.doesNotMatch(JSON.stringify(commands), /hidden|private|recording/);
  assert.deepEqual(commands.availableKinds, ['build:queue']);
  assert.equal((await read('commands', 0, { kind: 'order:attack' })).total, 0);
  assert.equal((await read('commands', 0, { kind: 'build:queue', player: 1 })).total, 1);
  assert.equal((await read('positions', 0, { player: 2 })).total, 0);
  assert.deepEqual((await read('overview', 0, { player: 2 })).items[0].players, [{ player: 2, credits: 600 }]);
  const losses = await read('events', 2, { player: 2, kind: 'unit:destroyed' });
  assert.deepEqual(losses.items.map((x: { tick: number }) => x.tick), [21, 27, 33, 39, 45]);
  assert.equal(losses.total, 7);
  assert.equal(losses.nextOffset, null);
  await assert.rejects(read('events', 0, { player: 3 }), /没有该席位/);
  await assert.rejects(read('positions', 0, { kind: 'order:attack' }), /支持 kind/);
  await assert.rejects(readRa2Review(workspace, new Set(), { section: 'events', replayId }), /本任务/);
  await assert.rejects(readRa2Review(workspace, allowed, { section: 'commands', replayId: '../bot.js' }));
  await assert.rejects(readRa2Review(workspace, allowed, { section: 'overview', replayId, path: 'bot.js' }));
});

test('杯赛从已保存的战报恢复晋级队伍，拒绝错签、错配和缺失的录像', async t => {
  const { service, state } = localService();
  const runtime = createRa2Runtime(configuration.simulation, service);
  const id = randomUUID();
  const workspace = await AgentWorkspace.open('ra2_test_records', id, 10000, true);
  t.after(() => rm(new URL('../../../.bin/ra2_test_records/' + id, import.meta.url), { recursive: true, force: true }));
  const bots = Array.from({ length: 3 }, (_, i) => ({ nickname: 'Bot' + i, playerId: randomUUID(), source: 'class EditedBot {}' }));
  const signal = new AbortController().signal;
  const run = (summary?: Record<string, unknown>) => runtime.simulateMatch(
    bots, '', { ...RULES, series: 'cup', rounds: 1, slots: [] }, 900, 123, signal, {
      starting() {}, save: (key, replay) => workspace.writeReplay(key, replay), checkpoint: async () => {},
      resumed: summary && { workspace, summary },
    });
  const complete = await run();
  const { rules, games } = complete.summary;
  assert.equal(games.length, 2);
  const first = games[0];
  const resume = (changes: object) => run({ rules, games: [{ ...first, ...changes }] });
  await assert.rejects(resume({ players: [1, 0] }), /不符/);
  await assert.rejects(resume({ winnerTeam: 2 }), /不符/);
  await assert.rejects(resume({ replayId: games[1].replayId }), /不符/);
  await assert.rejects(resume({ replayId: randomUUID() }), /录像不可用/);
  await assert.rejects(resume({ replayId: '../other' }), /签表/);
  assert.equal(state.games, 2);
  const restored = await resume({});
  assert.equal(state.games, 3);
  assert.deepEqual(restored.summary.games[0], first);
  assert.deepEqual(restored.summary.games[1].players, [0, 2]);
  assert.deepEqual(restored.summary.standings, complete.summary.standings);
});

test('自定义多阶段赛制逐局应用阶段 MOD、进度和断点续赛签表', async t => {
  const rules = {
    format: 'duel', series: 'stages', rounds: 1, maps: ['stage-a'], slots: [],
    stages: [
      { name: '资格赛', system: 'league', teamSize: 1, melee: false, rounds: 1, groups: 1, advance: 2, maps: ['stage-a'], mods: ['ww:yr'] },
      { name: '决赛', system: 'single', teamSize: 1, melee: false, rounds: 1, groups: 1, advance: 0, maps: ['stage-b'], mods: ['ap:custom'] },
    ],
  } as const;
  const calls: { map: string; mods?: string[] }[] = [];
  const started: { index: number; stageIndex?: number; stage?: string }[] = [];
  const frames: number[] = [];
  const liveStats: object[] = [];
  let failNext = true;
  const service: Ra2Service = {
    async availability() {
      return { available: true, port: 1, maps: [
        { id: 'stage-a', players: 2, title: '阶段地图 A' }, { id: 'stage-b', players: 2, title: '阶段地图 B' },
      ], opponents: ['adaptive'], mods: [{ id: 'ww:yr', version: '1' }, { id: 'ap:custom', version: '1' }], message: 'online' };
    },
    async play(_settings, seats, map, seed, _ticks, _signal, onProgress, _broadcast, mods, onStats) {
      calls.push({ map, mods });
      if (failNext && calls.length === 2) { failNext = false; throw new Error('测试阶段中断'); }
      onProgress?.(321);
      onStats?.({ player: 1, tick: 321, credits: 500, income: 50, total: 2, kills: 1 });
      const roster = seats.map(({ country, position, team }) => ({ country, position, team }));
      const summary = {
        map, title: map, seed, roster, tick: 900, tickRate: 15, winnerTeam: 1, reason: 'elimination', ranks: [1, 2],
        scores: [2, 1], mods, botFailures: {}, stats: roster.map(() => ({ accepted: 1, rejected: 0, produced: 1, kills: 1, losses: 0, income: 100, defeatedAt: null })),
      };
      const replay: Ra2Recording = {
        game: RA2_GAME, formatVersion: RA2_REPLAY_VERSION, summary, recording: 'RTS-LAB\n{}', samples: [], events: [], commandCount: 0,
      };
      return { summary, replay };
    },
  };
  const runtime = createRa2Runtime(configuration.simulation, service);
  const missing = await runtime.preflight(new AbortController().signal,
    ra2RulesFor({ ...rules, stages: [rules.stages[0], { ...rules.stages[1], mods: ['ap:missing'] }] }, 4));
  assert.ok(missing);
  assert.match(missing.message, /没有可用的 MOD/);
  const invalid = { ...rules, stages: [rules.stages[0], { ...rules.stages[1], teamSize: 3 }] };
  await assert.rejects(runtime.simulateMatch(
    Array.from({ length: 4 }, (_, i) => ({ nickname: 'Bot' + i, playerId: randomUUID(), source: 'class EditedBot {}' })), '', invalid, 900, 73,
    new AbortController().signal, { starting() {}, save: async () => {}, checkpoint: async () => {} },
  ), /晋级人数必须能按队伍人数/);

  const id = randomUUID();
  const workspace = await AgentWorkspace.open('ra2_test_records', id, 10000, true);
  t.after(() => rm(new URL('../../../.bin/ra2_test_records/' + id, import.meta.url), { recursive: true, force: true }));
  const bots = Array.from({ length: 4 }, (_, i) => ({ nickname: 'Bot' + i, playerId: randomUUID(), source: 'class EditedBot {}' }));
  const signal = new AbortController().signal;
  const makeProgress = (resumed?: { workspace: AgentWorkspace; summary: Record<string, unknown> }) => ({
    starting: (fixture: { index: number; stageIndex?: number; stage?: string }) => started.push(fixture),
    frame: (tick: number) => frames.push(tick),
    stats: (row: object) => liveStats.push(row),
    save: (key: string, replay: object) => workspace.writeReplay(key, replay),
    checkpoint: async (_seed: number, summary: Record<string, unknown>) => { latest = summary; },
    ...(resumed && { resumed }),
  });
  let latest: Record<string, unknown> = {};
  await assert.rejects(runtime.simulateMatch(bots, '', rules, 900, 73, signal, makeProgress()), /测试阶段中断/);
  assert.equal(started.length, 2);
  assert.deepEqual(frames, [321]);
  assert.deepEqual(liveStats, [{ player: 1, tick: 321, credits: 500, income: 50, total: 2, kills: 1 }]);
  assert.equal((latest.games as unknown[]).length, 1);
  const first = (latest.games as Record<string, unknown>[])[0];
  const callCount = calls.length;
  const resumed = await runtime.simulateMatch(bots, '', rules, 900, 73, signal, makeProgress({ workspace, summary: latest }));
  assert.equal(calls.length - callCount, 6);
  assert.equal(frames.length, 7);
  assert.equal(liveStats.length, 7);
  assert.deepEqual(resumed.summary.games[0], first);
  assert.ok(calls.every((call, index) => index < 7
    ? call.mods?.includes('ww:yr') && call.map === 'stage-a'
    : call.mods?.includes('ap:custom') && call.map === 'stage-b'));
  assert.ok(resumed.summary.games.slice(0, 6).every((game: { mods?: string[]; map: string }) => game.mods?.includes('ww:yr') && game.map === 'stage-a'));
  assert.ok(resumed.summary.games.slice(6).every((game: { mods?: string[]; map: string }) => game.mods?.includes('ap:custom') && game.map === 'stage-b'));
  assert.equal(resumed.summary.stages?.length, 2);
  const assignment = ra2RulesFor(rules, 4);
  const training = createRa2Runtime(configuration.simulation, service, { ...assignment, slot: assignment.slots[0] });
  for (const batch of [1, 2]) {
    const { matches } = await training.benchmark('class EditedBot {}', '', 1, signal, workspace, undefined, batch);
    assert.equal(matches[0].stageIndex, batch - 1);
    assert.deepEqual(calls.at(-1)?.mods, rules.stages[batch - 1].mods);
  }
  assert.deepEqual(started.slice(-6).map(x => x.stageIndex), [0, 0, 0, 0, 0, 1]);
  assert.deepEqual(started.slice(-6).map(x => x.stage), ['资格赛', '资格赛', '资格赛', '资格赛', '资格赛', '决赛']);
});

test('红警服务门禁、双后端交卷、联赛自动开赛、跨席隔离及部分失败后的历史录像', { timeout: 90_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ra2-agent-'));
  // 按真实 npm 包名解析，使用只存在于此次回归的临时目录，不读取本机已发布的稿件。
  const mod = join(directory, 'node_modules', '@ra2remake', 'aiparadise-connector');
  await mkdir(mod, { recursive: true });
  await writeFile(join(mod, 'package.json'), JSON.stringify({ name: '@ra2remake/aiparadise-connector', exports: './index.mjs' }));
  await writeFile(join(mod, 'index.mjs'), `
    import {createHash} from 'node:crypto';
    export const MOD_ID = 'ap:connector';
    const items = new Map();
    export function createCatalog() {
      return {
        list: async () => [...items.values()],
        async publish({key,author,label,source}) {
          if (!source.includes("EditedBot") || !label.startsWith(author.nickname + " · ")) throw Error();
          items.set(key, {key, bot:{label,version:createHash('sha256').update(source).digest('hex')}});
        },
        async revoke(key) { return items.delete(key); }
      };
    }
  `);
  const savedEnv = { RA2_PACKAGE_ROOT: process.env.RA2_PACKAGE_ROOT, AIPARADISE_BOT_DIR: process.env.AIPARADISE_BOT_DIR };
  process.env.RA2_PACKAGE_ROOT = directory;
  process.env.AIPARADISE_BOT_DIR = join(directory, 'private');
  t.after(() => {
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const fixture = await startAgentModelServer({ source: 'export default class Bot { decide() { return {build: []} } }', className: 'Bot' });
  const provider = (await LLMConfig.load()).getProvider('deepseek').definition;
  provider.client_urls = { completions: fixture.baseUrl + '/chat/completions', responses: fixture.baseUrl + '/responses', anthropic: '' };
  initializeSqliteManager(':memory:');
  initializeUploadManager(directory);
  initializeLoginManager();
  initializeAIUserManager();
  await initializeAgentManager({ storageDirectory: ':memory:', llmConfig: new LLMConfig([provider]) });
  const manager = getAgentManager();
  const db = getSqliteManager();
  const firstGame = Promise.withResolvers<void>();
  const { service, state } = localService(firstGame.promise);
  const lab = new AgentLab(service);
  const server = createServer(async (request, response) => {
    const result = await lab.handle(request, new URL(request.url!, 'http://' + HOST));
    response.writeHead(result.statusCode, result.headers).end(result.body);
  });
  t.after(async () => {
    firstGame.resolve();
    server.closeAllConnections();
    server.close();
    await lab.stop();
    await manager.stop();
    db.close();
    await fixture.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  const key = randomUUID();
  db.models.addKey('deepseek', key);
  const token = randomUUID(), outsider = randomUUID();
  db.createLoginSession(token, db.createUser('ra2-owner', EUserRole.OrdinaryUser).id);
  db.createLoginSession(outsider, db.createUser('spectator', EUserRole.OrdinaryUser).id);
  const seats = ['mastra', 'codex'].map(runtime => {
    const user = db.createUser('ra2-' + runtime, EUserRole.AIAgent, { nickname: runtime, avatarPath: '', aiBaseId: 'deepseek' });
    db.models.setRoutes(user.id, [{ provider: 'deepseek', model: provider.default_model }]);
    return { aiUserId: user.id, runtime };
  });
  await once(server.listen(0, HOST), 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://' + HOST + ':' + address.port + API.root;
  async function api(path: string, body?: object, status = 200, session: string = token) {
    const response = await fetch(base + path, {
      method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + session },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    assert.equal(response.status, status, text.slice(0, 300));
    assert.ok(!text.includes(key));
    if (response.headers.get('content-type') === 'application/octet-stream') {
      assert.match(response.headers.get('content-disposition')!, /\.rtsreplay/);
      assert.ok(text.includes('RTS-LAB'));
      return text;
    }
    return JSON.parse(text);
  }
  const payload = { rules: RULES, seats, autoPlay: true };
  await api(ROOT, undefined, 401, 'guest');
  assert.equal((await api(ROOT)).server.available, false);
  await api(ROOT, payload, 503);
  await api('/runs', { game: RA2_GAME, ...seats[0] }, 503);
  assert.equal((await api(ROOT + '/history')).matches.length, 0);
  state.online = true;
  await api(ROOT, { ...payload, port: 5000 }, 400);
  await api(ROOT, { ...payload, rules: { ...RULES, maps: ['missing'] } }, 400);
  // 多阶段的正文可以超过通用任务的 4 KiB，仍须逐阶段校验地图。
  const largePool = Array.from({ length: 256 }, (_, i) => 'map-not-installed-' + i);
  await api(ROOT, { ...payload, rules: { ...RULES, series: 'stages', rounds: 1, stages: [
    { name: '多图联赛', system: 'league', maps: largePool, teamSize: 1 },
  ] } }, 400);
  await api(ROOT, { ...payload, rules: { ...RULES, slots: [RULES.slots[0], RULES.slots[0]] } }, 400);
  await api(ROOT, { ...payload, rules: { ...RULES, slots: [{ country: '?', position: 4 }, RULES.slots[1]] } }, 400);
  await api(ROOT, { ...payload, rules: { ...RULES, slots: [RULES.slots[0]] } }, 400);
  await api(ROOT, { ...payload, rules: { ...RULES, slots: [], format: 'team2' }, seats: [...seats, ...seats] }, 400);
  assert.deepEqual(fixture.calls, []);
  const created = await api(ROOT, payload, 202);
  const path = ROOT + '/' + created.id;
  await api(path + '/replays', {}, 409);
  await api(path, undefined, 404, outsider);
  await api('/matches/' + created.id, undefined, 404);
  assert.equal((await api(ROOT + '/history')).matches[0].id, created.id);
  assert.deepEqual((await api(ROOT + '/history', undefined, 200, outsider)).matches, []);
  const waitForStart = Date.now() + 30_000;
  while (!state.games && Date.now() < waitForStart) await delay(40);
  const running = await api(path);
  assert.equal(running.progress.current.index, 0);
  assert.equal(running.progress.tick, 600);
  assert.equal(running.progress.running, true);
  assert.equal(running.progress.broadcast.gameId, 'live-1');
  assert.doesNotMatch(JSON.stringify(running.progress), /source|EditedBot|orders|mine|enemies|internal-room|ticket/);
  await api(path + '/invite', { gameId: 'live-1' }, 404, outsider);
  await api(path + '/invite', { gameId: 'other' }, 409);
  await api(path + '/invite', { gameId: 'live-1', choices: [0] }, 400);
  await api(path + '/invite', { gameId: 'live-1' }, 403);
  firstGame.resolve();
  const poll = async () => {
    const deadline = Date.now() + 30_000;
    let match;
    do {
      await delay(80);
      match = await api(path);
    } while ((match.status === 'running' || match.progress?.running) && Date.now() < deadline);
    assert.equal(match.status, 'ready', JSON.stringify(match.cancellation));
    assert.ok(!match.progress?.running);
    return match;
  };
  const match = await poll();
  assert.deepEqual(state.opponents, Array(4).fill('adaptive'));
  const calls = fixture.calls.length;
  const first = match.simulation;
  assert.equal(first.summary.games.length, 2);
  assert.equal(first.summary.standings[0].points, 3);
  const [left, right] = match.players.map((p: { runId: string }) => path + '/players/' + p.runId);
  await api(path + '/invite', { gameId: 'live-1' }, 409);
  const bots = path + '/bots', runId = match.players[0].runId;
  await api(bots, undefined, 404, outsider);
  await api(bots, { runId, publish: true }, 404, outsider);
  await api(bots, { runId: randomUUID(), publish: true }, 404);
  await api(bots, { runId, source: 'malicious', publish: true }, 400);
  assert.equal((await api(bots)).items.length, 2);
  const published = await api(bots, { runId, publish: true });
  assert.match(published.items[0].label, /mastra · 单挑联赛/);
  assert.doesNotMatch(JSON.stringify(published), /source|EditedBot|\.js|controllerId/);
  assert.ok((await api(bots)).items[0].published);
  assert.equal(published.items[1].published, false);
  assert.equal((await api(bots, { runId, publish: false })).items[0].published, false);
  const events = (await api(left)).events;
  const batch = events.find((event: { type: string }) => event.type === 'benchmark');
  assert.equal(batch.matches.length, 2);
  const download = '/tests/' + batch.matches[0].replayId;
  await api(left + download);
  await api(right + download, undefined, 404);
  await api(left + download, undefined, 404, outsider);
  await api(left + '/source', undefined, 404, outsider);
  const report = await api(left + download + '?review=1');
  assert.ok(report.samples.length && !report.recording);
  const recording = path + '/replays/' + first.id + '/' + first.summary.games[0].replayId;
  await api(recording);
  await api(recording, undefined, 404, outsider);
  await api(path + '/replays/' + first.id + '/' + batch.matches[0].replayId, undefined, 404);
  state.failOn = state.games + 2;
  const changed = { ...RULES, maps: [RULES.maps[1]], slots: [...RULES.slots].reverse() };
  await api(path + '/replays', { seed: 0, rules: changed }, 202);
  const partial = await poll();
  assert.equal(partial.simulation.incomplete, true);
  assert.equal(partial.simulation.previousId, first.id);
  assert.match(partial.progress.error, /测试连接断开/);
  assert.equal(partial.progress.tick, 0);
  assert.equal(partial.simulation.summary.games.length, 1);
  const saved = path + '/replays/' + partial.simulation.id + '/' + partial.simulation.summary.games[0].replayId;
  const before = await api(saved);
  const resume = { resumeId: partial.simulation.id };
  const attempts = state.games;
  await api(path + '/replays', { resumeId: first.id }, 409);
  await api(path + '/replays', { ...resume, seed: 1 }, 400);
  await api(path + '/replays', { ...resume, rules: RULES }, 400);
  await api(path + '/replays', resume, 404, outsider);
  state.online = false;
  await api(path + '/replays', resume, 503);
  state.online = true;
  await api(path + '/replays', resume, 202);
  const resumed = await poll();
  assert.equal(resumed.simulation.id, partial.simulation.id);
  assert.equal(resumed.simulation.previousId, first.id);
  assert.equal(resumed.simulation.createdAt, partial.simulation.createdAt);
  assert.equal(resumed.simulation.seed, 0);
  assert.deepEqual(resumed.simulation.summary.rules, changed);
  assert.ok(!resumed.simulation.incomplete);
  assert.equal(state.games, attempts + 1);
  assert.equal(resumed.simulation.summary.games.length, 2);
  assert.deepEqual(resumed.simulation.summary.games[0], partial.simulation.summary.games[0]);
  assert.equal(await api(saved), before);
  await api(path + '/replays', resume, 409);
  await api(path + '/replays', { seed: 42, rules: { ...RULES, series: 'cup', rounds: 1 } }, 202);
  const rematch = await poll();
  assert.equal(rematch.simulation.seed, 42);
  assert.equal(rematch.simulation.previousId, partial.simulation.id);
  assert.equal(rematch.simulation.summary.games.length, 1);
  await api(recording);
  assert.equal(fixture.calls.length, calls);
  state.online = false;
  await api(path + '/replays', {}, 503);
  await api(recording);

  // 单人实验台与比赛共用模型路由，长时间的手动对照只返回任务标识。
  state.online = true;
  const run = await api('/runs', { game: RA2_GAME, ...seats[0] }, 202);
  const runPath = '/runs/' + run.id;
  const deadline = Date.now() + 30_000;
  let task = await api(runPath);
  while (['queued', 'running'].includes(task.run.status) && Date.now() < deadline) {
    await delay(120);
    task = await api(runPath);
  }
  assert.equal(task.run.status, 'completed', task.run.error);
  await api(runPath + '/tests', { mode: 'duel' }, 400);
  await api(runPath + '/tests', { mode: 'marshal' }, 503);
  const batchInfo = await api(runPath + '/tests', { mode: 'classic', seed: 0xffffffff }, 202);
  assert.equal(batchInfo.running, true);
  assert.equal(batchInfo.matches, undefined);
  do {
    await delay(50);
    task = await api(runPath);
  } while (task.simulating && Date.now() < deadline);
  assert.equal(task.simulating, false);
  const result = task.events.find((event: { type: string }) => event.type === 'simulation').data;
  assert.equal(result.matches.length, 2);
  assert.equal(result.matches[1].seed, 0);
  assert.deepEqual(state.opponents.slice(-2), ['classic', 'classic']);
  await api(runPath + '/tests/' + batchInfo.id);
  await api(runPath + '/tests/' + batchInfo.id, undefined, 404, outsider);
  const singleReview = runPath + '/tests/' + batchInfo.id + '?review=1';
  const review = await api(singleReview);
  assert.ok(review.samples.length && review.events.length);
  assert.equal(review.players[0].nickname, task.run.ai_name);
  assert.equal(review.players[1].nickname, '经典');
  assert.equal(review.recording, undefined);
  await api(singleReview, undefined, 404, outsider);
});
