import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { AvalonGame } from '../../resources/scripts/common/games/deduction/avalon/index.js';
import { deductionPlayerIds } from '../../resources/scripts/common/games/deduction/deduction_online_protocol.js';
import { DeductionMatch, parseRoomSettings } from '../game/deduction/deduction_match.js';
import { fallbackDeductionDecision, type DeductionView } from '../game/deduction/deduction_prompt.js';
import type { GameSpeech } from '../game/game_voice.js';
import { recording } from './fixtures/game_recording.js';

const ids = deductionPlayerIds(5);
const settings = { mode: 'avalon', playerCount: 5, aiUserIds: [null, null, null, null, 5], asrId: 8 };
const audio = recording();
const speech: GameSpeech = {
  listGameASR: () => [{ id: 8, name: '测试', model: 'mock' }],
  hasGameVoice: () => true,
  async transcribeGameAudio(id, data, format) {
    if (id !== 8 || format !== 'wav' || data.toString('base64') !== audio.data) throw new Error();
    return '真人转写';
  },
  async synthesizeGameVoice(id, text) { return Buffer.from(id + text); },
};

/** 同意组队并连续通过三次任务，确保进入刺杀前的阵营讨论。 */
function decide(view: DeductionView) {
  const request = view.self!.request!;
  if (request.type === 'speak') return { type: request.type, value: 'AI' + request.channel };
  if ('choices' in request) return { type: request.type, value: true };
  return fallbackDeductionDecision(view);
}

test('阿瓦隆语音转写进入 AI 视角，终局和回放仍按座位过滤刺杀私聊', async t => {
  let transcriptSeen = false;
  let failed = false;
  const match = new DeductionMatch(parseRoomSettings(settings), {
    speech, profiles: [], onFailure() { failed = true; }, onChange() {},
    agents: { async decide(_id, _mode, view) {
      if (view.speechHistory.some(s => s.text === '真人转写')) transcriptSeen = true;
      return decide(view);
    } },
  });
  t.after(() => match.pause());
  for (let step = 0; step < 150 && !match.finished; step++) {
    assert.equal(failed, false);
    const actor = ids.find(id => match.snapshot(id).state.self?.request)!;
    const view = match.snapshot(actor).state;
    const request = view.self!.request!;
    if (actor === ids[4]) {
      match.resume();
      await setImmediate();
    } else if (request.type === 'speak') {
      assert.ok(await match.voiceMove(actor, { requestId: request.id, audio }));
    } else {
      match.move(actor, { requestId: request.id, decision: decide(view) });
    }
  }
  assert.ok(match.finished && transcriptSeen);
  const spectator = match.spectatorSnapshot();
  assert.equal(spectator.voiceClips.length, 15);
  assert.ok(spectator.voiceClips.every(clip => clip.channel === 'public'));
  const evil = ids.filter(id => match.snapshot(id).state.self?.faction === 'evil');
  const good = ids.filter(id => !evil.includes(id));
  const privateClips = match.snapshot(evil[0]).voiceClips.filter(clip => clip.channel === 'private');
  assert.equal(privateClips.length, 2);
  for (const clip of privateClips) {
    for (const viewer of [...good, null]) assert.throws(() => match.replayAudio(viewer, clip.id), /无法重播/);
    for (const viewer of evil) assert.equal(match.replayAudio(viewer, clip.id).requestId, clip.requestId);
  }
  const aiSpeech = spectator.voiceClips.find(clip => clip.playerId === ids[4])!;
  assert.equal(match.replayAudio(null, aiSpeech.id).audio.data, Buffer.from('5AIpublic').toString('base64'));
  for (const id of ids) {
    const dataset = match.exportDataset(id);
    const visible = evil.includes(id);
    const whispers = dataset.actions.filter(a => a.type === 'decision' && privateClips.some(c => c.requestId === a.requestId));
    assert.equal(whispers.length, 2);
    for (const action of whispers) {
      assert.equal('audio' in action, visible);
      assert.ok(action.type === 'decision');
      assert.equal(Boolean(action.decision.value), visible);
    }
    const replay = AvalonGame.createReplay(dataset);
    while (replay.advanceReplay()) { /* 回放到结算 */ }
    assert.equal(replay.getState().winner, spectator.state.winner);
  }
});

test('转写中不能重复操作，断线取消后可重录，识别失败可改用文字', async t => {
  const delayed = Promise.withResolvers<string>();
  let calls = 0;
  const match = new DeductionMatch(parseRoomSettings(settings), {
    profiles: [], onChange() {}, onFailure() { assert.fail(); },
    agents: { async decide(_id, _mode, view) { return decide(view); } },
    speech: { ...speech, async transcribeGameAudio() {
      if (++calls === 1) return delayed.promise;
      throw new Error('private upstream failure');
    } },
  });
  t.after(() => match.pause());
  match.resume();
  await setImmediate();
  const actor = ids.find(id => match.snapshot(id).state.self?.request)!;
  const requestId = match.snapshot(actor).state.self!.request!.id;
  const text = { requestId, decision: { type: 'speak', value: '改用文字' } };
  await assert.rejects(match.voiceMove(actor, { requestId, audio: { ...audio, data: 'AAAA' } }), /WAV/);
  const pending = match.voiceMove(actor, { requestId, audio });
  assert.throws(() => match.move(actor, text), /重复/);
  await assert.rejects(match.voiceMove(actor, { requestId, audio }), /重复/);
  match.cancelVoice(actor);
  delayed.resolve('过期转写');
  assert.equal(await pending, false);
  await assert.rejects(match.voiceMove(actor, { requestId, audio }), /^Error: 语音识别失败/);
  match.move(actor, text);
  assert.equal(match.snapshot(actor).lastSpeech?.text, '改用文字');
  assert.ok(!match.snapshot(actor).voiceClips.some(c => c.requestId === requestId));
});

test('AI 只合成已开启的发言，合成失败保留文字并继续下一位', async t => {
  const calls: number[] = [];
  const firstRound = Promise.withResolvers<void>();
  const match = new DeductionMatch(parseRoomSettings({
    ...settings, aiUserIds: [1, 2, 3, 4, 5], aiVoices: [true, false, true, false, true],
  }, true), {
    speech: { ...speech, async synthesizeGameVoice(id) {
      calls.push(id);
      if (id === 3) throw new Error('private error');
      return Buffer.from('mock');
    } },
    profiles: [], agents: { async decide(_id, _mode, view) { return decide(view); } },
    onChange(game) {
      if (game.spectatorSnapshot().state.speechHistory.length === 5) {
        game.pause();
        firstRound.resolve();
      }
    },
    onFailure() { firstRound.reject(new Error('AI 推进失败')); },
  });
  t.after(() => match.pause());
  match.resume();
  await firstRound.promise;
  const frame = match.spectatorSnapshot();
  assert.deepEqual(calls.sort(), [1, 3, 5]);
  assert.deepEqual(frame.voiceClips.map(c => c.playerId).sort(), [ids[0], ids[4]]);
  assert.match(frame.voiceWarning!, /已保留文字/);
  assert.ok(frame.state.speechHistory.every(s => s.text === 'AIpublic'));
});

test('AI 刺杀讨论的合成语音和失败提示只对本次私聊成员可见', async t => {
  let whispers = 0;
  const complete = Promise.withResolvers<void>();
  const match = new DeductionMatch(parseRoomSettings({ ...settings, aiUserIds: [1, 2, 3, 4, 5] }, true), {
    speech: { ...speech, async synthesizeGameVoice(_id, text) {
      if (text === 'AIprivate' && ++whispers === 2) throw new Error('private upstream failure');
      return Buffer.from(text);
    } },
    profiles: [], agents: { async decide(_id, _mode, view) { return decide(view); } },
    onChange(game) { if (game.finished) complete.resolve(); },
    onFailure() { complete.reject(new Error('AI 推进失败')); },
  });
  t.after(() => match.pause());
  match.resume();
  await complete.promise;
  assert.equal(whispers, 2);
  const evil = ids.filter(id => match.snapshot(id).state.self?.faction === 'evil');
  const secret = match.snapshot(evil[0]).voiceClips.find(c => c.channel === 'private')!;
  assert.ok(secret);
  for (const id of [...ids, null]) {
    const frame = id ? match.snapshot(id) : match.spectatorSnapshot();
    const allowed = id !== null && evil.includes(id);
    assert.equal(Boolean(frame.voiceWarning), allowed);
    assert.equal(frame.voiceClips.some(c => c.id === secret.id), allowed);
    assert.equal(JSON.stringify(frame).includes('AIprivate'), allowed);
    const exported = JSON.stringify(match.exportDataset(id));
    assert.equal(exported.includes('AIprivate'), allowed);
    assert.equal(exported.includes(Buffer.from('AIprivate').toString('base64')), allowed);
  }
});
