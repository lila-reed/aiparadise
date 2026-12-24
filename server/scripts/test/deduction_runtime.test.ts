import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import config from '../../config/deduction_agents.json';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { AvalonGame } from '../../resources/scripts/common/games/deduction/avalon/index.js';
import { WerewolfGame } from '../../resources/scripts/common/games/deduction/werewolf/index.js';
import { deductionPlayerIds } from '../../resources/scripts/common/games/deduction/deduction_online_protocol.js';
import { DeductionAgents } from '../game/deduction/deduction_agents.js';
import { DeductionMatch, parseRoomSettings } from '../game/deduction/deduction_match.js';
import { fallbackDeductionDecision } from '../game/deduction/deduction_prompt.js';
import { readGameProfiles, saveAIProfile } from '../login/game_profiles.js';

test('同一账号按推理玩法使用对应人格、SDK 和密钥，未轮到时不调用', async t => {
  initializeSqliteManager(':memory:');
  const db = getSqliteManager();
  t.after(() => db.close());
  const ai = db.createUser('deduction-test', EUserRole.AIAgent, { nickname: '小岚', avatarPath: '/test.png' });
  saveAIProfile(ai.id, {
    ...readGameProfiles(ai.id),
    werewolf: { persona: '追查票型', runtime: 'codex' },
    avalon: { persona: '偏好试探', runtime: 'mastra' },
  }, () => {});
  const sessions: string[] = [];
  const agents = new DeductionAgents({
    candidates: (id, runtime) => id !== ai.id ? [] : [1, 2].map(keyId => ({ provider: 'offline', model: runtime + '-model', keyId })),
    createRuntime(profile) {
      return { async createSession(definition) {
        sessions.push([profile.aiUserId, profile.provider, profile.runtime, profile.model, profile.keyId, definition.instructions].join('/'));
        return { async generate() {
          return { text: profile.keyId === 1 ? '无效回复' : '{"value":"先听听其他玩家的判断。"}' };
        } };
      } };
    },
  });
  assert.deepEqual(agents.list()[0].modes, ['werewolf', 'avalon']);
  for (const mode of ['werewolf', 'avalon'] as const) {
    const playerIds = deductionPlayerIds(6);
    const game = mode === 'werewolf' ? new WerewolfGame({ playerIds }) : new AvalonGame({ playerIds });
    game.start();
    const speaker = playerIds.find(id => game.getState(id).self?.request?.type === 'speak')!;
    const inactive = playerIds.find(id => !game.getState(id).self?.request)!;
    await assert.rejects(agents.decide(ai.id, mode, game.getState(inactive), t.signal), /当前没有/);
    const result = await agents.decide(ai.id, mode, game.getState(speaker), t.signal);
    assert.deepEqual(result, { type: 'speak', value: '先听听其他玩家的判断。' });
  }
  assert.equal(sessions.length, 4);
  for (const [index, session] of sessions.entries()) {
    const sdk = index < 2 ? 'codex' : 'mastra';
    assert.ok(session.startsWith(`${ai.id}/offline/${sdk}/${sdk}-model/${index % 2 + 1}/`));
    assert.match(session, index < 2 ? /追查票型/ : /偏好试探/);
    assert.doesNotMatch(session, index < 2 ? /偏好试探/ : /追查票型/);
  }
});

test('AI 重复唤醒、暂停和恢复时同一请求只提交一次，丢弃迟到结果并限时代行', { timeout: 5000 }, async t => {
  const oldTimeout = config.turnTimeoutMs;
  t.after(() => { config.turnTimeoutMs = oldTimeout; });
  const entered = Promise.withResolvers<AbortSignal>();
  const late = Promise.withResolvers<{ type: string; value: string }>();
  const changed = Promise.withResolvers<void>();
  const requests: string[] = [];
  const match = new DeductionMatch(parseRoomSettings({
    mode: 'avalon', playerCount: 5, aiUserIds: [null, 2, 3, 4, 5],
  }), {
    profiles: [],
    agents: {
      async decide(_id, _mode, view, signal) {
        requests.push(view.self!.request!.id);
        if (requests.length === 1) {
          entered.resolve(signal);
          return late.promise;
        }
        return new Promise<never>(() => {});
      },
    },
    onChange() { match.pause(); changed.resolve(); },
    onFailure() { changed.reject(new Error('对局异常关闭')); },
  });
  t.after(() => match.pause());
  const host = 'player-1';
  const first = match.snapshot(host).state.self!.request;
  if (first) match.move(host, { requestId: first.id, decision: { type: first.type, value: null } });
  const before = match.exportDataset().actions.length;
  match.resume();
  match.resume();
  const signal = await entered.promise;
  match.pause();
  assert.ok(signal.aborted);
  config.turnTimeoutMs = 20;
  match.resume();
  late.resolve({ type: 'speak', value: '已经失效的发言' });
  await Promise.race([changed.promise, delay(2000, undefined, { signal: t.signal }).then(() => assert.fail('未能限时代行'))]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  assert.equal(match.snapshot(host).aiFallbackCount, 1);
  assert.equal(match.exportDataset().actions.length, before + 1);
  assert.doesNotMatch(JSON.stringify(match.exportDataset()), /已经失效/);
});

test('狼人杀夜间不根据代行次数暴露 AI 是否正在使用私有技能', { timeout: 5000 }, async t => {
  const match = new DeductionMatch(parseRoomSettings({
    mode: 'werewolf', playerCount: 6, aiUserIds: [null, 2, 3, 4, 5, 6],
  }), {
    profiles: [],
    agents: { async decide() { throw new Error('模拟连接失败'); } },
    onChange: () => {},
    onFailure: () => assert.fail('对局异常关闭'),
  });
  t.after(() => match.pause());
  const host = 'player-1';
  for (let i = 0; i < 16; i++) {
    const frame = match.snapshot(host);
    if (!frame.privateAction) {
      assert.ok(frame.aiFallbackCount);
      return;
    }
    assert.equal(frame.aiFallbackCount, undefined);
    const request = frame.state.self?.request;
    if (request) {
      match.move(host, { requestId: request.id, decision: fallbackDeductionDecision(frame.state) });
    } else {
      match.resume();
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }
  assert.fail('首夜未结束');
});
