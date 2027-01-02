import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { getAgentManager, initializeAgentManager } from '../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { AGENT_LAB_API } from '../../resources/scripts/common/agent_lab_protocol.js';
import { arenaStage } from '../../resources/scripts/common/games/shared/arena.js';
import { AgentLab } from '../features/agent_lab/agent_lab.js';
import { hashSource } from '../features/agent_lab/agent_workspace.js';
import { ArenaMatch } from '../features/agent_lab/arena_match.js';
import { ArenaProgram } from '../features/agent_lab/arena_program.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { initializeUploadManager } from '../utility/upload_manager.js';
import { startAgentModelServer } from './fixtures/agent_model_server.js';

/** 本机假模型贯穿注册、改稿、混战、封存、私训与复盘，完整使用真实沙箱。 */
test('两轮排名赛隔离历史版本和训练录像，赛后用不同阶段的 Bot 对战不影响总榜', { timeout: 100_000 }, async context => {
  const directory = await mkdtemp(join(tmpdir(), 'arena-lab-'));
  const source = await readFile(new URL('./fixtures/snake_agent_bot.js', import.meta.url), 'utf8');
  const fixture = await startAgentModelServer({ source, className: 'SnakeAgentBot',
    directSubmissionModels: ['direct-1', 'direct-2', 'direct-3', 'direct-4'] });
  const provider = (await LLMConfig.load()).getProvider('deepseek').definition;
  provider.client_urls = { completions: fixture.baseUrl + '/chat/completions', responses: fixture.baseUrl + '/responses', anthropic: '' };
  initializeSqliteManager(':memory:');
  initializeUploadManager(directory);
  initializeLoginManager();
  await initializeAgentManager({ storageDirectory: ':memory:', llmConfig: new LLMConfig([provider]) });
  const manager = getAgentManager(), db = getSqliteManager();
  const lab = new AgentLab();
  const server = createServer(async (request, response) => {
    const result = await lab.handle(request, new URL(request.url!, 'http://127.0.0.1'));
    response.writeHead(result.statusCode, result.headers).end(result.body);
  });
  const owner = db.createUser('offline-' + randomUUID(), EUserRole.OrdinaryUser);
  const archive = join(process.cwd(), '.bin', 'arena_snake01_' + owner.id + '_' + hashSource(owner.username).slice(0, 24));
  context.after(async () => {
    server.closeAllConnections();
    server.close();
    await lab.stop();
    await manager.stop();
    db.close();
    await fixture.close();
    for (const path of [directory, archive]) await rm(path, { recursive: true, force: true, maxRetries: 3 });
  });
  const key = randomUUID(), token = randomUUID(), outsider = randomUUID();
  db.models.addKey('deepseek', key);
  db.createLoginSession(token, owner.id);
  db.createLoginSession(outsider, db.createUser('outsider', EUserRole.OrdinaryUser).id);
  const seats = [1, 2, 3, 4].map(n => {
    const user = db.createUser('arena-' + n, EUserRole.AIAgent, { nickname: 'Bot' + n, avatarPath: '', aiBaseId: 'deepseek' });
    db.models.setRoutes(user.id, [{ provider: 'deepseek', model: 'offline-' + n }]);
    return { aiUserId: user.id, runtime: 'mastra' };
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + AGENT_LAB_API.root;
  const root = '/arenas/snake01';
  const api = async (path: string, body?: object, status = 200, session: string = token) => {
    const result = await fetch(base + path, { method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + session }, body: body && JSON.stringify(body) });
    const text = await result.text();
    assert.equal(result.status, status, text.slice(0, 500));
    assert.ok(!text.includes(key));
    return JSON.parse(text);
  };
  await api(root, undefined, 401, 'guest');
  const rules = (await api(root)).configurations[0].rules;
  const stage = { ...arenaStage(4, ['board'], rules), rounds: 1, minutes: 20 };
  const entry = { seats, name: '离线混战</script><script>throw 12345</script>$&', scoring: 'sum', stages: [stage, stage], seed: 123 };
  await api(root, { ...entry, seats: [...seats, seats[0]] }, 400);
  await api(root, { ...entry, stages: [{ ...stage, placementPoints: [3, 2] }] }, 400);
  await api(root, { ...entry, stages: [{ ...stage, maps: ['maze'] }] }, 400);
  await api(root, { ...entry, stages: [{ ...stage, minutes: 0 }] }, 400);
  await api(root, { ...entry, stages: [{ ...stage, turnLimit: 99999 }] }, 400);
  await api(root, { ...entry, stages: [{ ...stage, skipOpening: true }] }, 400);
  await api(root, { ...entry, trainingConcurrency: 0 }, 400);
  await api(root, { ...entry, trainingConcurrency: 1000 }, 400);
  await api(root, { ...entry, playback: 'unknown' }, 400);
  await api(root, { ...entry, stages: [{ ...stage, advance: 2 }] }, 400);
  await api(root, { ...entry, scoring: 'last', seats: seats.slice(0, 3),
    stages: [{ ...stage, system: 'single', melee: false }] }, 400);
  const { id } = await api(root, entry, 202);
  const path = root + '/' + id;
  await api(path, undefined, 404, outsider);
  await api('/arenas/tank/' + id, undefined, 404);
  await api(root, entry, 409);
  let result;
  do {
    await delay(220);
    result = await api(path);
  } while (['coding', 'playing', 'resuming'].includes(result.status));
  assert.equal(result.status, 'finished', JSON.stringify([result.error, result.runs.map((r: any) => [r.status, r.error])]));
  assert.equal(result.runs.length, 8);
  assert.equal(result.games.length, 2);
  assert.equal(result.tables.length, 2);
  await api(path + '/metrics', undefined, 404, outsider);
  const metrics = await api(path + '/metrics');
  assert.equal(metrics.tables.length, 2);
  assert.equal(metrics.overall.length, 4);
  assert.equal(metrics.programs.length, 8);
  assert.ok(metrics.programs.every((p: any) => p.lines && p.startedAt && p.submittedAt));
  assert.ok(metrics.overall.every((p: any) => p.tools.test_bot && p.training > 0 && p.timing.count > 0 && p.official === 2));
  assert.equal(metrics.overall.reduce((sum: number, row: any) => sum + row.training, 0),
    result.runs.reduce((sum: number, run: any) => sum + run.tests.length, 0));
  assert.doesNotMatch(JSON.stringify(metrics), /histogram|source_hash|class EditedBot/);
  await api(path + '/restart-opening', {}, 409);
  const profilePath = '/profiles/' + seats[0].aiUserId + '/snake01';
  await api(profilePath, undefined, 401, 'guest');
  const profile = await api(profilePath);
  assert.equal(profile.name, 'Bot1');
  assert.ok(profile.model.includes('offline-1'));
  assert.equal(profile.stats.entries, 1);
  assert.equal(profile.stats.games, 2);
  assert.equal(profile.stats.history[0].stages.length, 2);
  assert.equal((await api(profilePath, undefined, 200, outsider)).stats.games, 0);
  assert.equal((await api(profilePath.replace('snake01', 'tank'))).stats.entries, 0);
  assert.equal(result.totals.reduce((n: number, p: any) => n + p.played, 0), 8);
  assert.ok(result.runs.every((run: any) => run.hash && run.tests.length === 2 && run.limitSeconds === 1200 && run.pausedMs > 0));
  assert.ok(result.runs.slice(4).every((r: any) => r.inherited && r.tests.every((t: any) =>
    t.versions.filter((v: string) => v.startsWith('S1-')).length === 3)));
  const archived = await ArenaMatch.open(owner, 'snake01', id, 48000);
  const run = archived.record.runs[4];
  const program = new ArenaProgram(archived.record, run, archived.root, await archived.root.openChild(run.id), async () => {}, 4);
  const history = JSON.parse(program.history({ offset: 0 }).report);
  assert.equal(history.games.length, 1);
  assert.equal(history.available.length, 4);
  assert.ok(!JSON.stringify(history).includes('EditedBot'));
  await assert.rejects(program.setOpponents({ opponents: ['S2-P1'] }));
  await assert.rejects(program.setOpponents({ opponents: ['S1-P' + (run.player + 1)] }));
  await program.setOpponents({ opponents: history.available.slice(1, 2) });
  const review = (replayId: string) => program.review({ replayId, seat: 0, from: 0, count: 3 });
  await assert.rejects(review(result.runs[5].tests[0].replayId));
  await assert.rejects(review(result.games[1].replayId));
  assert.ok(JSON.parse((await review(result.games[0].replayId)).report).detail);
  assert.ok(JSON.parse((await review(run.tests[0].replayId)).report).detail);
  assert.deepEqual(await review('G1'), await review(result.games[0].replayId));
  assert.deepEqual(await review('T1'), await review(run.tests[0].replayId));
  await assert.rejects(review('G2'));
  await assert.rejects(review('T100'));
  program.observe('tool-call', { toolName: 'read_arena_replay', args: { replayId: 'G1', seat: 0, from: 0, count: 3 } });
  assert.equal(run.actions.at(-1)?.replayId, result.games[0].replayId);
  const losingTest = run.tests.find(game => game.stats[game.seat].survival < game.tick);
  if (losingTest) {
    const frame = JSON.parse((await review(losingTest.replayId)).report).detail.frames.at(-1);
    assert.equal(frame.turn, losingTest.stats[losingTest.seat].survival + 1);
    assert.equal(frame.targetAction.eliminated, true);
  }
  const initial = await api(path + '?through=0');
  assert.equal(initial.games.length, 1);
  assert.equal(initial.runs.length, 4);
  assert.equal(initial.tables.length, 1);
  assert.equal((await api(root)).matches[0].id, id);
  assert.equal((await api(root, undefined, 200, outsider)).matches.length, 0);
  assert.ok(!JSON.stringify(result).includes('class EditedBot'));
  const src = path + '/source/' + run.id;
  assert.match((await api(src)).source, /class EditedBot/);
  await api(src, undefined, 404, outsider);
  await api(src + '?hash=' + '1'.repeat(64), undefined, 404);
  const replay = path + '/replays/' + result.games[0].replayId;
  assert.equal((await api(replay)).players.length, 4);
  await api(replay, undefined, 404, outsider);
  await api(path + '/replays/' + run.id, undefined, 404);
  await api(path + '/resume', {}, 409);
  const calls = fixture.calls.length;
  const versions = await api(path + '/versions');
  assert.equal(versions.versions.length, 8);
  assert.ok(versions.versions.every((v: any) => v.version && v.nickname && !v.source));
  await api(path + '/versions', undefined, 404, outsider);
  const launch = { version: 'S2-P2', seat: 0, seed: 42 };
  const startBot = path + '/controllers';
  await api(startBot, launch, 404, outsider);
  await api(startBot, { ...launch, source: 'x' }, 400);
  await api(startBot, { ...launch, version: 'S1-P8' }, 400);
  await api(startBot, { ...launch, seat: -1 }, 400);
  const controller = await api(startBot, launch);
  assert.deepEqual(Object.keys(controller), ['id']);
  const step = root + '/controllers/' + controller.id;
  const position = { x: 3, y: 3 };
  const view = { snapshot: { players: [{ position, segments: [position], direction: 1 }],
    width: 10, height: 10, turnCount: 0, beans: [{ x: 4, y: 3 }] } };
  await api(step, view, 404, outsider);
  await api(step.replace('snake01', 'tank'), view, 404);
  assert.deepEqual(await api(step, view), { command: 1 });
  await api(step, { close: true }, 404, outsider);
  await api(step, { close: true });
  await api(step, view, 404);
  const duel = { versions: ['S1-P2', 'S2-P2', 'system'], seed: 5, map: 'board', stage: 0 };
  await api(path + '/exhibitions', { ...duel, versions: ['S1-P7', 'system'] }, 400);
  const exhibition = await api(path + '/exhibitions', duel);
  assert.deepEqual(exhibition.versions, duel.versions);
  assert.equal((await api(path + '/replays/' + exhibition.replayId)).players.length, 3);
  assert.deepEqual((await api(path)).totals, result.totals);
  const baseGame = result.games[0];
  const replayed = await api(path + '/exhibitions', {
    stage: 0, map: baseGame.map, seed: baseGame.seed, versions: baseGame.versions,
  });
  assert.notEqual(replayed.replayId, baseGame.replayId);
  for (const key of ['players', 'versions', 'stats', 'highlights', 'ranks', 'winnerTeam', 'tick']) {
    assert.deepEqual(replayed[key], baseGame[key]);
  }
  assert.equal((await api(path + '?through=0')).exhibitions.length, 0);
  assert.deepEqual((await api(path)).totals, result.totals);
  await api(path + '/archive', {}, 404, outsider);
  const portable = await fetch(base + path + '/archive', { method: 'POST', body: '{}',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token } });
  assert.equal(portable.status, 200);
  assert.match(portable.headers.get('Content-Disposition')!, /^attachment;/);
  const html = await portable.text();
  assert.ok(!html.includes(key) && !html.includes('class EditedBot') && !html.includes(entry.name));
  assert.ok(!html.includes('<script src=') && !html.includes('<link '));
  assert.match(html, /default-src 'none'/);
  const payload = JSON.parse(html.match(/<script id="arena-copy" type="application\/json">([^<]+)<\/script>/)![1]);
  assert.equal(payload.report.name, entry.name);
  assert.equal(payload.report.ownerKey, undefined);
  assert.deepEqual(payload.metrics, metrics);
  assert.equal(Object.keys(payload.replays).length, 20);
  const unpack = (value: string) => gunzipSync(Buffer.from(value, 'base64')).toString();
  assert.equal(JSON.parse(unpack(payload.replays[exhibition.replayId])).players.length, 3);
  assert.equal(hashSource(unpack(payload.sources[run.hash!])), run.hash);
  assert.equal(calls, fixture.calls.length);
  await api(path + '/stop', {}, 409);
  const { id: stopped } = await api(root, entry, 202);
  await api(root + '/' + stopped + '/stop', {}, 404, outsider);
  await api(root + '/' + stopped + '/stop', {});
  const paused = await api(root + '/' + stopped);
  assert.equal(paused.status, 'paused');
  assert.ok(paused.runs.every((r: any) => !['coding', 'queued'].includes(r.status)));
  await api(root + '/' + stopped + '/restart-opening', {}, 404, outsider);
  const next = await api(root + '/' + stopped + '/restart-opening', {}, 202);
  assert.notEqual(next.id, stopped);
  await api(root + '/' + next.id + '/stop', {});
  const restarted = await api(root + '/' + next.id);
  assert.equal(restarted.seed, paused.seed);
  assert.equal(restarted.games.length, 0);
  assert.ok(restarted.runs.every((r: any) => !paused.runs.some((old: any) => r.id === old.id)));
  const afterStop = fixture.calls.length;
  await delay(100);
  assert.equal(fixture.calls.length, afterStop);
  // 停表后重新分配离线模型，验证恢复时不会占用旧会话的并发名额。
  for (const [i, seat] of seats.entries()) db.models.setRoutes(seat.aiUserId, [{ provider: 'deepseek', model: 'resume-' + i }]);
  await api(root + '/' + stopped + '/resume', {}, 202);
  do {
    await delay(150);
    result = await api(root + '/' + stopped);
  } while (['coding', 'playing', 'resuming'].includes(result.status));
  assert.equal(result.status, 'finished', result.error);
  assert.equal(result.games.length, 2);
  for (const [i, seat] of seats.entries()) db.models.setRoutes(seat.aiUserId, [{ provider: 'deepseek', model: 'direct-' + (i + 1) }]);
  const { id: direct } = await api(root, { ...entry, scoring: 'last', stages: [{
    ...stage, system: 'league', melee: false, teamSize: 2, partnerMode: 'round',
    training: 0, knowledge: 0, reviews: 0, turnLimit: 2, maps: ['wide'],
  }] }, 202);
  do {
    await delay(150);
    result = await api(root + '/' + direct);
  } while (['coding', 'playing', 'resuming'].includes(result.status));
  assert.equal(result.status, 'finished', result.error);
  assert.ok(result.runs.every((r: any) => r.hash && !r.tests.length));
  assert.equal(result.games[0].draw.partners, 'round');
  assert.equal(result.games[0].tick, 2);
  assert.equal(result.tables[0].rows.length, 4);
  const manualStage = { ...stage, training: 0, knowledge: 0, reviews: 0, turnLimit: 2 };
  const { id: manual } = await api(root, { ...entry, autoPlay: false, trainingConcurrency: 1,
    stages: [{ ...manualStage, rounds: 2, intermission: { minutes: 20, every: 1 } },
      { ...manualStage, skipOpening: true }] }, 202);
  const manualPath = root + '/' + manual;
  do {
    await delay(150);
    result = await api(manualPath);
  } while (['coding', 'playing', 'resuming'].includes(result.status));
  assert.equal(result.status, 'ready', result.error);
  assert.equal(result.games.length, 0);
  assert.equal(result.runs.length, 4);
  assert.ok(result.runs.every((run: any) => run.status === 'finished'));
  assert.equal(result.trainingConcurrency, 1);
  assert.equal((await api(root)).matches.find((item: any) => item.id === manual).status, 'ready');
  const readyArchive = await ArenaMatch.open(owner, 'snake01', manual, 48000);
  assert.equal(readyArchive.snapshot(false).status, 'ready');
  assert.equal(readyArchive.snapshot(true).status, 'resuming', '开始正式赛后前端应继续轮询');
  await api(manualPath + '/resume', { playback: 'simulate' }, 202);
  do {
    await delay(150);
    result = await api(manualPath);
  } while (['coding', 'playing', 'resuming'].includes(result.status));
  assert.equal(result.status, 'finished', result.error);
  assert.equal(result.playback, 'simulate');
  assert.equal(result.games.length, 3);
  assert.equal(result.runs.length, 12);
  assert.equal(result.runs.filter((run: any) => run.stage === 0 && !run.afterRound).length, 4);
  assert.equal(result.runs.filter((run: any) => run.stage === 0 && run.afterRound === 1).length, 4);
  const { id: live } = await api(root, { ...entry, autoPlay: false,
    stages: [{ ...manualStage, turnLimit: 12 }] }, 202);
  const livePath = root + '/' + live;
  do {
    await delay(100);
    result = await api(livePath);
  } while (['coding', 'playing', 'resuming'].includes(result.status));
  assert.equal(result.status, 'ready', result.error);
  await api(livePath + '/resume', { playback: 'live' }, 202);
  let frame: any = null;
  const deadline = Date.now() + 30_000;
  while (!frame && Date.now() < deadline) {
    frame = (await api(livePath + '/view')).frame;
    if (!frame) await delay(30);
  }
  assert.ok(frame);
  assert.equal(frame.index, 0);
  assert.equal(frame.state.players.length, 4);
  await api(livePath + '/view', undefined, 404, outsider);
  const liveSnapshot = await api(livePath);
  assert.equal(liveSnapshot.viewFrame, undefined);
  do {
    await delay(100);
    result = await api(livePath);
  } while (['coding', 'playing', 'resuming'].includes(result.status) && Date.now() < deadline);
  assert.equal(result.status, 'finished', result.error);
  assert.equal((await api(livePath + '/view')).frame, null);
});
