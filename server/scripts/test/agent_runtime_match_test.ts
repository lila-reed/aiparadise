import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AGENT_EVENT, AGENT_LAB_API, COMPETITION_STATUS, SNAKE01_MATCH } from '../../resources/scripts/common/agent_lab_protocol.js';
import { AgentLab } from '../features/agent_lab/agent_lab.js';
import { isChatGptLoggedIn } from '../../lilanode/server/scripts/agent_tools/codex/accounts.js';
import { getAgentManager, initializeAgentManager } from '../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { initializeAIUserManager } from '../ai_user/ai_user_manager.js';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { initializeUploadManager } from '../utility/upload_manager.js';
import { startAgentModelServer } from './fixtures/agent_model_server.js';

/** 只有显式开启时，才允许两个 SDK 连接本机以外的模型。 */
const LIVE = process.env.AGENT_MATCH_LIVE === '1';
/** 本机操作员显式指定已登录账号，仅授权内存测试库的临时发起人。 */
const SUBSCRIPTION = LIVE ? process.env.AGENT_MATCH_SUBSCRIPTION : undefined;
const SCENARIO = SUBSCRIPTION ? 'DeepSeek API 与 Codex 订阅' : LIVE ? '真实 DeepSeek' : '本机模拟模型';
const HOST = '127.0.0.1';
const PROFILE = 'deepseek';
const SEATS = ['mastra', 'codex'] as const;
const POLL_MS = 300;
const TIMEOUT_MS = LIVE ? 210_000 : 60_000;
const BOT_PROMPT = '只需完成一次最简可运行的 Bot，不追求质量。依次调用 get_game_spec、save_bot、submit_bot、finalize_bot，交卷后直接回复完成。不要额外优化。';

test(`Snake01 双席位编程、提交和正式回放（${SCENARIO}）`, async context => {
  const storageDirectory = await mkdtemp(join(tmpdir(), 'agent-match-'));
  const fixture = LIVE ? undefined : await startAgentModelServer();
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
  initializeAIUserManager();
  await initializeAgentManager({ storageDirectory: ':memory:', llmConfig: new LLMConfig([provider]) });
  const manager = getAgentManager();
  const catalog = manager.getGameCatalog();
  const game = catalog.games.get(SNAKE01_MATCH.gameId)!.get('standard')!;
  // 此测试在独立进程调整内存副本。真实请求关闭胜率门槛，离线脚本必须通过一局固定种子对照。
  game.matchesPerTest = LIVE ? 0 : 1;
  game.maxSteps = 8;
  game.timeLimitSeconds = LIVE ? 150 : 45;
  if (LIVE) catalog.settings.prompts.task = BOT_PROMPT;
  catalog.settings.modelMaxRetries = 0;
  // 离线测试反转默认值，验证页面明确提交的席位设置优先。真实 API 测试仍覆盖旧协议。
  catalog.settings.agentRuntimes = LIVE ? { codex: 'codex' } : { mastra: 'codex' };
  const db = getSqliteManager();
  const owner = db.createUser('match-owner', EUserRole.OrdinaryUser);
  const players = SEATS.map(name => db.createUser(name, EUserRole.AIAgent, {
    nickname: name, avatarPath: '', aiBaseId: PROFILE,
  }));
  const token = randomUUID();
  db.createLoginSession(token, owner.id);
  const admin = db.createUser('test-admin', EUserRole.SuperAdministrator);
  const key = fixture ? randomUUID() : process.env.AGENT_MATCH_TEST_KEY;
  assert.ok(key, '真实测试需要为测试库提供 AGENT_MATCH_TEST_KEY');
  const rejected = fixture ? db.models.addKey(PROFILE, 'rejected', admin.id) : undefined;
  const keyId = db.models.addKey(PROFILE, key, admin.id);
  const apiRoute = { provider: PROFILE, model: provider.default_model };
  if (SUBSCRIPTION) {
    assert.ok(await isChatGptLoggedIn(SUBSCRIPTION));
    db.models.addSubscription(SUBSCRIPTION, '测试订阅');
  }
  const routes = fixture ? [{ ...apiRoute, model: 'unavailable' }, apiRoute] : [apiRoute];
  db.models.setRoutes(players[0].id, routes);
  db.models.setRoutes(players[1].id, SUBSCRIPTION ? [{ provider: 'codex:' + SUBSCRIPTION, model: 'default' }] : routes);
  const lab = new AgentLab();
  const server = createServer(async (request, response) => {
    const result = await lab.handle(request, new URL(request.url!, `http://${HOST}`));
    response.writeHead(result.statusCode, result.headers).end(result.body);
  });
  try {
    await once(server.listen(0, HOST), 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const root = `http://${HOST}:${address.port}${AGENT_LAB_API.root}/${AGENT_LAB_API.matches}`;
    /** 走登录后的真实比赛接口，禁用重定向。 */
    const api = async (path: string, body?: object, expectedStatus?: number) => {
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
    const aiUserIds = players.map(player => player.id);
    const seats = [{ aiUserId: aiUserIds[0], runtime: 'mastra' },
      { aiUserId: aiUserIds[1], runtime: 'codex' }];
    if (fixture) {
      const options = await api('');
      assert.ok(options.aiUsers.every((user: { models: Record<string, string> }) => user.models.mastra && user.models.codex));
      await api('', { seats, aiUserIds }, 400);
      await api('', { seats: [{ ...seats[0], codexAccountId: 'offline' }] }, 400);
      await api('', { seats: [{ ...seats[1], provider: 'injected' }] }, 400);
    }
    const match = await api('', { ...(LIVE && !SUBSCRIPTION ? { aiUserIds } : { seats }), configId: game.id });
    console.log('比赛编号', match.id);
    const path = `/${match.id}`;
    const deadline = Date.now() + TIMEOUT_MS;
    let state;
    do {
      await delay(POLL_MS);
      state = await api(path);
    } while (state.status === COMPETITION_STATUS.running && Date.now() < deadline);
    for (const [index, player] of state.players.entries()) {
      const run = db.findAgentRun(player.runId, owner.id, match.id);
      const events = db.listAgentEvents(player.runId, 0, 1000);
      const calls = events.filter(e => e.type === AGENT_EVENT.toolCall).map(e => JSON.parse(e.data).toolName);
      console.log(player.runtime, player.status, calls.join(' → '), player.error ?? '');
      assert.equal(player.runtime, SEATS[index]);
      if (SUBSCRIPTION) {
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
    const simulation = await api(`${path}/replays`, {});
    assert.deepEqual(simulation.summary.botFailures, {});
    const replay = await api(`${path}/replays/${simulation.id}`);
    assert.equal(replay.players.length, SEATS.length);
    assert.ok(replay.turns.length > 0);
    const engineUrl = new URL('../../resources/scripts/common/games/snake01/index.js', import.meta.url);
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
});
