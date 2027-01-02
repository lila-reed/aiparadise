import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AGENT_LAB_API as API } from '../../resources/scripts/common/agent_lab_protocol.js';
import { RA2_CUP_MAP, RA2_GAME, RA2_REPLAY_VERSION } from '../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { getAgentManager, initializeAgentManager } from '../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { AgentLab } from '../features/agent_lab/agent_lab.js';
import { hashSource } from '../features/agent_lab/agent_workspace.js';
import { Ra2CupMatch } from '../features/agent_lab/ra2_cup_match.js';
import { Ra2CupProgram } from '../features/agent_lab/ra2_cup_program.js';
import { cupVersions } from '../features/agent_lab/ra2_publication.js';
import type { Ra2Service } from '../features/agent_lab/ra2_simulation.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { initializeUploadManager } from '../utility/upload_manager.js';

const HOST = '127.0.0.1';
const base = API.root + '/' + API.ra2Cups;
const source = (name: string, stage: string) => 'export default class Bot { /* private-' + name + '-' + stage + ' */ decide() { return {}; } }';

/** 两个边界替身只产生测试战报和工具请求。赛程、模型配置、计时、目录与权限均使用实际实现。 */
test('组队杯赛从三人报名到四队完赛，历史陪练隔离、硬时限、录像、续赛与归属', { timeout: 60_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'ra2-cup-'));
  const provider = (await LLMConfig.load()).getProvider('deepseek').definition;
  initializeSqliteManager(':memory:');
  initializeUploadManager(directory);
  initializeLoginManager();
  await initializeAgentManager({ storageDirectory: ':memory:', llmConfig: new LLMConfig([provider]) });
  const db = getSqliteManager(), manager = getAgentManager();
  db.models.addKey('deepseek', randomUUID());
  const token = randomUUID(), visitor = randomUUID();
  db.createLoginSession(token, db.createUser('cup-owner', EUserRole.OrdinaryUser).id);
  db.createLoginSession(visitor, db.createUser('cup-other', EUserRole.OrdinaryUser).id);
  const seats = ['A', 'B', 'C'].map(nickname => {
    const user = db.createUser('cup-' + nickname, EUserRole.AIAgent, { nickname, avatarPath: '', aiBaseId: 'deepseek' });
    db.models.setRoutes(user.id, [{ provider: 'deepseek', model: provider.default_model }]);
    return { aiUserId: user.id, runtime: 'mastra' };
  });
  let online = false, official = 0, simulation = 0, models = 0, sparring = 0;
  let earlySession: string | undefined;
  let recoverReplay: string | undefined;
  const release = Promise.withResolvers<void>();
  const failures: unknown[] = [];
  const service: Ra2Service = {
    async availability() {
      return { available: online, port: 1, maps: [{ id: RA2_CUP_MAP, title: '超级大麻烦', players: 4 }], opponents: ['adaptive'], message: 'offline' };
    },
    async play(settings, players, map, seed, ticks, signal, progress, broadcast) {
      signal.throwIfAborted();
      assert.equal(map, RA2_CUP_MAP);
      assert.deepEqual(players.map(p => p.country), ['?', '?', '?', '?']);
      assert.deepEqual(players.map(p => p.team), [1, 1, 2, 2]);
      const positions = players.map(p => p.position);
      assert.equal(new Set(positions).size, 4);
      assert.equal(positions[0] >> 1, positions[1] >> 1);
      assert.equal(positions[2] >> 1, positions[3] >> 1);
      for (const i of [1, 3]) assert.ok('bot' in players[i] && players[i].bot === 'adaptive');
      for (const player of players) {
        if ('source' in player) assert.equal(player.identity?.username, 'cup-' + player.identity?.nickname);
        else assert.equal(player.identity, undefined);
      }
      if (ticks === settings.practiceTicks) {
        assert.equal(broadcast, undefined);
        simulation++;
        if ('source' in players[2]) {
          sparring++;
          assert.match(players[2].source, /private-[ABC]-(L1|L2|G1|G2|G3)/);
        }
        await release.promise;
      } else {
        assert.equal(typeof broadcast, 'function');
        progress?.(300);
        if (++official === 2) throw new Error('联机中断，保留已完成场次');
      }
      const roster = players.map(({ position, team }) => ({ position, team, country: 'british' as const }));
      const summary = {
        map, title: map, seed, roster, tick: 900, tickRate: 15, winnerTeam: 1, reason: 'elimination',
        ranks: [1, 1, 2, 2], scores: [2, 1, 1, 1], botFailures: { 2: 'private-error' },
        stats: roster.map(() => ({ accepted: 10, rejected: 0, produced: 4, kills: 1, losses: 0, income: 1000, defeatedAt: null })),
      };
      const replay = { game: RA2_GAME, formatVersion: RA2_REPLAY_VERSION, summary, recording: 'RTS-LAB-test',
        samples: [{ tick: 0, players: roster }], events: [], commandCount: 0 } as const;
      return { summary, replay: { ...replay, samples: [...replay.samples], events: [
        { tick: 8, kind: 'rejected', reason: 'EXIT_BLOCKED', player: 1 },
        { tick: 15, kind: 'rejected', reason: 'EXIT_BLOCKED', player: 1 },
        { tick: 25, kind: 'rejected', reason: 'NO_WEAPON', player: 3 },
      ] } };
    },
  };

  // 持有每个席位的独立时钟，以便在模型生成期间精确模拟一个席位的截止点。
  const programs = new Map<string, Ra2CupProgram>();
  const configure = Ra2CupProgram.prototype.configure;
  t.mock.method(Ra2CupProgram.prototype, 'configure', function (this: Ra2CupProgram, input: Parameters<typeof configure>[0]) {
    programs.set(input.id, this);
    return configure.call(this, input);
  });
  // 只在本测试进程中装配离线模型，验证两轮之间实际拷贝的是自己最后提交的源码。
  const factory: typeof manager.createGameSession = async (input, bindings) => ({
    async generate(prompt, options) {
      try {
        models++;
        const call = async (tool: string, params = {}) => bindings.handlers![input.tools[tool].handler](params) as any;
        const stage = /当前阶段 (L1|L2|G1|G2|G3|F)/.exec(prompt)![1];
        const limit = stage === 'L1' ? 1200 : 900;
        assert.equal(input.runOptions.timeLimitSeconds, limit);
        assert.equal(input.defaultOptions.maxSteps, 0, '不以模型步数代替编程计时');
        assert.equal(bindings.countdown, undefined);
        assert.ok(Object.values(input.tools).every(t => !t.allowAfterTimeout));
        assert.match(input.instructions, /超级大麻烦/);
        assert.match(input.tools.submit_bot.description, /test_bot/);
        assert.doesNotMatch(JSON.stringify(input), /private-/);
        const time = await call('get_remaining_time');
        assert.ok(time.remainingMs <= limit * 1000 && time.remainingMs > 0);
        if (recoverReplay) {
          assert.equal(input.name, 'A');
          assert.match(prompt, /已使用训练 1 批/);
          assert.ok(time.remainingMs <= 540000);
          assert.equal((await call('read_bot')).source, source('A', 'L1'));
          const review = await call('read_ra2_replay', { replayId: recoverReplay, section: 'overview', player: 0, kind: '*' });
          assert.equal(JSON.parse(review.report).replayId, recoverReplay);
          await call('submit_bot', { summary: stage });
          await call('finalize_bot');
          return { text: '接续交卷' };
        }
        const history = JSON.parse((await call('list_cup_games')).report);
        const { games, opponents, myTeam } = history;
        if (stage === 'L2' && input.name === 'B') {
          if (!earlySession) {
            earlySession = input.id;
            await delay(40);
            return { text: '未找到改稿工具' };
          }
          const previous = programs.get(input.id)!.run.previousAttempt;
          assert.equal(previous?.id, earlySession);
          assert.notEqual(input.id, earlySession);
          assert.ok(previous && previous.remainingMs < 900000 && time.remainingMs <= previous.remainingMs);
          assert.match(prompt, /继续原计时/);
        }
        const plan = { topSeat: 'left', bottomSeat: 'right', picks: 'TBT', opponent: opponents.at(-1) };
        await assert.rejects(call('set_cup_plan', { ...plan, opponent: stage + '-' + myTeam }), /选择可用陪练/);
        await call('set_cup_plan', plan);
        await assert.rejects(call('read_ra2_replay', { replayId: randomUUID(), section: 'overview' }), /请选择/);
        if (stage === 'L1') {
          assert.deepEqual(opponents, ['adaptive']);
          assert.equal(games.length, 0);
        } else {
          const draft = await call('read_bot');
          assert.match(draft.source, new RegExp('private-' + input.name));
          if (stage === 'L2') {
            assert.equal(games.length, 6);
            assert.equal(opponents.length, 3);
            assert.equal(draft.source, source(input.name, 'L1'));
          } else {
            const rival = Number(/对手是第 (\d) 队/.exec(prompt)![1]);
            assert.ok(games.length >= 12);
            assert.deepEqual(opponents.slice(1), [...new Set<string>(games.flatMap((g: { teams: number[]; versions: string[] }) =>
              g.teams.includes(rival) && rival !== 4 ? [g.versions[g.teams.indexOf(rival)]] : []))]);
          }
          const replayId = games.find((g: { teams: number[] }) => !g.teams.includes(myTeam)).replayId;
          const review = await call('read_ra2_replay', { replayId, section: 'overview', player: 0, kind: 'unit:destroyed', fromTick: 0, offset: 0 });
          assert.doesNotMatch(review.report, /private-|RTS-LAB/);
          assert.equal(JSON.parse(review.report).items[0].players.length, 4);
        }
        await call('save_bot', { source: source(input.name, stage), summary: stage });
        const beforeTest = options?.prepareStep?.()?.activeTools;
        assert.ok(beforeTest && beforeTest.includes('test_bot'));
        assert.ok(!beforeTest.includes('submit_bot'));
        assert.equal(beforeTest.includes('finalize_bot'), stage !== 'L1');
        if (stage === 'G1') {
          // 沿用的有效提交不能让未实测的新稿绕过校验，失败后仍能继续正常训练。
          const inherited = programs.get(input.id)!.run.inherited;
          await assert.rejects(call('submit_bot', { summary: '新稿尚未实测' }), /通过对照测试/);
          assert.equal(programs.get(input.id)!.run.hash, inherited);
        }
        const result = await call('test_bot');
        assert.ok(options?.prepareStep?.()?.activeTools?.includes('submit_bot'));
        const report = JSON.parse(result.report);
        assert.equal(result.passed, true);
        assert.equal(report.wins, 2);
        assert.deepEqual(report.matches.map((m: { side: string }) => m.side), ['top', 'bottom']);
        assert.doesNotMatch(result.report, /private-/);
        const review = await call('read_ra2_replay', { replayId: report.matches[1].replayId, section: 'overview', player: 0, kind: '*' });
        assert.doesNotMatch(review.report, /private-error/);
        assert.deepEqual(JSON.parse(review.report).rejections, [{ EXIT_BLOCKED: 2 }, {}, { NO_WEAPON: 1 }, {}]);
        const filtered = await call('read_ra2_replay', { replayId: report.matches[1].replayId, section: 'events', player: 0, kind: '*', fromTick: 9, offset: 0 });
        assert.equal(JSON.parse(filtered.report).total, 2);
        if (stage === 'L2' && input.name === 'A') {
          // 草稿通过实测但在明确提交之前超时，只能沿用第一轮交卷版本。
          const clock = programs.get(input.id)!.clock!;
          t.mock.method(clock, 'snapshot', () => ({ remainingMs: 0, paused: false }));
          await assert.rejects(call('submit_bot', { summary: '迟到的提交' }), /时间已用完/);
          assert.ok(options?.abortSignal?.aborted);
          return { text: '结束' };
        }
        await call('submit_bot', { summary: stage });
        if (stage === 'L2' && input.name === 'C') {
          assert.equal(result.remainingBatches, 7);
          for (let i = 0; i < 6; i++) await call('test_bot');
          assert.ok(!options?.prepareStep?.()?.activeTools?.includes('submit_bot'), '同一版本不用重复提交');
          await call('save_bot', { source: source(input.name, stage) + '\n// 新稿', summary: '最后一批验证' });
          const last = await call('test_bot');
          assert.equal(last.remainingBatches, 0);
          assert.match(JSON.parse(last.report).advice, /训练已用完/);
          const available = options?.prepareStep?.()?.activeTools;
          assert.ok(available && !available.includes('test_bot'));
          for (const tool of ['submit_bot', 'read_ra2_replay', 'set_cup_plan', 'rollback_submission', 'finalize_bot']) {
            assert.ok(available.includes(tool), '实测批数耗尽后仍允许 ' + tool);
          }
          const replayId = JSON.parse(last.report).matches[0].replayId;
          const reviewed = await call('read_ra2_replay', { replayId, section: 'overview', player: 0, kind: '*' });
          assert.equal(JSON.parse(reviewed.report).replayId, replayId);
          assert.equal((await call('test_bot')).passed, false);
          assert.equal((await call('get_remaining_time')).remainingMs > 0, true);
          await call('set_cup_plan', plan);
        }
        await call('save_bot', { source: 'unsubmitted', summary: '不能替代已交版本' });
        await call('finalize_bot');
        await assert.rejects(call('set_cup_plan', plan));
        return { text: 'done' };
      } catch (error) { failures.push(error); throw error; }
    },
  });
  t.mock.method(manager, 'createGameSession', factory);
  const lab = new AgentLab(service);
  const server = createServer(async (q, r) => {
    const result = await lab.handle(q, new URL(q.url!, 'http://' + HOST));
    r.writeHead(result.statusCode, result.headers).end(result.body);
  });
  let id: string | undefined;
  t.after(async () => {
    release.resolve();
    await lab.stop();
    server.closeAllConnections();
    server.close();
    await manager.stop();
    db.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    if (id && /^[0-9a-f-]{36}$/.test(id)) await rm(new URL('../../../.bin/ra2_cups/' + id, import.meta.url), { recursive: true, force: true });
  });
  await once(server.listen(0, HOST), 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const api = async (path: string, body?: object, expected = 200, session: string = token) => {
    const response = await fetch('http://' + HOST + ':' + address.port + base + path, {
      method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    assert.equal(response.status, expected, text.slice(0, 300));
    return text === 'RTS-LAB-test' ? text : JSON.parse(text);
  };
  await api('', { seats }, 503);
  online = true;
  await api('', { seats: [seats[0], seats[0], seats[2]] }, 400);
  await api('', { seats, map: 'other' }, 400);
  assert.equal(models, 0);
  await api('', { seats, trainingConcurrency: 0 }, 400);
  id = (await api('', { seats, autoPlay: false, trainingConcurrency: 1 }, 202)).id as string;
  const path = '/' + id;
  type Snapshot = ReturnType<Ra2CupMatch['snapshot']> & { live: boolean };
  const poll = async (ready: (s: Snapshot) => boolean) => {
    const end = Date.now() + 20000;
    for (;;) {
      if (failures.length) throw failures[0];
      const match: Snapshot = await api(path);
      if (ready(match)) return match;
      if (Date.now() > end || match.status === 'paused') assert.fail('unexpected cup state: ' + match.stage + ' ' + match.error);
      await delay(30);
    }
  };
  await api(path, undefined, 404, visitor);
  await api(path + '/resume', {}, 409);
  await api(path + '/bots', undefined, 404, visitor);
  await api(path + '/invite', { gameId: 'other' }, 404, visitor);
  await api(path + '/invite', { gameId: 'other' }, 409);
  const waiting = await poll(state => state.runs.length === 3 && state.runs.every(run => 'paused' in run && run.paused));
  assert.equal((await api('')).cups[0].id, id);
  assert.equal((await api('', undefined, 200, visitor)).cups.length, 0);
  const paused = waiting.runs.map(run => run.remainingMs);
  await delay(70);
  assert.deepEqual((await api(path)).runs.map((r: { remainingMs: number }) => r.remainingMs), paused);
  assert.equal(simulation, 1, '三个选手的六场训练共用一个名额');
  release.resolve();
  const ready = await poll(state => state.status === 'ready' && !state.live);
  assert.equal(ready.games.length, 0);
  assert.equal(official, 0);
  assert.equal(models, 3);
  assert.equal((await api('')).cups[0].ready, true);
  await api(path + '/resume', { playback: 'live' }, 503);
  await api(path + '/resume', { playback: 'simulate' }, 202);
  const partial = await poll(state => state.status === 'paused');
  assert.equal(partial.games.length, 5);
  await api(path + '/restart-opening', {}, 409);
  assert.match(partial.error!, /联机中断/);
  assert.equal(models, 3);
  await api(path + '/resume', { seed: 1 }, 400);
  const stored = await Ra2CupMatch.open(id, 48000);
  const bad = structuredClone(stored.record);
  bad.games[0].top = bad.games[0].teams[1];
  await stored.root.writeMetadata('match.json', bad);
  await api(path + '/resume', {}, 202);
  const refused = await poll(state => state.status === 'paused');
  assert.match(refused.error!, /选边/);
  assert.equal(models, 3);
  await stored.root.writeMetadata('match.json', stored.record);
  await api(path + '/resume', {}, 202);
  const completed = await poll(state => state.status === 'finished');
  assert.equal(completed.games.length, 24);
  assert.equal(completed.series.length, 4);
  assert.equal(new Set(completed.podium).size, 4);
  assert.equal(completed.runs.length + 1, models);
  assert.equal(completed.runs.filter(r => r.previousAttempt).length, 1);
  assert.equal(official, 25);
  assert.equal(simulation, 2 * completed.runs.length + 14);
  const stats = await api(path + '/metrics');
  assert.equal(stats.tables.length, 6);
  assert.equal(stats.overall.length, 3);
  assert.equal(stats.games.filter((g: { kind: string }) => g.kind === 'training').length, simulation);
  assert.equal(stats.tables[1][2].training, 16);
  assert.equal(stats.programs.length, models);
  assert.doesNotMatch(JSON.stringify(stats), /histogram|private-|source_hash/);
  await api(path + '/metrics', undefined, 404, visitor);
  await api(path + '/restart-opening', {}, 409);
  assert.ok(sparring > 0);
  for (const run of completed.runs) {
    const expired = run.stage === 'L2' && run.team === 0;
    assert.equal(Boolean(run.finalized), !expired);
    assert.equal(run.timedOut, expired);
    assert.equal(run.hash, hashSource(source(completed.names[run.team], expired ? 'L1' : run.stage)));
    assert.equal(run.tests.length, run.stage === 'L2' && run.team === 2 ? 16 : 2);
    assert.equal(run.stage === 'L1', !run.inherited);
  }
  for (const game of completed.games) {
    assert.equal(game.roster[0].position >= 2, game.teams[0] === game.top);
    if (game.stage === 'L2') {
      const previous = completed.games.find(g => g.stage === 'L1' && g.index === game.index)!;
      assert.deepEqual(game.teams, [...previous.teams].reverse());
      assert.notEqual(game.top, previous.top);
    }
  }
  // 从完赛归档重新构造第一轮工具时，也不能倒看本轮、后续赛段或后续稿件。
  const archive = await Ra2CupMatch.open(id, 48000);
  const versions = cupVersions(archive);
  assert.equal(versions.length, completed.runs.length);
  assert.equal(new Set(versions.map(v => v.key)).size, versions.length);
  assert.ok(versions.some(v => v.label.startsWith('A · 组队杯赛 第一轮')));
  assert.ok(versions.some(v => v.label.includes('组队杯赛 决赛')));
  for (const v of versions) assert.equal(hashSource(await v.read()), v.hash);
  const second = archive.record.entrants[1];
  const originalName = second.name;
  try {
    second.name = archive.record.entrants[0].name;
    const labels = cupVersions(archive).map(v => v.label);
    assert.ok(labels.some(s => s.startsWith('A（cup-A） · 组队杯赛 第一轮')));
    assert.ok(labels.some(s => s.startsWith('A（cup-B） · 组队杯赛 第一轮')));
  } finally { second.name = originalName; }
  const first = archive.record.runs.find(r => r.stage === 'L1')!;
  const oldTools = new Ra2CupProgram(archive.record, first, archive.root, await archive.root.openChild(first.id), service, async () => {});
  assert.equal(await oldTools.initialSource(), undefined);
  assert.deepEqual(JSON.parse(oldTools.history().report).games, []);
  await assert.rejects(oldTools.review(new Set(), { section: 'overview', replayId: completed.games.at(-1)!.replayId }), /请选择/);
  for (const replay of [completed.games[0], completed.runs[1].tests[0]]) {
    const url = path + '/replays/' + replay.replayId;
    assert.equal(await api(url), 'RTS-LAB-test');
    assert.equal((await api(url + '?review=1')).recording, undefined);
    await api(url, undefined, 404, visitor);
  }
  // 封存後仍可由所有者查閱交卷快照與比賽輸出，其他登入者一律看不到這些資料。
  const archivedRun = completed.runs.find(r => r.stage === 'L1' && r.team === 0)!;
  const archivedSource = await api(path + '/players/' + archivedRun.id + '/source');
  assert.equal(archivedSource.hash, archivedRun.hash);
  assert.equal(archivedSource.source, source('A', 'L1'));
  await api(path + '/players/' + archivedRun.id + '/source', undefined, 404, visitor);
  await api(path + '/players/' + randomUUID() + '/source', undefined, 404);
  await api(path + '/players/not-an-id/source', undefined, 404);

  const archivedReplayId = completed.games[0].replayId;
  const replayUrl = path + '/replays/' + archivedReplayId;
  const previousWebOrigin = process.env.RA2_WEB_ORIGIN;
  const previousParentOrigin = process.env.RA2_PARENT_ORIGIN;
  try {
    process.env.RA2_WEB_ORIGIN = 'https://ra2.example.test';
    process.env.RA2_PARENT_ORIGIN = 'https://portal.example.test';
    const playable = await api(replayUrl + '?play=1');
    assert.equal(playable.webOrigin, 'https://ra2.example.test');
    assert.equal(playable.parentOrigin, 'https://portal.example.test');
    assert.equal(playable.recording, 'RTS-LAB-test');
    assert.deepEqual(playable.samples[0].players[0], { structures: 0, units: 0, losses: 0 });
    await api(replayUrl + '?play=1', undefined, 404, visitor);
  } finally {
    if (previousWebOrigin === undefined) delete process.env.RA2_WEB_ORIGIN;
    else process.env.RA2_WEB_ORIGIN = previousWebOrigin;
    if (previousParentOrigin === undefined) delete process.env.RA2_PARENT_ORIGIN;
    else process.env.RA2_PARENT_ORIGIN = previousParentOrigin;
  }
  const metrics = await api(replayUrl + '?metrics=1');
  assert.deepEqual(metrics.stats, completed.games[0].stats);
  await api(replayUrl + '?metrics=1', undefined, 404, visitor);
  await api(path + '/replays/' + randomUUID() + '?metrics=1', undefined, 404);
  await api(path + '/replays/' + randomUUID(), undefined, 404);
  await api(path + '/resume', {}, 409);
  // 在隔离测试归档中还原首轮实测完成、尚未交卷时进程中断的状态。
  const opening = structuredClone(stored.record);
  opening.status = 'paused';
  opening.autoPlay = false;
  delete opening.startedAt;
  opening.games = [];
  const interrupted = opening.runs.find(r => r.team === 0)!;
  interrupted.status = 'failed';
  delete interrupted.hash;
  delete interrupted.finalized;
  interrupted.remainingMs = 540000;
  await (await stored.root.openChild(interrupted.id)).writeDraft(source('A', 'L1'));
  recoverReplay = interrupted.tests[0].replayId;
  await stored.root.writeMetadata('match.json', opening);
  const beforeRecovery = models;
  await api(path + '/resume', {}, 202);
  const recovered = await poll(state => state.status === 'ready');
  assert.equal(models, beforeRecovery + 1);
  assert.equal(recovered.runs.at(-1)?.hash, hashSource(source('A', 'L1')));
  assert.deepEqual(failures, []);
});
