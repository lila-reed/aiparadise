import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AGENT_LAB_API } from '../../resources/scripts/common/agent_lab_protocol.js';
import { TankPlayback, tankReplayGames } from '../../resources/scripts/common/games/tank/tank_match.js';
import { TANK_GAME } from '../../resources/scripts/common/games/tank/tank_protocol.js';
import { getAgentManager, initializeAgentManager } from '../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { AgentLab } from '../features/agent_lab/agent_lab.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { initializeUploadManager } from '../utility/upload_manager.js';
import { startAgentModelServer } from './fixtures/agent_model_server.js';

const HOST = '127.0.0.1';
const ROOT = '/' + AGENT_LAB_API.tankMatches;
const DUEL = { format: 'duel', arena: 'depot', rounds: 2 };

/** 假模型只在本机监听，但使用真正的两个运行时、工具、沙箱、比赛接口和录像。 */
test('坦克比赛与实验台按游戏、发起者隔离，双后端交卷后可换赛制重赛', { timeout: 100_000 }, async context => {
  const directory = await mkdtemp(join(tmpdir(), 'tank-agent-'));
  const source = await readFile(new URL('../../resources/scripts/common/games/tank/tank_bot_api.js', import.meta.url), 'utf8');
  const fixture = await startAgentModelServer({ source, className: 'Bot' });
  context.after(async () => {
    await fixture.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  const provider = (await LLMConfig.load()).getProvider('deepseek').definition;
  provider.client_urls = { completions: fixture.baseUrl + '/chat/completions', responses: fixture.baseUrl + '/responses', anthropic: '' };
  initializeSqliteManager(':memory:');
  initializeUploadManager(directory);
  initializeLoginManager();
  await initializeAgentManager({ storageDirectory: ':memory:', llmConfig: new LLMConfig([provider]) });
  const manager = getAgentManager();
  const db = getSqliteManager();
  const lab = new AgentLab();
  const server = createServer(async (request, response) => {
    const result = await lab.handle(request, new URL(request.url!, 'http://' + HOST));
    response.writeHead(result.statusCode, result.headers).end(result.body);
  });
  context.after(async () => {
    server.closeAllConnections();
    server.close();
    await lab.stop();
    await manager.stop();
    db.close();
  });
  const key = randomUUID();
  db.models.addKey('deepseek', key);
  const token = randomUUID();
  const outsider = randomUUID();
  const owner = db.createUser('tank-owner', EUserRole.OrdinaryUser);
  db.createLoginSession(token, owner.id);
  db.createLoginSession(outsider, db.createUser('spectator', EUserRole.OrdinaryUser).id);
  const seats = ['mastra', 'codex'].map(runtime => {
    const user = db.createUser('driver-' + runtime, EUserRole.AIAgent, { nickname: runtime, avatarPath: '', aiBaseId: 'deepseek' });
    db.models.setRoutes(user.id, [{ provider: 'deepseek', model: provider.default_model }]);
    return { aiUserId: user.id, runtime };
  });
  await once(server.listen(0, HOST), 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://' + HOST + ':' + address.port + AGENT_LAB_API.root;
  const api = async (path: string, body?: object, status = 200, session: string = token) => {
    const result = await fetch(base + path, {
      method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + session },
      body: body && JSON.stringify(body),
    });
    const text = await result.text();
    assert.equal(result.status, status, text.slice(0, 500));
    assert.ok(!text.includes(key));
    return JSON.parse(text);
  };
  await api(ROOT, undefined, 401, 'guest');
  const options = await api(ROOT);
  assert.equal(options.aiUsers.length, 2);
  assert.deepEqual(options.aiUsers[1].subscriptionRuntimes, [], '使用 Codex 后端不等于使用订阅');
  assert.ok((await api('/options')).games.some((game: { id: string }) => game.id === TANK_GAME));
  await api(ROOT, { rules: { ...DUEL, format: 'melee' }, seats }, 400);
  await api(ROOT, { rules: { ...DUEL, arena: 'secret' }, seats }, 400);
  await api(ROOT, { rules: DUEL, seats: [seats[0], seats[0]] }, 400);
  await api(ROOT, { rules: DUEL, seats: [seats[0], { ...seats[1], provider: 'untrusted' }] }, 400);
  await api(ROOT, { rules: DUEL, seats, trainingConcurrency: 0 }, 400);
  const execution = { trainingConcurrency: 1, playback: 'live', autoPlay: false };
  const { id } = await api(ROOT, { rules: DUEL, seats, ...execution }, 202);
  const path = ROOT + '/' + id;
  await api(path + '/replays', {}, 409);
  await api(path, undefined, 404, outsider);
  await api(path + '/view', undefined, 404, outsider);
  await api('/matches/' + id, undefined, 404);
  assert.deepEqual((await api('/matches/history')).matches, []);
  assert.deepEqual((await api(ROOT + '/history', undefined, 200, outsider)).matches, []);
  assert.equal((await api(ROOT + '/history')).matches[0].id, id);
  let match = await api(path);
  const deadline = Date.now() + 70_000;
  while (match.status === 'running' && Date.now() < deadline) {
    await delay(200);
    match = await api(path);
  }
  assert.equal(match.status, 'ready', JSON.stringify(match.cancellation));
  assert.deepEqual(match.execution, execution);
  assert.equal(match.simulation, null);
  assert.equal((await api(path + '/view')).frame, null);
  await api(path + '/replays', { playback: 'invalid' }, 400);
  assert.deepEqual(match.rules, DUEL);
  for (const [index, player] of match.players.entries()) {
    assert.equal(player.runtime, seats[index].runtime);
    const playerPath = path + '/players/' + player.runId;
    const events = (await api(playerPath)).events;
    assert.ok(events.some((event: { toolName?: string }) => event.toolName === 'test_bot'));
    assert.match((await api(playerPath + '/source')).source, /class EditedBot/);
    await api(playerPath + '/source', undefined, 404, outsider);
    await api('/runs/' + player.runId, undefined, 404);
    assert.ok(db.agentRuns.findAgentRun(player.runId, owner.id, id)?.source_hash);
  }
  const calls = fixture.calls.length;
  const series = await api(path + '/replays', { seed: 0 });
  assert.equal(series.summary.games.length, 2);
  const profile = await api('/profiles/' + seats[0].aiUserId + '/tank');
  assert.equal(profile.stats.entries, 1);
  assert.equal(profile.stats.games, 2);
  assert.equal(profile.stats.maps.reduce((sum: number, row: { games: number }) => sum + row.games, 0), 2);
  assert.equal(profile.stats.history[0].id, match.id);
  assert.equal(series.summary.games[0].seed, series.summary.games[1].seed);
  const replayPath = path + '/replays/' + series.id;
  await api(replayPath, undefined, 404, outsider);
  const games = tankReplayGames(await api(replayPath));
  for (const [index, game] of games.entries()) {
    const summary = series.summary.games[index];
    const playback = new TankPlayback(game);
    playback.seek(game.tick);
    assert.ok(playback.state?.result);
    assert.equal(playback.state.result.winnerTeam, summary.winnerTeam);
    assert.equal(playback.state.tick, summary.tick);
    assert.deepEqual(summary.botFailures, {});
  }
  await api(path + '/replays', { rules: { ...DUEL, format: 'league' } }, 400);
  const rematch = await api(path + '/replays', { rules: { format: 'team', rounds: 1, arena: 'maze' } });
  assert.deepEqual(rematch.summary.games[0].players, [0, -1, 1, -1]);
  assert.equal((await api(path)).simulation.id, rematch.id);
  assert.equal(rematch.previousId, series.id);
  assert.deepEqual(await api(replayPath + '/summary'), series);
  await api(replayPath + '/summary', undefined, 404, outsider);
  await api(path + '/replays/' + match.players[0].runId + '/summary', undefined, 404);
  const identical = await api(path + '/replays', { rules: DUEL, seed: series.seed });
  const stable = (value: unknown) => JSON.parse(JSON.stringify(value, (k, v) => k === 'decisions' ? undefined : v));
  assert.deepEqual(stable(identical.summary), stable(series.summary));
  const metrics = await api(path + '/metrics?simulation=' + series.id);
  assert.equal(metrics.overall.length, 2);
  assert.ok(metrics.overall.every((p: any) => p.timing.count && p.official === 2 && p.training));
  const trial = metrics.games.find((g: any) => g.kind === 'training');
  assert.ok(trial.replayId && trial.timing.count > 0);
  const trainingPath = path + '/players/' + trial.runId + '/tests/' + trial.replayId;
  await api(trainingPath, undefined, 404, outsider);
  assert.ok((await api(trainingPath)).formatVersion);
  assert.equal(identical.previousId, rematch.id);
  assert.deepEqual(await api(path + '/replays/' + identical.id), await api(replayPath));
  assert.equal(fixture.calls.length, calls, '切换赛制不额外请求模型');
  const run = await api('/runs', { ...seats[0], game: TANK_GAME }, 202);
  const runPath = '/runs/' + run.id;
  let result = await api(runPath);
  while (['queued', 'running'].includes(result.run.status) && Date.now() < deadline) {
    await delay(150);
    result = await api(runPath);
  }
  assert.equal(result.run.status, 'completed', result.run.error);
  await api(runPath + '/tests', { mode: 'solo' }, 400);
  const batch = await api(runPath + '/tests', { mode: 'melee', seed: 0xffffffff });
  assert.equal(batch.matches.length, 3);
  assert.equal(batch.matches[1].seed, 0);
  const practice = await api(runPath + '/tests/' + batch.id);
  assert.equal(tankReplayGames(practice)[0].players[0].nickname, 'mastra');

  const third = db.createUser('driver-three', EUserRole.AIAgent, { nickname: '独立选手', avatarPath: '', aiBaseId: 'deepseek' });
  db.models.setRoutes(third.id, [{ provider: 'deepseek', model: 'offline-third-model' }]);
  const league = await api(ROOT, {
    seats: [...seats, { aiUserId: third.id, runtime: 'mastra' }],
    rules: { format: 'league', rounds: 2, arena: 'fort' }, autoPlay: true, playback: 'simulate', trainingConcurrency: 2,
  }, 202);
  const leaguePath = ROOT + '/' + league.id;
  let tournament = await api(leaguePath);
  while ((tournament.status === 'running' || tournament.progress?.running) && Date.now() < deadline) {
    await delay(200);
    tournament = await api(leaguePath);
  }
  assert.equal(tournament.status, 'ready', JSON.stringify(tournament.cancellation));
  const modelCalls = fixture.calls.length;
  const leagueResult = tournament.simulation;
  assert.ok(leagueResult, tournament.progress?.error);
  assert.equal(leagueResult.summary.games.length, 6);
  assert.ok(leagueResult.summary.standings.every((player: { played: number }) => player.played === 4));
  const melee = await api(leaguePath + '/replays', { rules: { format: 'melee', rounds: 1, arena: 'depot' } });
  assert.equal(melee.summary.games[0].players.length, 3);
  assert.equal(melee.previousId, leagueResult.id);
  assert.equal(fixture.calls.length, modelCalls);
  assert.equal((await api(ROOT + '/history?offset=1')).matches[0].id, id);
  await api(leaguePath + '/replays/' + series.id, undefined, 404);
  await api(leaguePath + '/replays', { rules: DUEL }, 400);
});
