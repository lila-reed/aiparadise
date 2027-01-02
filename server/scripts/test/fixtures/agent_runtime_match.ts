import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AGENT_EVENT, AGENT_LAB_API, COMPETITION_STATUS, SNAKE01_MATCH } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { AgentLab } from '../../features/agent_lab/agent_lab.js';
import { isChatGptLoggedIn } from '../../../lilanode/server/scripts/agent_tools/codex/accounts.js';
import { getAgentManager, initializeAgentManager } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { LLMConfig } from '../../../lilanode/server/scripts/llm_apis/config.js';
import { initializeLoginManager } from '../../login/login_manager.js';
import { getSqliteManager, initializeSqliteManager } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../../lilanode/server/scripts/sqlite/user.data.js';
import { initializeUploadManager } from '../../utility/upload_manager.js';
import { startAgentModelServer } from './agent_model_server.js';

const HOST = '127.0.0.1';
const PROFILE = 'deepseek';
const SEATS = ['mastra', 'codex'] as const;
const POLL_MS = 300;
const BOT_PROMPT = '只需完成一次最简可运行的 Bot，不追求质量。依次调用 get_game_spec、save_bot、submit_bot、finalize_bot，交卷后直接回复完成。不要额外优化。';

/** 两种入口共用比赛、提交和回放断言。仅手动入口能传入真实模型凭据。 */
export async function checkAgentMatch(context: TestContext, live?: { key: string; subscription?: string }) {
  const subscription = live?.subscription;
  const timeoutMs = live ? 210_000 : 60_000;
  const storageDirectory = await mkdtemp(join(tmpdir(), 'agent-match-'));
  const fixture = live ? undefined : await startAgentModelServer();
  const provider = (await LLMConfig.load()).getProvider(PROFILE).definition;
  if (fixture) {
    provider.client_urls = {
      completions: `${fixture.baseUrl}/chat/completions`, responses: `${fixture.baseUrl}/responses`, anthropic: '',
    };
  }
  context.after(async () => {
    await fixture?.close();
    await rm(storageDirectory, { recursive: true, force: true, maxRetries: 5 });
  });
  initializeSqliteManager(':memory:');
  initializeUploadManager(storageDirectory);
  initializeLoginManager();
  await initializeAgentManager({ storageDirectory: ':memory:', llmConfig: new LLMConfig([provider]) });
  const manager = getAgentManager();
  const catalog = manager.getGameCatalog();
  const game = catalog.games.get(SNAKE01_MATCH.gameId)!.get('standard')!;
  // 此测试在独立进程调整内存副本。真实请求关闭胜率门槛，离线脚本必须通过一局固定种子对照。
  game.matchesPerTest = live ? 0 : 1;
  game.maxSteps = 8;
  game.timeLimitSeconds = live ? 150 : 45;
  if (live) catalog.settings.prompts.task = BOT_PROMPT;
  catalog.settings.modelMaxRetries = 0;
  // 反转默认值，验证页面明确提交的席位设置优先。
  catalog.settings.agentRuntimes = { mastra: 'codex' };
  const db = getSqliteManager();
  const owner = db.createUser('match-owner', EUserRole.OrdinaryUser);
  const players = SEATS.map(name => db.createUser(name, EUserRole.AIAgent, {
    nickname: name, avatarPath: '', aiBaseId: PROFILE,
  }));
  const token = randomUUID();
  db.createLoginSession(token, owner.id);
  const admin = db.createUser('test-admin', EUserRole.SuperAdministrator);
  const key = live?.key ?? randomUUID();
  const rejected = fixture ? db.models.addKey(PROFILE, 'rejected', admin.id) : undefined;
  const keyId = db.models.addKey(PROFILE, key, admin.id);
  const apiRoute = { provider: PROFILE, model: provider.default_model };
  if (subscription) {
    assert.ok(await isChatGptLoggedIn(subscription));
    db.models.addSubscription(subscription, '测试订阅');
  }
  const routes = fixture ? [{ ...apiRoute, model: 'unavailable' }, apiRoute] : [apiRoute];
  db.models.setRoutes(players[0].id, routes);
  db.models.setRoutes(players[1].id, subscription ? [{ provider: 'codex:' + subscription, model: 'default' }] : routes);
  const lab = new AgentLab();
  const server = createServer(async (request, response) => {
    const result = await lab.handle(request, new URL(request.url!, `http://${HOST}`));
    response.writeHead(result.statusCode, result.headers).end(result.body);
  });
  try {
    await once(server.listen(0, HOST), 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const root = `http://${HOST}:${address.port}${AGENT_LAB_API.root}`;
    /** 走登录后的真实比赛接口，禁用重定向。 */
    const request = async (path: string, body?: object, expectedStatus?: number) => {
      const response = await fetch(root + path, {
        method: body ? 'POST' : 'GET', redirect: 'error',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      const data = await response.json();
      if (expectedStatus) assert.equal(response.status, expectedStatus, JSON.stringify(data));
      else assert.ok(response.ok, JSON.stringify(data));
      return data;
    };
    const api = (path: string, body?: object, status?: number) =>
      request('/' + AGENT_LAB_API.matches + path, body, status);
    const aiUserIds = players.map(player => player.id);
    const seats = [{ aiUserId: aiUserIds[0], runtime: 'mastra' },
      { aiUserId: aiUserIds[1], runtime: 'codex' }];
    if (fixture) {
      const options = await api('');
      assert.ok(options.aiUsers.every((user: { models: Record<string, string> }) => user.models.mastra && user.models.codex));
      await api('', { aiUserIds }, 400);
      await api('', { seats: [] }, 400);
      // 历史记录必须返回该次任务保存的参数，不受当前模型配置影响。
      const snapshot = { game: SNAKE01_MATCH.gameId, id: randomUUID() };
      const inputPath = (id: string) => '/' + AGENT_LAB_API.runs + '/' + id + '/' + AGENT_LAB_API.input;
      const missing = randomUUID();
      db.agentRuns.createAgentRun(snapshot.id, owner.id, players[0].id, 'mastra', snapshot.game, 'deepseek/test', 'mastra', JSON.stringify(snapshot));
      db.agentRuns.createAgentRun(missing, owner.id, players[0].id, 'mastra', snapshot.game, 'deepseek/test');
      assert.deepEqual(await request(inputPath(snapshot.id)), { input: snapshot });
      await request(inputPath(missing), undefined, 404);
      await api('', { seats: [{ ...seats[0], codexAccountId: 'offline' }] }, 400);
      await api('', { seats: [{ ...seats[1], provider: 'injected' }] }, 400);
    }
    const execution = { autoPlay: false, trainingConcurrency: 1, playback: 'live' };
    const match = await api('', { seats, configId: game.id, ...execution });
    console.log('比赛编号', match.id);
    const path = `/${match.id}`;
    const deadline = Date.now() + timeoutMs;
    let state;
    do {
      await delay(POLL_MS);
      state = await api(path);
    } while (state.status === COMPETITION_STATUS.running && Date.now() < deadline);
    for (const [index, player] of state.players.entries()) {
      const run = db.agentRuns.findAgentRun(player.runId, owner.id, match.id);
      const events = db.agentRuns.listAgentEvents(player.runId, 0, 1000);
      const calls = events.filter(e => e.type === AGENT_EVENT.toolCall).map(e => JSON.parse(e.data).toolName);
      console.log(player.runtime, player.status, calls.join(' → '), player.error ?? '');
      assert.equal(player.runtime, SEATS[index]);
      if (subscription) {
        assert.equal(player.subscription, index === 1);
        assert.ok(run?.model.startsWith(index === 1 ? 'codex:' : 'deepseek/'), run?.model);
      }
      assert.ok(run?.source_hash, player.error ?? '没有提交');
      for (const name of ['get_game_spec', 'save_bot', 'submit_bot', 'finalize_bot']) assert.ok(calls.includes(name), name);
      if (fixture) {
        assert.deepEqual(fixture.calls.filter(call => call.startsWith(player.runtime + ':')).slice(0, 4),
          ['bad-key', 'bad-model', 'bad-key', 'get_game_spec'].map(name => player.runtime + ':' + name));
        assert.equal(run.model, PROFILE + '/' + apiRoute.model);
        assert.ok(!JSON.stringify(events).includes(key));
        assert.deepEqual(calls, ['get_game_spec', 'save_bot', 'edit_bot', 'test_bot', 'submit_bot', 'finalize_bot']);
        const drafts = events.filter(e => e.type === AGENT_EVENT.candidate).map(e => JSON.parse(e.data).hash);
        assert.equal(drafts.length, 2);
        assert.notEqual(drafts[0], drafts[1]);
        assert.equal(run.source_hash, drafts[1]);
        assert.ok(events.some(e => e.type === AGENT_EVENT.benchmark && JSON.parse(e.data).passed));
      }
      assert.ok(events.some(e => e.type === AGENT_EVENT.finalized));
      if (player.runtime === 'codex') assert.ok(events.some(e => e.type === AGENT_EVENT.status && JSON.parse(e.data).threadId));
    }
    assert.equal(state.status, COMPETITION_STATUS.ready);
    assert.deepEqual(state.execution, execution);
    assert.equal(state.simulation, null);
    const start = await api(`${path}/replays`, { playback: 'simulate' }, 202);
    assert.ok(start.running);
    do {
      await delay(POLL_MS);
      state = await api(path);
    } while (state.progress?.running && Date.now() < deadline);
    const simulation = state.simulation;
    assert.ok(simulation, state.progress?.error);
    assert.equal((await api(path + '/view')).frame, null);
    assert.deepEqual(simulation.summary.botFailures, {});
    const replay = await api(`${path}/replays/${simulation.id}`);
    assert.equal(replay.players.length, SEATS.length);
    assert.ok(replay.turns.length > 0);
    const engineUrl = new URL('../../../resources/scripts/common/games/snake01/index.js', import.meta.url);
    const { SnakeGame, SnakeReplayDataset } = await import(engineUrl.href);
    const playback = SnakeGame.createReplay(SnakeReplayDataset.fromObject(replay));
    playback.start();
    for (let turn = 0; turn < replay.turnCount; turn++) playback.advanceTurn();
    assert.equal(playback.turnCount, simulation.summary.turns);
    assert.equal(playback.isReplayFinished, true);
    console.log('正式对局', match.id, simulation.id, replay.turns.length, '回合');
    if (fixture) {
      assert.ok(db.models.deleteKey(rejected!));
      assert.ok(db.models.deleteKey(keyId));
      assert.equal((await api('')).aiUsers.length, 0);
      await api('', { seats }, 400);
    }
  } finally {
    server.closeAllConnections();
    server.close();
    await lab.stop();
    await manager.stop();
    db.close();
  }
}
