import assert from 'node:assert/strict';
import test from 'node:test';
import { UndercoverGame } from '../../resources/scripts/common/games/interaction/undercover/undercover_game.js';
import { validateUndercoverWordBank } from '../../resources/scripts/common/games/interaction/undercover/undercover_rules.js';
import { HedbanzGame } from '../../resources/scripts/common/games/interaction/hedbanz/hedbanz_game.js';
import { buildInteractionPrompt, parseInteractionDecision } from '../game/interaction/interaction_prompt.js';
import { undercoverClue } from '../game/interaction/undercover_clues.js';
import wordBank from '../../resources/config/undercover_words.json';

const identity = { name: 'Ming', bio: 'A careful player', persona: 'Dry humor, concise' };
const ids = ['p0', 'p1', 'p2', 'p3'];

test('卧底代行覆盖内置词库，优先选用没说过的线索且不直接说出词对', () => {
  for (const { words, clues = [] } of validateUndercoverWordBank(wordBank)) {
    if (!clues.length) continue;
    const history: { text: string }[] = [];
    for (let i = 0; i < clues.length; i++) {
      const text = undercoverClue(clues, history);
      assert.ok(!words.some(word => text.includes(word)), text);
      assert.ok(!history.some(entry => entry.text === text), text);
      history.push({ text });
    }
    assert.equal(undercoverClue(clues, history), history[0].text);
  }
});
test('卧底词库允许旧格式，配置线索随词组读取并去重', () => {
  const words = ['甲', '乙'];
  const [legacy, current] = validateUndercoverWordBank([{ words }, { words, clues: ['提示', '提示'] }]);
  assert.equal(legacy.clues, undefined);
  assert.deepEqual(current.clues, ['提示']);
  assert.throws(() => validateUndercoverWordBank([{ words, clues: '提示' }]), /clues/);
});
const undercoverWords = [{ category: 'drink', words: ['tea', 'coffee'] }];
const hedbanzWords = [{ category: 'animal', words: ['elephant', 'penguin', 'dolphin', 'panda'] }];

function decision(view: Parameters<typeof parseInteractionDecision>[0], value: unknown) {
  return parseInteractionDecision(view, JSON.stringify({ value }));
}

test('资料库只包含同局其他座位的公开资料，签名不会混入系统指令', () => {
  const game = new UndercoverGame({ playerIds: ids, undercoverCount: 1, wordBank: undercoverWords, random: () => 0 });
  game.start();
  const profile = { playerId: ids[1], nickname: '小松', gender: '其他', role: 'ordinary_user', bio: '喜欢散步' };
  const records = [
    { ...profile, username: 'secret', gameProfiles: { persona: '隐藏人格' } },
    { ...profile, playerId: ids[0] },
    { ...profile, playerId: 'not-playing' },
  ];
  const built = buildInteractionPrompt(game.getState(ids[0]), identity, records);
  assert.deepEqual(JSON.parse(built.prompt).playerProfiles, [profile]);
  assert.doesNotMatch(built.instructions, /喜欢散步|隐藏人格|secret/);
  assert.throws(() => buildInteractionPrompt(game.getState(ids[1]), identity, records), /当前请求/);
});

test('谁是卧底只看到自己的词，校验泄词、投票和加投目标', () => {
  const game = new UndercoverGame({ playerIds: ids, undercoverCount: 1, wordBank: undercoverWords, random: () => 0 });
  game.start();
  const view = game.getState(ids[0]);
  assert.ok(view.self);
  const built = buildInteractionPrompt(view, identity);
  assert.match(built.prompt, /"game":"undercover"/);
  assert.equal(built.instructions.includes('Dry humor, concise'), true);
  const context = JSON.parse(built.prompt);
  assert.equal(context.self.word, view.self.word);
  assert.equal(Object.hasOwn(context.self, 'role'), false);
  assert.ok(context.players.every((player: object) => !Object.hasOwn(player, 'word') && !Object.hasOwn(player, 'role')));
  assert.ok(!built.prompt.includes(undercoverWords[0].words.find(word => word !== view.self!.word)!));
  assert.throws(() => decision(view, view.self!.word), /AI 操作与当前请求不符/);
  assert.deepEqual(decision(view, 'A warm drink shared at breakfast'), { type: 'speak', value: 'A warm drink shared at breakfast' });
  assert.throws(() => parseInteractionDecision(view, '{"value":"ok","extra":true}'), /AI 操作与当前请求不符/);

  for (const id of ids) game.submitDecision(id, { type: 'speak', value: `description ${id}` });
  const voteView = game.getState(ids[0]);
  assert.ok(voteView.self?.request);
  assert.equal(voteView.self.request.type, 'vote');
  assert.deepEqual(decision(voteView, ids[1]), { type: 'vote', value: ids[1] });
  assert.throws(() => decision(voteView, ids[0]), /AI 操作与当前请求不符/);
  for (const [index, id] of ids.entries()) game.submitDecision(id, { type: 'vote', value: ids[1 - index % 2] });
  const runoff = game.getState(ids[2]);
  assert.equal(runoff.phase, 'runoff_vote');
  assert.throws(() => decision(runoff, ids[3]), /AI 操作与当前请求不符/);
  assert.equal(JSON.parse(buildInteractionPrompt(runoff, identity).prompt).votes.length, 1);
});

test('额头猜词隐藏自己的词，校验提问、回答、猜词和跳过', () => {
  const game = new HedbanzGame({ playerIds: ids, maxGuesses: 2, wordBank: hedbanzWords, random: () => 0 });
  game.start();
  const questionerView = game.getState(ids[0]);
  assert.ok(questionerView.self);
  const prompt = buildInteractionPrompt(questionerView, identity).prompt;
  assert.equal(questionerView.self.word, null);
  assert.equal(prompt.includes(questionerView.players.find((p) => p.playerId === ids[1])!.word!), true);
  assert.equal(questionerView.players.find((p) => p.playerId === ids[0])!.word, null);
  const visible = questionerView.players[1].word!;
  assert.equal(JSON.parse(prompt).players[0].word, null);
  assert.equal(JSON.parse(prompt).category, 'animal');
  assert.throws(() => decision(questionerView, { question: `你的是${visible}吗？`, targetId: null }), /AI 操作与当前请求不符/);
  assert.deepEqual(decision(questionerView, { question: 'Is it large?', targetId: ids[1] }), {
    type: 'ask_question', value: { question: 'Is it large?', targetId: ids[1] },
  });
  assert.throws(() => decision(questionerView, { question: '', targetId: ids[1] }), /AI 操作与当前请求不符/);
  assert.throws(() => decision(questionerView, { question: 'Is it large?', targetId: ids[0] }), /AI 操作与当前请求不符/);
  game.submitDecision(ids[0], { type: 'ask_question', value: { question: 'Is it large?', targetId: ids[1] } });

  const answerView = game.getState(ids[1]);
  const targetWord = JSON.parse(buildInteractionPrompt(answerView, identity).prompt).request.targetWord;
  assert.ok(targetWord && !prompt.includes(targetWord));
  assert.ok(answerView.self?.request);
  assert.equal(answerView.self.request.type, 'answer_question');
  const answer = '虽然不对，但是很接近了';
  assert.deepEqual(decision(answerView, answer), { type: 'answer_question', value: answer });
  for (const invalid of ['是', '否！', '答案是' + targetWord]) {
    assert.throws(() => decision(answerView, invalid), /AI 操作与当前请求不符/);
  }
  game.submitDecision(ids[1], { type: 'answer_question', value: 'yes' });

  const guessView = game.getState(ids[0]);
  assert.equal(JSON.parse(buildInteractionPrompt(guessView, identity).prompt).qaHistory[0].answers[0].answer, 'yes');
  assert.ok(guessView.self?.request);
  assert.equal(guessView.self.request.type, 'guess_word');
  const otherVisibleWord = guessView.players.find((p) => p.playerId !== ids[0])!.word;
  assert.throws(() => decision(guessView, otherVisibleWord), /AI 操作与当前请求不符/);
  assert.deepEqual(decision(guessView, null), { type: 'guess_word', value: null });
  assert.throws(() => decision(guessView, '   '), /AI 操作与当前请求不符/);
});

test('猜错点评禁止直接泄词，感言可看到并谈论所有答案和排名', () => {
  const game = new HedbanzGame({ playerIds: ids.slice(0, 2), maxGuesses: 1, wordBank: hedbanzWords, socialRounds: true });
  game.start();
  game.submitDecision(ids[0], { type: 'ask_question', value: { question: '会游泳吗？' } });
  game.submitDecision(ids[1], { type: 'answer_question', value: '不会哦' });
  game.submitDecision(ids[0], { type: 'guess_word', value: '猫咪' });
  const view = game.getState(ids[1]);
  const comment = buildInteractionPrompt(view, identity);
  assert.match(comment.instructions, /严禁透露正确答案/);
  assert.equal(JSON.parse(comment.prompt).result, undefined);
  const word = view.players[0].word!;
  assert.throws(() => decision(view, '其实是' + word), /AI 操作与当前请求不符/);
  game.submitDecision(ids[1], { type: 'speak', value: '想想它的体型' });
  const reflection = game.getState(ids[0]);
  assert.deepEqual(JSON.parse(buildInteractionPrompt(reflection, identity).prompt).result.rankings, reflection.rankings);
  assert.deepEqual(decision(reflection, '原来我是' + word), { type: 'speak', value: '原来我是' + word });
});
