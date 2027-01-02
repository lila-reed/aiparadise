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
import { RA2_GAME, RA2_REPLAY_VERSION, RA2_TOOLS } from '../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { getAgentManager, initializeAgentManager } from '../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { AgentLab } from '../features/agent_lab/agent_lab.js';
import { openingProgress, requestDiagnostic } from '../features/agent_lab/ra2_recovery.js';
import { trainingService } from '../features/agent_lab/ra2_training.js';
import { ra2RulesFor } from '../features/agent_lab/ra2_configuration.js';
import { AgentWorkspace, hashSource } from '../features/agent_lab/agent_workspace.js';
import { MatchArchive, type MatchRecord } from '../features/agent_lab/match_archive.js';
import { Ra2Intermissions, readRevisions } from '../features/agent_lab/ra2_intermission.js';
import { createRa2Runtime, readRa2Review, rejectedRa2Orders, verifyRa2Bot,
  type Ra2Recording, type Ra2Service, type PlayedGame } from '../features/agent_lab/ra2_simulation.js';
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
  const state = { online: false, games: 0, failOn: 0, opponents: [] as string[], hold: false, waiting: 0 };
  const service: Ra2Service = {
    async availability() {
      const maps = RULES.maps.map(id => ({ id, players: 2, title: id }));
      maps.push({ id: 'doubletrouble', players: 4, title: '超级大麻烦' });
      return { available: state.online, port: 1, maps, opponents: ['adaptive', 'classic'], message: 'offline' };
    },
    async play(_settings, seats, map, seed, _ticks, signal, onProgress, broadcast) {
      signal.throwIfAborted();
      if (state.hold) {
        state.waiting++;
        try { await delay(30_000, undefined, { signal }); } finally { state.waiting--; }
      }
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

test('训练队列以局计数，等待中取消不占房间，失败释放名额且不打乱顺序', async () => {
  const { service } = localService();
  const play = service.play;
  const started: number[] = [];
  const gate = Promise.withResolvers<void>();
  service.play = async (...args) => {
    const seed = args[3];
    started.push(seed);
    if (seed <= 2) await gate.promise;
    if (seed === 1) throw new Error('模拟断开');
    return play(...args);
  };
  const limited = trainingService(service, 2);
  const run = (seed: number, signal = new AbortController().signal) => limited.play(configuration.simulation, [
    { source: 'class EditedBot {}', team: 1, position: 0, country: 'americans' },
    { bot: 'adaptive', team: 2, position: 1, country: 'russians' },
  ], RULES.maps[0], seed, 900, signal);
  const cancel = new AbortController();
  const first = assert.rejects(run(1), /模拟断开/);
  const second = run(2);
  const third = assert.rejects(run(3, cancel.signal), /取消/);
  const more = [run(4), run(5)];
  cancel.abort(new Error('取消'));
  await third;
  assert.deepEqual(started, [1, 2]);
  gate.resolve();
  await Promise.all([first, second, ...more]);
  assert.deepEqual(started, [1, 2, 4, 5]);
  assert.equal((await run(6)).summary.seed, 6);
});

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

test('红警手动地址拒绝非法端口和非本机地址', async () => {
  const { normalizeRa2Address } = await import('../features/agent_lab/ra2_target.js');
  assert.throws(() => normalizeRa2Address('127.0.0.1:65536'), /本机地址/);
  assert.throws(() => normalizeRa2Address('http://example.org:3021'), /本机地址/);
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

test('旧档续编退回取消训练，校验草稿版本，保留陪练设置、已用额度与录像权限', async t => {
  const id = randomUUID();
  const workspace = await AgentWorkspace.open('ra2_test_records', id, 10000, true);
  t.after(() => rm(new URL('../../../.bin/ra2_test_records/' + id, import.meta.url), { recursive: true, force: true }));
  const hash = await workspace.writeDraft('class EditedBot {}');
  const replayId = randomUUID();
  const training = { map: 'xmp32s8', opponents: ['adaptive'] };
  const event = (type: string, data: object) => ({ type, data: JSON.stringify(data) });
  const events = [
    event('tool-call', { toolName: RA2_TOOLS.knowledge }),
    event('tool-call', { toolName: RA2_TOOLS.review }),
    event('tool-result', { args: training, result: { report: JSON.stringify(training) } }),
    event('benchmark', { hash, passed: false, report: '比赛已取消：模型中断' }),
    event('benchmark', { hash, passed: false, report: '对局已取消' }),
    event('benchmark', { hash, passed: true, matches: [{ replayId }] }),
  ];
  const restored = await openingProgress(workspace, 12345, events);
  assert.deepEqual([restored.batches, restored.knowledge, restored.reviews, restored.remainingMs], [1, 1, 1, 12345]);
  assert.deepEqual(restored.training, training);
  assert.equal(restored.passed, true);
  assert.deepEqual([...restored.recordings], [replayId]);
  await workspace.writeDraft('class NewBot {}');
  assert.equal((await openingProgress(workspace, 12345, events)).passed, false);
  const diagnostic = requestDiagnostic(new Error('private', { cause: { code: 'ECONNRESET', statusCode: 502, body: 'private' } }));
  assert.deepEqual(diagnostic, { name: 'Error', code: 'ECONNRESET', status: 502 });
});

test('同一轮保持原播放方式，下轮前可以更改，不改变已封存的赛制', async () => {
  const { service } = localService();
  const modes: string[] = [];
  const play = service.play;
  service.play = (...args) => {
    modes.push(args[10]?.playback ?? '');
    return play(...args);
  };
  const runtime = createRa2Runtime(configuration.simulation, service);
  const bots = Array.from({ length: 3 }, (_, i) => ({ nickname: 'Bot' + i, playerId: randomUUID(), source: 'class EditedBot {}' }));
  const rules = { ...RULES, rounds: 3, slots: [], roundRules: true, drawRules: true, playback: 'simulate' };
  let round = 0;
  const result = await runtime.simulateMatch(bots, '', rules, 900, 123, new AbortController().signal, {
    starting() {}, save: async () => {}, checkpoint: async () => {},
    beforeRound() { round++; },
    playback: () => round === 2 ? 'live' : 'simulate',
  });
  assert.deepEqual(modes, [...Array(3).fill('simulate'), ...Array(3).fill('live'), ...Array(3).fill('simulate')]);
  assert.equal(result.summary.rules.playback, 'simulate');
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

test('阶段改稿只邀请晋级者，实战版本可作黑盒陪练，续赛不重复发放时长与工具额度', async t => {
  const { service } = localService();
  const { play } = service;
  const signal = new AbortController().signal;
  const opening = { minutes: 15, training: 1, matchesPerTest: 1, opponents: true, reviews: 1, knowledge: 0 };
  const rules = ra2RulesFor({ ...RULES, slots: [], series: 'stages', stages: [
    { name: '小组', system: 'groups', groups: 2, teamSize: 1, advance: 2, maps: RULES.maps },
    { name: '决赛', system: 'league', teamSize: 1, rounds: 2, maps: RULES.maps,
      gameMode: 'standard', maxTicks: 900, timeoutRule: 'destroyed', opening,
      intermission: { ...opening, every: 1, training: 0, opponents: false } },
  ] }, 4);
  const record: MatchRecord = {
    id: randomUUID(), owner: 1, rules, createdAt: new Date().toISOString(), maxTurns: 3000,
    players: rules.slots.map((_, i) => ({
      id: i + 1, username: 'owner' + i, name: 'Bot' + i, avatarPath: null,
      input: { id: randomUUID() } as MatchRecord['players'][number]['input'],
    })),
  };
  const { archive } = await MatchArchive.create(RA2_GAME, record, 10000);
  t.after(() => archive.workspace.removeCompetition(record.id, 'ra2_matches', () => {}));
  const originals = record.players.map(p => ({ username: p.username, nickname: p.name, playerId: p.input.id,
    source: 'class EditedBot {} // PRIVATE-' + p.id }));
  const practice: string[] = [];
  service.play = (...args) => {
    const [, seats, map, , ticks, , , , , , room] = args;
    if ('source' in seats[0] && seats[0].source.endsWith('practice')) {
      assert.ok('source' in seats[1]);
      assert.equal(map, RULES.maps[1]);
      assert.equal(ticks, 900);
      assert.deepEqual(room, { gameMode: 'standard', timeoutRule: 'destroyed' });
      practice.push(seats[1].source);
    }
    return play(...args);
  };
  const runtime = createRa2Runtime(configuration.simulation, service);
  const simulation = await archive.createSimulation(true);
  const bots = originals.slice();
  const visited: number[] = [];
  const intermissions = new Ra2Intermissions({ simulationId: simulation.id, runs: [] }, archive, simulation.directory,
    rules, 42, bots, runtime.simulation, service, signal, async program => {
      const { run } = program;
      visited.push(run.player);
      const history = JSON.parse(program.history({ offset: 0 }).report);
      assert.doesNotMatch(JSON.stringify(history), /PRIVATE|source|recording/);
      assert.ok(run.player === 0 || run.player === 1);
      assert.equal(history.games.length, run.after);
      assert.equal(program.canUse(RA2_TOOLS.knowledge), false);
      assert.throws(() => program.consume(RA2_TOOLS.knowledge), /用完/);
      program.consume(RA2_TOOLS.review);
      assert.throws(() => program.consume(RA2_TOOLS.review), /用完/);
      const report = await program.review(new Set(), { replayId: history.games[0].replayId, section: 'overview' });
      assert.equal(JSON.parse(report.report).ownSeat, history.games[0].ownSeat);
      await assert.rejects(program.review(new Set(), { replayId: randomUUID(), section: 'events' }), /本任务/);
      if (run.after === 2) {
        assert.equal(history.standings.length, 4);
        assert.equal(history.standings[0].points, 3);
        const enemy = 'P' + (2 - run.player) + '-G0';
        const choose = (opponent: string) => program.setTraining({ opponents: [opponent], map: RULES.maps[1] });
        assert.throws(() => choose('P' + (run.player + 1) + '-G0'), /对手版本/);
        assert.throws(() => choose('P2-G2'), /对手版本/);
        assert.throws(() => program.setTraining({ opponents: [], map: 'other' }), /地图/);
        choose('adaptive');
        choose(enemy);
        const battle = await program.benchmark('class EditedBot {} // practice', 1, signal);
        assert.deepEqual(battle.matches[0].opponents, [enemy]);
        assert.doesNotMatch(battle.report, /PRIVATE|source|read_ra2_replay/);
        await assert.rejects(program.benchmark('extra', 2, signal), /额度/);
      } else {
        assert.equal(run.after, 3);
        assert.ok(history.games.every((g: { opponents: string[] }) => g.opponents.length === 0));
        assert.throws(() => program.setTraining({ opponents: [], map: '' }), /额度/);
        assert.match(program.previous!, /after 2/);
      }
      const source = program.previous + ' after ' + run.after;
      await program.workspace.writeFinal(source);
      run.hash = hashSource(source);
    }, () => {});
  const result = await runtime.simulateMatch(bots, '', rules, 3000, 42, signal, {
    starting() {}, save: simulation.saveGame, checkpoint: simulation.checkpoint,
    prepare: intermissions.prepare.bind(intermissions),
  });
  const games = result.summary.games as PlayedGame[];
  assert.equal(games.length, 4);
  assert.deepEqual(visited.sort(), [0, 0, 1, 1]);
  assert.deepEqual(practice.sort(), originals.slice(0, 2).map(p => p.source).sort());
  assert.deepEqual(games.at(-1)!.versions, ['P2-G3', 'P1-G3']);
  const log = await readRevisions(archive);
  const resumed = new Ra2Intermissions(log!, archive, simulation.directory, rules, 42, originals.slice(),
    runtime.simulation, service, signal, async () => assert.fail('已改稿的窗口不能重新分配'), () => {});
  for (const g of games) assert.deepEqual(resumed.versionsFor(g), g.versions);
  assert.deepEqual(await resumed.prepare(games[3], games.slice(0, 3), originals.slice()), games[3].versions);
});

test('新赛程按完整轮改稿，旧档按局改稿，续赛不重复发放', async t => {
  const opening = { minutes: 1, training: 0, matchesPerTest: 1, opponents: false, reviews: 0, knowledge: 0 };
  for (const scenario of [
    { system: 'swiss', count: 6, rounds: 3, roundRules: true, windows: [3, 9], invited: [6, 2] },
    { system: 'single', count: 8, rounds: 1, roundRules: true, windows: [12, 18], invited: [4, 2] },
    { system: 'ordinary', count: 4, rounds: 2, roundRules: true, windows: [6], invited: [4] },
    { system: 'league', count: 4, rounds: 1, roundRules: undefined, windows: [1, 2, 3, 4, 5], invited: [4, 4, 4, 4, 4] },
  ]) {
    const raw = scenario.system === 'ordinary' ? { ...RULES, slots: [], rounds: scenario.rounds, roundRules: scenario.roundRules,
      intermission: { ...opening, every: 1 } } : { ...RULES, slots: [], series: 'stages', stages: [{
      name: '比赛', system: scenario.system, teamSize: 1, rounds: scenario.rounds,
      maps: RULES.maps, roundRules: scenario.roundRules, intermission: { ...opening, every: 1 },
    }] };
    const rules = ra2RulesFor(raw, scenario.count);
    const record: MatchRecord = {
      id: randomUUID(), owner: 1, rules, createdAt: new Date().toISOString(), maxTurns: 3000,
      players: rules.slots.map((_, i) => ({
        id: i + 1, username: 'owner' + i, name: 'Bot' + i, avatarPath: null,
        input: { id: randomUUID() } as MatchRecord['players'][number]['input'],
      })),
    };
    const { archive } = await MatchArchive.create(RA2_GAME, record, 10000);
    t.after(() => archive.workspace.removeCompetition(record.id, 'ra2_matches', () => {}));
    const simulation = await archive.createSimulation(true);
    const bots = record.players.map(p => ({ username: p.username, nickname: p.name, playerId: p.input.id, source: 'class EditedBot {}' }));
    const { service } = localService();
    const runtime = createRa2Runtime(configuration.simulation, service);
    const signal = new AbortController().signal;
    const visits: { after: number; rounds?: number; player: number }[] = [];
    const log = { simulationId: simulation.id, runs: [] as import('../features/agent_lab/ra2_program.js').Ra2Revision[] };
    const makeIntermissions = (resume = false) => new Ra2Intermissions(log, archive, simulation.directory,
      rules, 42, bots.slice(), runtime.simulation, service, signal, async program => {
        assert.equal(resume, false, '续赛不能再次开放同一改稿窗口');
        const { run } = program;
        visits.push({ after: run.after, rounds: run.stageRounds, player: run.player });
        const source = 'class EditedBot {} // ' + run.after;
        await program.workspace.writeFinal(source);
        run.hash = hashSource(source);
      }, () => {});
    const breaks = makeIntermissions();
    const result = await runtime.simulateMatch(bots, '', rules, 3000, 42, signal, {
      starting() {}, save: simulation.saveGame, checkpoint: simulation.checkpoint, prepare: breaks.prepare.bind(breaks),
    });
    const games = result.summary.games as PlayedGame[];
    const windows = [...new Set(visits.map(v => v.after))];
    assert.deepEqual(windows, scenario.windows, scenario.system);
    assert.deepEqual(windows.map(after => visits.filter(v => v.after === after).length), scenario.invited);
    if (scenario.roundRules) assert.ok(visits.every(v => v.rounds === (v.after === scenario.windows[0] ? 1 : 2)));
    else assert.ok(visits.every(v => v.rounds === undefined));
    const resumed = makeIntermissions(true);
    for (const after of windows) {
      assert.deepEqual(await resumed.prepare(games[after], games.slice(0, after), bots.slice()), games[after].versions);
    }
  }
});

test('关闭训练仍在 QuickJS 中隔离检查交卷模块', async () => {
  const signal = new AbortController().signal;
  assert.equal(await verifyRa2Bot('export default class Valid { decide() { return {} } }', configuration.simulation, signal), true);
  await assert.rejects(verifyRa2Bot('export default class Invalid {}', configuration.simulation, signal));
  await assert.rejects(verifyRa2Bot('import fs from "node:fs"; export default class Invalid {}', configuration.simulation, signal));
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
  const { setRa2TestTarget } = await import('../features/agent_lab/ra2_target.js');
  t.after(setRa2TestTarget({ root: directory, port: 3021 }));
  const savedEnv = { AIPARADISE_BOT_DIR: process.env.AIPARADISE_BOT_DIR };
  process.env.AIPARADISE_BOT_DIR = join(directory, 'private');
  t.after(() => {
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const fixture = await startAgentModelServer({
    source: 'export default class Bot { decide() { return {build: []} } }', className: 'Bot', versionedEdits: true,
    directSubmissionModels: ['no-training'],
  });
  const provider = (await LLMConfig.load()).getProvider('deepseek').definition;
  provider.client_urls = { completions: fixture.baseUrl + '/chat/completions', responses: fixture.baseUrl + '/responses', anthropic: '' };
  initializeSqliteManager(':memory:');
  initializeUploadManager(directory);
  initializeLoginManager();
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
  const administrator = randomUUID();
  db.createLoginSession(administrator, db.createUser('ra2-administrator', EUserRole.SuperAdministrator).id);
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
  await api('/' + API.ra2Service, undefined, 403);
  await api('/' + API.ra2Service, { address: 'localhost:14008' }, 403);
  assert.equal((await api('/' + API.ra2Service, undefined, 200, administrator)).automaticAddress, 'http://127.0.0.1:3021');
  await api('/' + API.ra2Service, { address: 'http://example.test:3021' }, 400, administrator);
  assert.equal((await api(ROOT)).server.available, false);
  await api(ROOT, payload, 503);
  await api('/runs', { game: RA2_GAME, ...seats[0] }, 503);
  assert.equal((await api(ROOT + '/history')).matches.length, 0);
  state.online = true;
  await api(ROOT, { ...payload, port: 5000 }, 400);
  for (const trainingConcurrency of [0, 1.5, 13]) {
    await api(ROOT, { ...payload, rules: { ...RULES, trainingConcurrency } }, 400);
  }
  await api(ROOT, { ...payload, rules: { ...RULES, playback: 'live' } }, 503);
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
  assert.equal(fixture.calls.length, 0);
  // 模拟 GLM 一类无状态码的流式异常。重试必须在同一席位上进行，不应取消其他选手。
  const createSession = manager.createGameSession.bind(manager);
  let streamInterrupted = false;
  t.mock.method(manager, 'createGameSession', async (...args: Parameters<typeof createSession>) => {
    const session = await createSession(...args);
    if (!streamInterrupted && args[0].runtime === 'mastra') {
      streamInterrupted = true;
      t.mock.method(session, 'generate', async () => { throw new Error('unexpected stream end'); }, { times: 1 });
    }
    return session;
  });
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
  await api(path + '/playback', { playback: 'pause' }, 404, outsider);
  await api(path + '/playback', { playback: 'live' }, 409);
  await api(path + '/playback', { playback: 'simulate' });
  assert.equal((await api(path)).progress.nextPlayback, 'simulate');
  await api(path + '/playback', { playback: 'pause' });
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
  const paused = await poll();
  assert.equal(paused.simulation.incomplete, true);
  assert.equal(paused.simulation.summary.games.length, 1);
  assert.equal(state.games, 1);
  await api(path + '/replays', { resumeId: paused.simulation.id, playback: 'live' }, 503);
  await api(path + '/replays', { resumeId: paused.simulation.id, playback: 'simulate' }, 202);
  const match = await poll();
  assert.equal(match.simulation.id, paused.simulation.id);
  assert.deepEqual(match.simulation.summary.games[0], paused.simulation.summary.games[0]);
  assert.deepEqual(state.opponents, Array(4).fill('adaptive'));
  const calls = fixture.calls.length;
  const first = match.simulation;
  await api(path + '/restart-opening', {}, 409);
  await api(path + '/metrics', undefined, 404, outsider);
  const metrics = await api(path + '/metrics');
  assert.equal(metrics.overall.length, 2);
  assert.equal(metrics.games.filter((g: any) => g.kind === 'training').length, 4);
  assert.ok(metrics.programs.every((p: any) => p.lines && p.tools.test_bot === 1 && p.submissions === 1));
  assert.equal(first.summary.games.length, 2);
  const profile = await api('/profiles/' + seats[0].aiUserId + '/ra2');
  assert.equal(profile.stats.entries, 1);
  assert.equal(profile.stats.games, 2);
  assert.equal(profile.stats.maps.reduce((sum: number, row: { games: number }) => sum + row.games, 0), 2);
  assert.equal(profile.stats.history[0].id, match.id);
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
  await api(path + '/delete', { id: created.id }, 409);
  assert.equal(published.items[1].published, false);
  assert.equal((await api(bots, { runId, publish: false })).items[0].published, false);
  const events = (await api(left)).events;
  assert.equal(streamInterrupted, true);
  assert.equal(events.filter((event: { type: string }) => event.type === 'model-retry').length, 1);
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
  assert.deepEqual(resumed.simulation.summary.rules, { ...changed, roundRules: true, drawRules: true });
  assert.deepEqual(resumed.simulation.summary.rules, partial.simulation.summary.rules);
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
  assert.equal(rematch.simulation.summary.games.length, 3);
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

  // 同一份交卷的重赛不改稿，手动开赛仍保留改稿窗口。
  const opening = { minutes: 1, training: 1, matchesPerTest: 1, knowledge: 2, reviews: 4 };
  const custom = { ...payload, autoPlay: false, rules: { ...RULES, trainingConcurrency: 1, opening, intermission: { every: 1, ...opening } } };
  const runId2 = (await api(ROOT, custom, 202)).id;
  const revised = ROOT + '/' + runId2;
  const waitEnd = async () => {
    const end = Date.now() + 30_000;
    let view = await api(revised);
    while (view.live && Date.now() < end) { await delay(40); view = await api(revised); }
    assert.equal(view.live, false);
    assert.equal(view.status, 'ready', JSON.stringify(view.cancellation));
    assert.equal(view.progress?.error, undefined, view.progress?.error);
    return view;
  };
  const ready = await waitEnd();
  assert.equal(ready.simulation, null);
  assert.equal(ready.rules.trainingConcurrency, 1);
  const kickoff = { start: true, playback: 'simulate' };
  await api(revised + '/replays', kickoff, 404, outsider);
  await api(revised + '/replays', { ...kickoff, rules: RULES }, 400);
  await api(revised + '/replays', { start: true, playback: 'live' }, 503);
  await api(revised + '/replays', kickoff, 202);
  const edited = await waitEnd();
  await api(revised + '/replays', kickoff, 409);
  assert.equal(edited.simulation.summary.rules.playback, 'simulate');
  assert.deepEqual(edited.simulation.summary.games.map((g: { versions: string[] }) => g.versions), [
    ['P1-G0', 'P2-G0'], ['P2-G1', 'P1-G1'],
  ]);
  assert.equal(edited.revisions.runs.length, 2);
  for (const revision of edited.revisions.runs) {
    assert.equal(revision.status, 'completed');
    assert.equal(revision.trainingUsed, 1);
    assert.equal(revision.finalized, true);
    assert.notEqual(revision.hash, revision.inherited);
    const player = revised + '/players/' + revision.runId;
    assert.match((await api(player + '/source')).source, /EditedBot/);
    await api(player + '/source', undefined, 404, outsider);
  }
  const label = { title: '海岛季后赛', category: '冬季' };
  await api(revised + '/organize', label, 404, outsider);
  await api(revised + '/organize', { ...label, title: 'x'.repeat(65) }, 400);
  await api(revised + '/organize', label);
  const page = await api(ROOT + '/history?category=' + encodeURIComponent(label.category));
  assert.equal(page.matches.length, 1);
  assert.equal(page.matches[0].title, label.title);
  assert.equal(page.matches[0].playerCount, 2);
  assert.deepEqual(page.categories, [label.category]);
  const priorCalls = fixture.calls.length;
  await api(revised + '/replays', {}, 202);
  const unchanged = await waitEnd();
  assert.equal(unchanged.simulation.previousId, edited.simulation.id);
  assert.equal(unchanged.simulation.summary.games[0].versions, undefined);
  assert.equal(fixture.calls.length, priorCalls);
  await api(revised + '/delete', { id: runId2 }, 404, outsider);
  await api(revised + '/delete', { id: created.id }, 400);
  await api(revised + '/delete', { id: runId2 });
  await api(revised, undefined, 404);
  assert.deepEqual((await api(ROOT + '/history')).categories, []);
  assert.ok(!(await AgentWorkspace.list('ra2_matches')).includes(runId2));
  await api(recording);

  // 手动重赛同样可中止。历史完整赛程仍能打开。
  state.hold = true;
  async function waitForRoom() {
    const until = Date.now() + 15_000;
    while (!state.waiting && Date.now() < until) await delay(30);
    assert.ok(state.waiting);
  }
  await api(path + '/replays', {}, 202);
  await waitForRoom();
  await api(path + '/stop', {});
  assert.equal((await api(path)).live, false);
  assert.equal(state.waiting, 0);
  await api(recording);
  await api(path + '/delete', { id: created.id });

  // 两种后端均以零工具额度完成报名，服务端不为关闭的工具创建对局。
  const directUsers = ['mastra', 'codex'].map(runtime => {
    const user = db.createUser('direct-' + runtime, EUserRole.AIAgent, { nickname: runtime, avatarPath: '', aiBaseId: 'deepseek' });
    db.models.setRoutes(user.id, [{ provider: 'deepseek', model: 'no-training' }]);
    return { aiUserId: user.id, runtime };
  });
  const beforeStart = fixture.calls.length;
  const direct = await api(ROOT, { seats: directUsers, autoPlay: false, rules: {
    ...RULES, opening: { minutes: 1, training: 0, knowledge: 0, reviews: 0 },
  } }, 202);
  const directPath = ROOT + '/' + direct.id;
  const cutoff = Date.now() + 20_000;
  let noTraining = await api(directPath);
  while (noTraining.live && Date.now() < cutoff) { await delay(50); noTraining = await api(directPath); }
  assert.equal(noTraining.status, 'ready', JSON.stringify(noTraining.cancellation));
  assert.equal(state.waiting, 0);
  for (const lane of ['mastra', 'codex']) {
    const directCalls = fixture.calls.slice(beforeStart).filter(call => call.startsWith(lane + ':'));
    assert.deepEqual(directCalls, ['get_game_spec', 'save_bot', 'submit_bot', 'finalize_bot', 'final'].map(name => lane + ':' + name));
  }
  const archived = await MatchArchive.open(RA2_GAME, direct.id, 10000);
  for (const { input } of archived.record.players) {
    assert.equal(input.runOptions.matchesPerTest, 0);
    assert.ok(!['test_bot', 'set_ra2_training', 'read_ra2_replay', 'search_ra2_knowledge'].some(name => input.tools[name]));
  }
  await api(directPath + '/delete', { id: direct.id });

  // 六位报名者超过并发上限。中止应传递到所有 Agent、训练房间与排队席位。
  const extra = Array.from({ length: 4 }, (_, i) => {
    const user = db.createUser('ra2-extra' + i, EUserRole.AIAgent, { nickname: '补位' + i, avatarPath: '', aiBaseId: 'deepseek' });
    db.models.setRoutes(user.id, [{ provider: 'deepseek', model: 'offline-extra-' + i }]);
    return { aiUserId: user.id, runtime: 'mastra' };
  });
  const stopping = await api(ROOT, { ...custom, seats: seats.concat(extra), rules: { ...custom.rules, slots: [] } }, 202);
  const pausedPath = ROOT + '/' + stopping.id;
  await waitForRoom();
  assert.ok((await api(pausedPath)).players.some((p: { status: string }) => p.status === 'queued'));
  await api(pausedPath + '/stop', {}, 404, outsider);
  await api(pausedPath + '/delete', { id: stopping.id }, 409);
  await api(pausedPath + '/stop', {});
  assert.equal(state.waiting, 0);
  const stopped = await api(pausedPath);
  assert.equal(stopped.live, false);
  assert.ok(stopped.stopped);
  assert.ok(stopped.players.every((p: { status: string }) => p.status === 'interrupted'));
  // 沿用原席位、倒计时和工作区；中断的训练没有产出战报，不应令唯一一次训练额度失效。
  await api(pausedPath + '/restart-opening', {}, 404, outsider);
  await api(pausedPath + '/restart-opening', { seed: 1 }, 400);
  const newOpening = await api(pausedPath + '/restart-opening', {}, 202);
  assert.notEqual(newOpening.id, stopping.id);
  const newPath = ROOT + '/' + newOpening.id;
  await api(newPath + '/stop', {});
  const restarted = await api(newPath);
  assert.deepEqual(restarted.rules, stopped.rules);
  assert.ok(restarted.players.every((p: any, i: number) => p.runId !== stopped.players[i].runId));
  await api(newPath + '/delete', { id: newOpening.id });
  await api(pausedPath + '/resume-opening', {}, 404, outsider);
  await api(pausedPath + '/resume-opening', { seed: 1 }, 400);
  state.hold = false;
  const resumedOpening = await api(pausedPath + '/resume-opening', {}, 202);
  assert.equal(resumedOpening.resumed, 6);
  await api(pausedPath + '/resume-opening', {}, 409);
  let recovered;
  const until = Date.now() + 30_000;
  do {
    await delay(80);
    recovered = await api(pausedPath);
  } while (recovered.live && Date.now() < until);
  assert.equal(recovered.status, 'ready', JSON.stringify(recovered.cancellation));
  assert.equal(recovered.stopped, 0);
  assert.equal(recovered.simulation, null);
  for (const [i, seat] of recovered.players.entries()) {
    assert.equal(seat.runId, stopped.players[i].runId);
    assert.ok(seat.countdown.remainingMs <= stopped.players[i].countdown.remainingMs);
  }
  await api(pausedPath + '/resume-opening', {}, 409);
  state.hold = true;
  await api(pausedPath + '/delete', { id: stopping.id });
  await api(pausedPath + '/stop', {}, 404);

  // 专用杯赛也应在选手尚未交卷时停止，保留可分类、可删除的中断记录。
  const cupPath = '/' + API.ra2Cups;
  const early = await api(cupPath, { seats: extra.slice(1) }, 202);
  assert.equal((await api(cupPath)).cups[0].id, early.id);
  await api(cupPath + '/' + early.id + '/stop', {});
  assert.equal((await api(cupPath)).cups[0].id, early.id);
  await api(cupPath + '/' + early.id + '/delete', { id: early.id });
  const cup = await api(cupPath, { seats: extra.slice(1), maxTicks: 900, timeoutRule: 'remaining' }, 202);
  const cupId = cupPath + '/' + cup.id;
  await waitForRoom();
  await api(cupId + '/stop', {}, 404, outsider);
  await api(cupId + '/stop', {});
  const snapshot = await api(cupId);
  assert.equal(snapshot.live, false);
  assert.equal(snapshot.status, 'paused');
  assert.equal(snapshot.maxTicks, 900);
  assert.equal(snapshot.timeoutRule, 'remaining');
  assert.equal(state.waiting, 0);
  await api(cupId + '/organize', label);
  const catalog = await api(cupPath + '?category=' + encodeURIComponent(label.category));
  assert.deepEqual(catalog.cups.map((c: { title: string }) => c.title), [label.title]);
  assert.equal((await api(cupPath + '?category=')).cups.length, 0);
  await api(cupId + '/delete', { id: cup.id });
  assert.equal((await api(cupPath)).cups.length, 0);
});
