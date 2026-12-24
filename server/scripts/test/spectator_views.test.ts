import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DeductionMatch, parseRoomSettings as parseDeductionSettings } from '../game/deduction/deduction_match.js';
import { InteractionMatch, parseRoomSettings as parseInteractionSettings } from '../game/interaction/interaction_match.js';

test('推理观战只展示公开行动，隐藏夜间身份、请求和狼队私聊', () => {
  const werewolf = new DeductionMatch(parseDeductionSettings({ mode: 'werewolf', playerCount: 6 }));
  const avalon = new DeductionMatch(parseDeductionSettings({ mode: 'avalon', playerCount: 5 }));
  const wolfView = werewolf.spectatorSnapshot();
  const avalonView = avalon.spectatorSnapshot();

  assert.equal(wolfView.state.self, null);
  assert.equal('observer' in wolfView.state, false);
  assert.equal(wolfView.privateAction, true);
  assert.equal(wolfView.turn, null);
  assert.equal(wolfView.canExport, false);
  assert.equal(JSON.stringify(wolfView).includes('request'), false);
  const wolfId = wolfView.state.players.find(p => werewolf.snapshot(p.playerId).state.self?.request)?.playerId;
  assert.ok(wolfId);
  const request = werewolf.snapshot(wolfId).state.self!.request!;
  werewolf.move(wolfId, { requestId: request.id, decision: { type: 'speak', value: '狼队私聊内容' } });
  assert.match(JSON.stringify(werewolf.snapshot(wolfId)), /狼队私聊内容/);
  assert.doesNotMatch(JSON.stringify(werewolf.spectatorSnapshot()), /狼队私聊内容/);

  assert.equal(avalonView.state.self, null);
  assert.equal('observer' in avalonView.state, false);
  assert.equal(avalonView.privateAction, false);
  assert.ok(avalonView.turn);
  assert.equal(avalonView.canExport, false);
});

test('房主观战后首座可分配给 AI 或普通 Bot', () => {
  const deductionSettings = {
    mode: 'werewolf', playerCount: 6, aiUserIds: [1, null, null, null, null, null],
  };
  assert.throws(() => parseDeductionSettings(deductionSettings));
  assert.equal(parseDeductionSettings(deductionSettings, true).aiUserIds?.[0], 1);

  const interactionSettings = {
    mode: 'undercover', playerCount: 4, types: ['bot', 'human', 'human', 'human'],
    undercoverCount: 1, botDelay: 0,
  };
  assert.throws(() => parseInteractionSettings(interactionSettings));
  assert.equal(parseInteractionSettings(interactionSettings, true).types[0], 'bot');
});

test('卧底观战看不到私有词条或行动记录', async () => {
  const settings = parseInteractionSettings({
    mode: 'undercover', playerCount: 4, types: ['human', 'human', 'human', 'human'],
    undercoverCount: 1, botDelay: 0,
  });
  const match = await InteractionMatch.create(settings, () => {}, () => {});
  const view = match.spectatorSnapshot();
  assert.equal(view.state.self, null);
  assert.equal('observer' in view.state, false);
  assert.ok(view.state.players.every(player => player.word === null));
  assert.equal(view.canExport, false);
  assert.ok(Array.isArray(view.voiceClips));
  assert.equal(JSON.stringify(view).includes('actionHistory'), false);
});

test('额头猜词观战隐藏玩家头顶词和未收齐的回答', async () => {
  const settings = parseInteractionSettings({
    mode: 'hedbanz', playerCount: 4, types: ['human', 'human', 'human', 'human'],
    maxGuesses: 1, botDelay: 0,
  });
  const match = await InteractionMatch.create(settings, () => {}, () => {});
  const view = match.spectatorSnapshot();
  assert.equal(view.state.self, null);
  assert.equal('observer' in view.state, false);
  assert.ok(view.state.players.every(player => player.word === null));
  assert.equal(view.canExport, false);
  assert.ok('currentPlayerId' in view.state && view.state.currentPlayerId);
  const ask = view.state.currentPlayerId;
  const move = (seat: string, value: unknown) => {
    const request = match.snapshot(seat).state.self!.request!;
    match.move(seat, { requestId: request.id, decision: { type: request.type, value } });
  };
  move(ask, { question: '是动物吗？' });
  const others = view.state.players.filter(player => player.playerId !== ask);
  for (const responder of others) {
    assert.doesNotMatch(JSON.stringify(match.spectatorSnapshot()), /回答内容|targetWord/);
    move(responder.playerId, '回答内容');
  }
  assert.match(JSON.stringify(match.spectatorSnapshot()), /回答内容/);
  match.stop();
});
