import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import auth from '../../config/auth.json';
import agentConfig from '../../config/interaction_agents.json';
import { getAgentManager, initializeAgentManager } from '../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { INTERACTION_SOCKET_PATH } from '../../resources/scripts/common/games/interaction/interaction_online_protocol.js';
import { HedbanzGame } from '../../resources/scripts/common/games/interaction/hedbanz/index.js';
import { UndercoverGame } from '../../resources/scripts/common/games/interaction/undercover/index.js';
import { InteractionAgents } from '../game/interaction/interaction_agents.js';
import { InteractionMatch, parseRoomSettings } from '../game/interaction/interaction_match.js';
import { interactionPlugin } from '../game/interaction/plugin.js';
import { saveAIProfile } from '../login/game_profiles.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { initializeUploadManager } from '../utility/upload_manager.js';

const TABLE = { mode: 'hedbanz', playerCount: 2, types: ['human', 'ai'], maxGuesses: 1, botDelay: 0 };
const HOST = '127.0.0.1';

test('互动房间拒绝没有账号、账号错位、重复账号及非真人房主', () => {
  for (const aiUserIds of [undefined, [], [null, null], [1, 2], [null, 0], [null, '2'], [null, 1.5]]) {
    assert.throws(() => parseRoomSettings({ ...TABLE, aiUserIds }), /AI/);
  }
  assert.throws(() => parseRoomSettings({ ...TABLE, types: ['ai', 'ai'], aiUserIds: [1, 2] }), /房主/);
  assert.throws(() => parseRoomSettings({ ...TABLE, playerCount: 3, types: ['human', 'ai', 'ai'], aiUserIds: [null, 2, 2] }), /同一/);
});

test('低难度猜词最多 12 人，卧底不受该限制，非法题材或难度不能开局', async () => {
  const table = { ...TABLE, types: Array(13).fill('human'), playerCount: 13, difficulty: 'easy' };
  assert.throws(() => parseRoomSettings(table), /12 人/);
  assert.equal(parseRoomSettings({ ...table, difficulty: 'hard' }).playerCount, 13);
  assert.equal(parseRoomSettings({ ...table, mode: 'undercover' }).playerCount, 13);
  assert.throws(() => parseRoomSettings({ ...table, difficulty: 'other' }), /难度/);
  assert.throws(() => parseRoomSettings({ ...table, topics: [] }), /题材/);
  const settings = parseRoomSettings({ ...table, difficulty: 'hard', topics: ['不存在的题材'] });
  await assert.rejects(InteractionMatch.create(settings, () => {}, () => {}), /题材/);
});

test('两个 SDK 仅访问本地模拟服务，登录房主可选角色并完成问答、结算和回放', { timeout: 45_000 }, async t => {
  const calls: { model: string; url: string; data: string }[] = [];
  const answers = ['没错啦！', { question: '我常在户外出现吗？', targetId: 'player-1' }, '离线模拟猜词', '这轮猜得好开心！'];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const data = Buffer.concat(chunks).toString();
    const { model } = JSON.parse(data);
    calls.push({ model, url: req.url!, data });
    if (req.headers.authorization !== 'Bearer offline-key') {
      res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":{"message":"bad key"}}');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (req.url === '/v1/chat/completions') {
      const delta = { role: 'assistant', content: JSON.stringify({ value: answers.shift() }) };
      for (const choice of [{ index: 0, delta, finish_reason: null }, { index: 0, delta: {}, finish_reason: 'stop' }]) {
        res.write('data: ' + JSON.stringify({ id: 'chatcmpl-local', object: 'chat.completion.chunk', choices: [choice] }) + '\n\n');
      }
      res.end('data: [DONE]\n\n');
    } else {
      const text = JSON.stringify({ value: '我更习惯在清晨见到它。' });
      const item = { type: 'message', id: 'msg_test', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] };
      const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
      for (const event of [
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id: 'resp_test', status: 'completed', output: [item], usage } },
      ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    }
  });
  await once(server.listen(0, HOST), 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const host = `${HOST}:${address.port}`;
  const origin = 'http://' + host;
  const provider = (await LLMConfig.load()).getProvider('deepseek').definition;
  provider.client_urls = { completions: origin + '/v1/chat/completions', responses: origin + '/v1/responses', anthropic: '' };
  initializeSqliteManager(':memory:');
  initializeUploadManager(tmpdir());
  initializeLoginManager();
  const db = getSqliteManager();
  await initializeAgentManager({ llmConfig: new LLMConfig([provider]), storageDirectory: ':memory:', loadGames: false });
  const manager = getAgentManager();
  const rooms = interactionPlugin(true).room!.create(server);
  server.on('upgrade', rooms.handleUpgrade);
  t.after(async () => {
    rooms.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await manager.stop();
    db.close();
  });
  const admin = db.createUser('admin-rooms', EUserRole.SuperAdministrator);
  const hostUser = db.createUser('owner', EUserRole.OrdinaryUser);
  const token = randomUUID();
  db.createLoginSession(token, hostUser.id);
  const ai = db.createUser('character', EUserRole.AIAgent, { nickname: '小岚', avatarPath: '/test.png', aiBaseId: 'deepseek' });
  const second = db.createUser('other', EUserRole.AIAgent);
  const rejected = db.models.addKey(provider.id, 'bad-key', admin.id);
  db.models.addKey(provider.id, 'offline-key', admin.id);
  const route = { provider: provider.id, model: 'mock-game' };
  db.models.setRoutes(ai.id, [route]);
  saveAIProfile(ai.id, {
    undercover: { persona: '冷峻的侦探', runtime: 'codex' },
    hedbanz: { persona: '热情的讲解员', runtime: 'auto' },
    werewolf: { persona: '', runtime: 'auto' },
    avalon: { persona: '', runtime: 'auto' },
  }, () => db.updateUserProfile(ai.id, '小岚', '女', '擅长观察'));
  const url = 'ws://' + host + INTERACTION_SOCKET_PATH;
  const socket = new WebSocket(url, { origin, headers: { Cookie: `${auth.tokenCookieName}=${token}` } });
  const messages = on(socket, 'message', { close: ['close'], signal: t.signal });
  const send = (type: string, fields: object = {}) => socket.send(JSON.stringify({ type, ...fields }));
  async function next(type: string, phase?: string) {
    for (;;) {
      const { value, done } = await messages.next();
      assert.ok(!done);
      const raw = value[0].toString();
      assert.doesNotMatch(raw, /offline-key|bad-key|冷峻的侦探|热情的讲解员|mock-game|擅长观察/);
      const data = JSON.parse(raw);
      if (data.type === 'error' && type !== 'error') assert.fail(data.message);
      if (data.type === type && (!phase || data.state?.phase === phase)) return data;
    }
  }
  assert.equal((await next('lobby')).aiEnabled, true);
  send('ai_users');
  const users = (await next('ai_users')).users;
  assert.deepEqual(users.find((user: { id: number }) => user.id === ai.id), {
    id: ai.id, name: '小岚', avatarPath: '/test.png', modes: ['undercover', 'hedbanz'],
  });
  for (const id of [hostUser.id, second.id]) {
    send('create', { settings: { ...TABLE, aiUserIds: [null, id] } });
    assert.match((await next('error')).message, /AI 用户/);
  }
  const settings = { ...TABLE, aiUserIds: [null, ai.id] };
  send('create', { settings: { ...settings, provider: 'untrusted', runtime: 'codex' } });
  const room = await next('room');
  const roomId = room.id;
  assert.deepEqual(room.settings, settings);
  assert.equal(room.seats[1].name, '小岚');
  assert.equal(room.seats[1].avatarPath, '/test.png');
  db.models.clearRoutes(ai.id);
  send('start', { roomId });
  assert.match((await next('error')).message, /模型连接/);
  db.models.setRoutes(ai.id, [route]);
  send('start', { roomId });
  const start = await next('state', 'ask_question');
  const matchId = start.matchId;
  function move({ state }: typeof start, value: unknown) {
    const { type, id } = state.self.request;
    send('move', { roomId, matchId, requestId: id, decision: { type, value } });
  }
  move(start, { question: '它常见吗？', targetId: null });
  const guess = await next('state', 'guess_word');
  assert.equal(guess.aiFallback, undefined);
  assert.equal(guess.state.qaHistory[0].answers[0].answer, '没错啦！');
  assert.equal(calls.length, 2, '首把密钥失效后使用同一账号的下一把密钥');
  assert.ok(calls.every(call => call.url === '/v1/chat/completions' && call.model === route.model));
  assert.match(calls[1].data, /热情的讲解员/);
  assert.doesNotMatch(calls[1].data, /冷峻的侦探/);
  db.models.deleteKey(rejected);
  move(guess, null);
  const answer = await next('state', 'answer_question');
  assert.equal(answer.state.self.request.question, '我常在户外出现吗？');
  move(answer, '否');
  const comment = await next('state', 'comment');
  move(comment, '继续加油！');
  const reflection = await next('state', 'reflection');
  assert.equal(reflection.state.rankings.length, 2);
  move(reflection, '我的感言');
  const end = await next('state', 'finished');
  assert.equal(end.aiFallback, undefined);
  assert.equal(end.state.guessHistory.at(-1).guess, '离线模拟猜词');
  send('export', { roomId, matchId });
  const replay = HedbanzGame.createReplay((await next('replay')).dataset);
  while (replay.advanceReplay()) { /* 只重放已确认动作，不再次推理。 */ }
  assert.equal(replay.getState().phase, 'finished');
  assert.equal(calls.length, 5);
  assert.match(calls[4].data, /rankings/);
  assert.ok(reflection.state.rankings.every(({ word }: { word: string }) => calls[4].data.includes(word)));
  assert.deepEqual(replay.getState().socialHistory.map(item => item.text), ['继续加油！', '我的感言', '这轮猜得好开心！']);

  // 独立验证另一玩法指定 Codex，复用同一账号而不复用人格或上下文。
  const game = new UndercoverGame({
    playerIds: ['a', 'b', 'c', 'd'], wordBank: [{ category: '饮品', words: ['咖啡', '绿茶'] }], undercoverCount: 1,
  });
  game.start();
  const agents = new InteractionAgents(manager);
  const speech = await agents.decide(ai.id, 'undercover', game.getState('a'), t.signal);
  assert.deepEqual(speech, { type: 'speak', value: '我更习惯在清晨见到它。' });
  assert.equal(calls.at(-1)?.url, '/v1/responses');
  assert.match(calls.at(-1)!.data, /冷峻的侦探/);
  assert.match(calls.at(-1)!.data, /具体特点/);
  assert.match(calls.at(-1)!.data, /换了说法也容易被怀疑/);
  assert.doesNotMatch(calls.at(-1)!.data, /热情的讲解员/);

  // 另一个账号订阅在前，模拟会话本身避免接触真实订阅，同时验证自动选择不重排账号的模型。
  db.models.addSubscription('offline', '本地测试订阅');
  db.models.setRoutes(second.id, [{ provider: 'codex:offline', model: 'default' }, { ...route, model: 'second-model' }]);
  const attempts: string[] = [];
  const routed = new InteractionAgents({
    candidates: manager.candidates.bind(manager),
    createRuntime(profile) {
      attempts.push([profile.aiUserId, profile.runtime, profile.provider, profile.model].join('/'));
      return {
        async createSession(definition) {
          assert.doesNotMatch(definition.instructions, /冷峻的侦探|热情的讲解员/);
          return { async generate() {
            return { text: profile.runtime === 'codex' ? '无效响应' : '{"value":"晨光里的老朋友。"}' };
          } };
        },
      };
    },
  });
  const otherSpeech = await routed.decide(second.id, 'undercover', game.getState('a'), t.signal);
  assert.equal(otherSpeech.value, '晨光里的老朋友。');
  assert.deepEqual(attempts, [
    `${second.id}/codex/codex:offline/default`,
    `${second.id}/mastra/${provider.id}/second-model`,
  ]);
  db.updateUserRole(second.id, EUserRole.OrdinaryUser);
  await assert.rejects(routed.decide(second.id, 'undercover', game.getState('a'), t.signal), /失效/);
  assert.equal(attempts.length, 2);
  socket.terminate();
});

test('无人在线时撤销 AI 操作，恢复时丢弃迟到回复，失败只代行一步', { timeout: 5000 }, async t => {
  const entered = Promise.withResolvers<AbortSignal>();
  const late = Promise.withResolvers<{ type: string; value: unknown }>();
  const changed = Promise.withResolvers<void>();
  let calls = 0;
  const match = await InteractionMatch.create(parseRoomSettings({ ...TABLE, aiUserIds: [null, 7] }),
    () => { if (match.snapshot('player-1').state.phase === 'guess_word') changed.resolve(); }, changed.reject, {
      async decide(id, mode, view, signal) {
        assert.equal(id, 7);
        assert.equal(mode, 'hedbanz');
        assert.equal(view.self?.playerId, 'player-2');
        if (++calls === 1) { entered.resolve(signal); return late.promise; }
        throw new Error('模拟连接不可用');
      },
    });
  t.after(() => match.stop());
  const { request } = match.snapshot('player-1').state.self!;
  match.move('player-1', { requestId: request!.id, decision: { type: 'ask_question', value: { question: '是生物吗？' } } });
  const signal = await entered.promise;
  match.pause();
  assert.equal(signal.aborted, true);
  match.resume();
  late.resolve({ type: 'answer_question', value: '过期回答' });
  await changed.promise;
  assert.equal(calls, 2);
  const snapshot = match.snapshot('player-1');
  assert.deepEqual(snapshot.aiFallback, { seat: 'player-2', count: 1 });
  assert.ok('qaHistory' in snapshot.state);
  assert.doesNotMatch(snapshot.state.qaHistory[0].answers[0].answer, /^(是|否)$/);
  assert.doesNotMatch(JSON.stringify(snapshot), /过期回答/);
});

test('模型忽略取消信号也能限时推进，达到座位上限后不再发请求', { timeout: 5000 }, async t => {
  const saved = { ...agentConfig };
  t.after(() => { Object.assign(agentConfig, saved); });
  agentConfig.turnTimeoutMs = 20;
  agentConfig.maxTurnsPerSeat = 1;
  const guess = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  let calls = 0;
  const match = await InteractionMatch.create(parseRoomSettings({ ...TABLE, aiUserIds: [null, 7] }), () => {
    const { state } = match.snapshot('player-1');
    if (state.self?.request?.type === 'guess_word') guess.resolve();
    if (state.self?.request?.type === 'answer_question') answer.resolve();
  }, error => assert.fail(String(error)), {
    decide() { calls++; return new Promise<never>(() => {}); },
  });
  t.after(() => match.stop());
  function move(value: unknown) {
    const request = match.snapshot('player-1').state.self!.request!;
    match.move('player-1', { requestId: request.id, decision: { type: request.type, value } });
  }
  move({ question: '是人造物品吗？' });
  await guess.promise;
  move(null);
  await answer.promise;
  assert.equal(calls, 1);
  assert.deepEqual(match.snapshot('player-1').aiFallback, { seat: 'player-2', count: 2 });
});
