import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INTERACTION_MODE, INTERACTION_SEAT_TYPE } from '../../resources/scripts/common/games/interaction/interaction_online_protocol.js';
import { HedbanzDecisionType } from '../../resources/scripts/common/games/interaction/hedbanz/index.js';
import { InteractionMatch, parseRoomSettings } from '../game/interaction/interaction_match.js';
import type { GameSpeech } from '../game/interaction/interaction_voice.js';
import type { PlayerProfile } from '../game/interaction/interaction_prompt.js';

function recording() {
  const samples = 160;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24); wav.writeUInt32LE(32_000, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  return { mimeType: 'audio/wav', data: wav.toString('base64') };
}

const clip = recording();
const profile: PlayerProfile = {
  playerId: 'player-1', nickname: '小林', gender: '女', role: '普通用户', bio: '喜欢观察',
};

function undercoverSettings(ai = false, aiVoices?: boolean[]) {
  return parseRoomSettings({
    mode: INTERACTION_MODE.Undercover,
    playerCount: 4,
    types: [INTERACTION_SEAT_TYPE.Human, ai ? INTERACTION_SEAT_TYPE.AI : INTERACTION_SEAT_TYPE.Human,
      INTERACTION_SEAT_TYPE.Human, INTERACTION_SEAT_TYPE.Human],
    ...(ai ? { aiUserIds: [null, 27, null, null] } : {}),
    ...(aiVoices ? { aiVoices } : {}),
    asrId: 8,
    botDelay: 0,
    undercoverCount: 1,
  });
}

function makeSpeech(overrides: Partial<GameSpeech> = {}) {
  const calls = { asr: 0, tts: 0 };
  const speech: GameSpeech = {
    listGameASR: () => [{ id: 8, name: 'offline ASR', model: 'mock-asr' }],
    hasGameVoice: () => true,
    async transcribeGameAudio(id, audio, format, signal) {
      calls.asr++;
      assert.equal(id, 8); assert.ok(audio.length > 44); assert.equal(format, 'wav');
      assert.equal(signal.aborted, false);
      return '识别得到的发言';
    },
    async synthesizeGameVoice(userId, text, signal) {
      calls.tts++;
      assert.equal(userId, 27); assert.ok(text.length > 0); assert.equal(signal.aborted, false);
      return Buffer.from('offline-mp3');
    },
    ...overrides,
  };
  return { speech, calls };
}

function factory(settings: ReturnType<typeof undercoverSettings>, speech: GameSpeech, decide?: (view: any, profiles: readonly PlayerProfile[]) => any) {
  let match!: InteractionMatch;
  const published: any[] = [];
  let decisions = 0;
  const agents = decide ? {
    async decide(_id: number, _mode: string, view: any, _signal: AbortSignal, profiles: readonly PlayerProfile[] = []) {
      decisions++;
      return decide(view, profiles);
    },
  } : undefined;
  const created = InteractionMatch.create(settings, () => {
    if (match) published.push(...match.releaseAudio());
  }, error => { throw error; }, agents, { speech, profiles: [profile] }).then(value => { match = value; return value; });
  return { created, published, decisions: () => decisions };
}

async function until(predicate: () => boolean, message: string) {
  const end = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() > end) assert.fail(message);
    await new Promise(resolve => setTimeout(resolve, 1));
  }
}

function speechHistory(match: InteractionMatch, seat: string) {
  const state = match.snapshot(seat).state;
  if (!('speechHistory' in state)) throw new Error('expected undercover state');
  return state.speechHistory;
}

test('真人局保存语音而不调用 ASR，并可按已公开目录重播', async t => {
  const { speech, calls } = makeSpeech();
  const h = factory(undercoverSettings(), speech);
  const match = await h.created;
  t.after(() => match.stop());
  const request = match.snapshot('player-1').state.self!.request!;
  await match.voiceMove('player-1', { requestId: request.id, audio: clip });
  assert.equal(calls.asr, 0);
  assert.equal(speechHistory(match, 'player-1')[0].text, '【语音发言】');
  assert.equal(h.published.length, 1);
  assert.equal(match.snapshot('player-1').voiceClips.length, 1);
  assert.deepEqual(match.replayAudio(h.published[0].id).audio, {
    mimeType: 'audio/wav', data: clip.data, byteLength: Buffer.from(clip.data, 'base64').length,
  });
  match.stop();
  const action = match.exportDataset().actions.find((item: any) => (item as any).audio) as any;
  assert.ok(action);
  assert.deepEqual(action.audio, { mimeType: 'audio/wav', data: clip.data });
});

test('混合局用 ASR 文本推进，AI 只在轮到时行动且默认合成语音；显式关闭后跳过 TTS', async t => {
  const { speech, calls } = makeSpeech();
  const h = factory(undercoverSettings(true), speech, (view, profiles) => {
    assert.ok(view.speechHistory.some((item: { text: string }) => item.text === '识别得到的发言'));
    assert.deepEqual(profiles, [profile]);
    return { type: view.self.request.type, value: 'AI 语音发言' };
  });
  const match = await h.created;
  t.after(() => match.stop());
  assert.equal(h.decisions(), 0);
  const request = match.snapshot('player-1').state.self!.request!;
  await match.voiceMove('player-1', { requestId: request.id, audio: clip });
  await until(() => h.decisions() === 1 && calls.tts === 1, 'AI 没有在收到发言后完成语音决策');
  assert.equal(calls.asr, 1);
  assert.equal(speechHistory(match, 'player-1')[0].text, '识别得到的发言');
  assert.ok(h.published.some(item => item.audio.mimeType === 'audio/mpeg'));
  assert.equal(h.published.length, 2);

  const off = makeSpeech();
  const quiet = factory(undercoverSettings(true, [false, false, false, false]), off.speech,
    view => ({ type: view.self.request.type, value: '无语音 AI 发言' }));
  const quietMatch = await quiet.created;
  t.after(() => quietMatch.stop());
  const hostRequest = quietMatch.snapshot('player-1').state.self!.request!;
  await quietMatch.voiceMove('player-1', { requestId: hostRequest.id, audio: clip });
  await until(() => quiet.decisions() === 1, '显式关闭语音后 AI 未行动');
  assert.equal(off.calls.tts, 0);
});

test('过期请求、非法音频和识别失败均不推进当前请求', async t => {
  const failing = makeSpeech({ async transcribeGameAudio() { throw new Error('offline provider detail'); } });
  const h = factory(undercoverSettings(true), failing.speech, view => ({ type: view.self.request.type, value: 'AI 发言' }));
  const match = await h.created;
  t.after(() => match.stop());
  const before = match.snapshot('player-1');
  const beforeHistory = speechHistory(match, 'player-1');
  const request = before.state.self!.request!;
  await assert.rejects(match.voiceMove('player-1', { requestId: 'stale', audio: clip }));
  await assert.rejects(match.voiceMove('player-1', { requestId: request.id, audio: { mimeType: 'audio/wav', data: 'bad' } }));
  await assert.rejects(match.voiceMove('player-1', { requestId: request.id, audio: clip }), /识别失败/);
  const after = match.snapshot('player-1');
  assert.equal(after.state.self!.request!.id, request.id);
  assert.deepEqual(speechHistory(match, 'player-1'), beforeHistory);
  assert.equal(after.voiceClips.length, 0);
  assert.equal(h.decisions(), 0);
});

test('重复上传、转写期间改用文字和取消后的迟到响应都不能重复行动', async t => {
  const pending = Promise.withResolvers<string>();
  let count = 0;
  const { speech } = makeSpeech({ async transcribeGameAudio() { count++; return pending.promise; } });
  const h = factory(undercoverSettings(true), speech, () => ({ type: 'speak', value: 'AI 发言' }));
  const match = await h.created;
  t.after(() => match.stop());
  const seat = 'player-1';
  const requestId = match.snapshot(seat).state.self!.request!.id;
  const message = { requestId, audio: clip };
  const first = match.voiceMove(seat, message);
  await assert.rejects(match.voiceMove(seat, message), /重复/);
  assert.throws(() => match.move(seat, { requestId, decision: { type: 'speak', value: '文字' } }), /重复/);
  assert.equal(count, 1);
  match.cancelVoice(seat);
  pending.resolve('迟到的转写');
  await first;
  assert.equal(match.snapshot(seat).state.self?.request?.id, requestId);
  assert.equal(h.decisions(), 0);
  assert.equal(h.published.length, 0);
});

test('合成失败不重复调用 Agent，保留文字发言与提示', async t => {
  const { speech } = makeSpeech({ async synthesizeGameVoice() { throw new Error('sensitive detail'); } });
  const h = factory(undercoverSettings(true), speech, () => ({ type: 'speak', value: 'AI 发言' }));
  const match = await h.created;
  t.after(() => match.stop());
  const seat = 'player-1';
  const requestId = match.snapshot(seat).state.self!.request!.id;
  match.move(seat, { requestId, decision: { type: 'speak', value: '先发言' } });
  await until(() => speechHistory(match, seat).length === 2, 'AI 文字发言未提交');
  assert.equal(h.decisions(), 1);
  assert.equal(h.published.length, 0);
  assert.match(match.snapshot(seat).voiceWarning!, /已保留文字/);
  assert.doesNotMatch(JSON.stringify(match.snapshot(seat)), /sensitive detail/);
});

test('额头猜词并行语音回答在所有回答收齐前不公开', async t => {
  const settings = parseRoomSettings({
    mode: INTERACTION_MODE.Hedbanz,
    playerCount: 4,
    types: [INTERACTION_SEAT_TYPE.Human, INTERACTION_SEAT_TYPE.Human,
      INTERACTION_SEAT_TYPE.Human, INTERACTION_SEAT_TYPE.AI],
    aiUserIds: [null, null, null, 27],
    asrId: 8,
    botDelay: 0,
    maxGuesses: 1,
  });
  const { speech, calls } = makeSpeech();
  let match!: InteractionMatch;
  const published: any[] = [];
  match = await InteractionMatch.create(settings, () => published.push(...match.releaseAudio()), error => { throw error; }, {
    async decide(_id, _mode, view) {
      return { type: view.self!.request!.type, value: view.self!.request!.type === HedbanzDecisionType.AnswerQuestion ? 'yes' : '是一件日常物品吗？' };
    },
  }, { speech });
  t.after(() => match.stop());
  const asker = match.snapshot('player-1').state.self!.request!;
  match.move('player-1', { requestId: asker.id, decision: { type: asker.type, value: { question: '它是活着的吗？', targetId: null } } });
  const answerRequest = match.snapshot('player-2').state.self!.request!;
  assert.equal(answerRequest.type, HedbanzDecisionType.AnswerQuestion);
  await match.voiceMove('player-2', { requestId: answerRequest.id, audio: clip });
  assert.equal(calls.asr, 1);
  assert.equal(match.snapshot('player-2').voiceClips.length, 0);
  assert.throws(() => match.replayAudio(1), /无法重播/);
  assert.equal(published.length, 0);
  const thirdRequest = match.snapshot('player-3').state.self!.request!;
  match.move('player-3', { requestId: thirdRequest.id, decision: { type: thirdRequest.type, value: 'no' } });
  await until(() => match.snapshot('player-1').state.phase !== 'answer_question', 'AI 未完成最后一个并行回答');
  assert.equal(published.length, 2);
  assert.equal(calls.tts, 1);
  assert.equal(match.snapshot('player-2').voiceClips.length, 2);
});
