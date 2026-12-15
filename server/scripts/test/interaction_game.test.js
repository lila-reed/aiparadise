import assert from "node:assert/strict";
import test from "node:test";
import { INTERACTION_SPEAK } from "../../resources/scripts/common/games/interaction/index.js";
import {
  getAllowedUndercoverCounts,
  loadUndercoverWordBank,
  UNDERCOVER_WORD_BANK_URL,
  UndercoverDecisionType,
  UndercoverGame,
  UndercoverGameBotContainer,
  UndercoverGameInput,
  UndercoverGameOutput,
  UndercoverPhase,
  UndercoverRole,
  validateUndercoverWordBank,
} from "../../resources/scripts/common/games/interaction/undercover/index.js";
import {
  HEDBANZ_WORD_BANK_URL,
  HedbanzBinaryAnswer,
  HedbanzDecisionType,
  HedbanzGame,
  HedbanzGameBotContainer,
  HedbanzGameInput,
  HedbanzGameOutput,
  HedbanzPhase,
  HedbanzPlayerStatus,
  loadHedbanzWordBank,
  validateHedbanzWordBank,
} from "../../resources/scripts/common/games/interaction/hedbanz/index.js";

const NO_SHUFFLE_SAMPLE = 0.999;
const FIRST_ITEM_SAMPLE = 0;

/** 创建按座序排列的玩家标识。 */
function playerIds(count) {
  return Array.from({ length: count }, (_, index) => `seat-${index}`);
}

/** 验证指定座位的请求类型并提交决策。 */
function submit(game, id, type, value) {
  const request = game.getState(id).self.request;
  assert.equal(request?.type, type);
  game.submitDecision(id, { type, value }, request.id);
}

/** 让谁是卧底一轮中的存活玩家依次完成描述发言。 */
function finishUndercoverSpeeches(game, ids, textPrefix = "特征描述") {
  for (let index = 0; index < ids.length; index += 1) {
    const speaker = ids.find((id) => game.getState(id).self.request?.type === INTERACTION_SPEAK);
    if (speaker === undefined) {
      return;
    }
    submit(game, speaker, INTERACTION_SPEAK, `${textPrefix}-${speaker}`);
  }
  assert.ok(ids.every((id) => game.getState(id).self.request?.type !== INTERACTION_SPEAK));
}

/** 根据各座位期望的投票目标一次性完成当前投票阶段。 */
function castVotes(game, targetsByVoter) {
  for (const [voterId, targetId] of Object.entries(targetsByVoter)) {
    submit(game, voterId, UndercoverDecisionType.Vote, targetId);
  }
}

/** JSON 往返后验证回放逐操作复现与最终各视角完全一致。 */
function verifyReplay(Game, game, ids) {
  const dataset = JSON.parse(JSON.stringify(game.exportReplayDataset()));
  const replay = Game.createReplay(dataset);
  assert.equal(replay.getState().phase, "ready");
  let played = 0;
  while (replay.advanceReplay()) {
    played += 1;
  }
  assert.equal(played, dataset.actions.length);
  assert.equal(replay.isReplayFinished, true);
  assert.deepEqual(replay.exportReplayDataset(), dataset);
  for (const id of [null, ...ids]) {
    assert.deepEqual(replay.getState(id), { ...game.getState(id), isReplay: true });
  }
}

test("两款游戏分别从各自独立的 JSON 词库取词并支持校验", async () => {
  const undercoverWords = await loadUndercoverWordBank();
  const hedbanzWords = await loadHedbanzWordBank();
  assert.ok(UNDERCOVER_WORD_BANK_URL.pathname.endsWith("undercover_words.json"));
  assert.ok(HEDBANZ_WORD_BANK_URL.pathname.endsWith("hedbanz_words.json"));
  assert.ok(undercoverWords.length > 0);
  assert.ok(hedbanzWords.length > 0);

  const undercoverFlat = new Set(undercoverWords.flatMap(({ words }) => words));
  const hedbanzOnlyWord = "额头专属词条_独有";
  assert.equal(undercoverFlat.has(hedbanzOnlyWord), false);

  const undercoverGame = await UndercoverGame.create({ playerIds: playerIds(4), random: () => FIRST_ITEM_SAMPLE });
  undercoverGame.start();
  const undercoverObserver = undercoverGame.getObserverState().observer;
  assert.ok(undercoverWords.some(({ words }) =>
    words.includes(undercoverObserver.civilianWord) && words.includes(undercoverObserver.undercoverWord)));
  assert.notEqual(undercoverObserver.civilianWord, undercoverObserver.undercoverWord);

  const hedbanzGame = await HedbanzGame.create({
    playerIds: playerIds(4),
    wordBank: [{ category: "测试独占", words: [hedbanzOnlyWord, "词B", "词C", "词D"] }],
    random: () => FIRST_ITEM_SAMPLE,
  });
  hedbanzGame.start();
  const hedbanzObserver = hedbanzGame.getObserverState().observer;
  assert.ok(hedbanzObserver.players.some(({ word }) => word === hedbanzOnlyWord));

  assert.throws(() => validateUndercoverWordBank([]), TypeError);
  assert.throws(() => validateUndercoverWordBank([{ words: ["同词", "同词"] }]), RangeError);
  assert.throws(() => validateHedbanzWordBank([{ category: "太少", words: ["只有一词"] }]), RangeError);
  assert.throws(() => new UndercoverGame({ playerIds: playerIds(4) }).start(), /必须提供词库/);
  assert.throws(() => new HedbanzGame({ playerIds: playerIds(2) }).start(), /必须提供词库/);
});

test("谁是卧底人数与卧底比例规则、开局词条与身份全程保密", async () => {
  assert.deepEqual(getAllowedUndercoverCounts(4), [1]);
  assert.deepEqual(getAllowedUndercoverCounts(5), [1]);
  assert.deepEqual(getAllowedUndercoverCounts(6), [1, 2]);
  assert.deepEqual(getAllowedUndercoverCounts(7), [2]);
  assert.deepEqual(getAllowedUndercoverCounts(10), [2, 3]);
  assert.throws(() => new UndercoverGame({ playerIds: playerIds(3) }), RangeError);
  assert.throws(() => new UndercoverGame({ playerIds: playerIds(6), undercoverCount: 3 }), RangeError);
  assert.throws(() => new UndercoverGame({ playerIds: playerIds(7), undercoverCount: 1 }), RangeError);

  const wordBank = [{ category: "饮品", words: ["牛奶", "豆浆"] }];
  const ids = playerIds(16);
  const game = new UndercoverGame({ playerIds: ids, undercoverCount: 4, wordBank, random: () => NO_SHUFFLE_SAMPLE });
  game.start();
  assert.equal(game.getState().phase, UndercoverPhase.Speak);
  assert.equal(game.getState().self, null);
  assert.equal(game.getState().civilianWord, null);
  assert.equal(game.getState().undercoverWord, null);
  assert.ok(game.getState().players.every(({ role, word }) => role === null && word === null));

  const observer = game.getObserverState().observer;
  const undercovers = observer.players.filter(({ role }) => role === UndercoverRole.Undercover);
  const civilians = observer.players.filter(({ role }) => role === UndercoverRole.Civilian);
  assert.equal(undercovers.length, 4);
  assert.equal(civilians.length, 12);
  for (const id of ids) {
    const view = game.getState(id);
    assert.equal(view.self.role, null);
    assert.ok(view.self.word === observer.civilianWord || view.self.word === observer.undercoverWord);
    assert.ok(view.players.every(({ role, word }) => role === null && word === null));
  }
});

test("谁是卧底发言不能跳过，淘汰全部卧底时平民全体按淘汰卧底数计分，并验证回放", () => {
  const wordBank = [{ category: "水果", words: ["苹果", "梨"] }];
  const ids = playerIds(6);
  const game = new UndercoverGame({ playerIds: ids, undercoverCount: 2, wordBank, random: () => NO_SHUFFLE_SAMPLE });
  const input = new UndercoverGameInput();
  const output = new UndercoverGameOutput();
  game.registerInput(input, ids[0]);
  game.registerOutput(output, ids[0]);

  game.start();
  const observer = game.getObserverState().observer;
  const undercovers = observer.players.filter(({ role }) => role === UndercoverRole.Undercover).map(({ playerId }) => playerId);
  const civilians = observer.players.filter(({ role }) => role === UndercoverRole.Civilian).map(({ playerId }) => playerId);

  assert.throws(() => output.speak(null, input.getSpeechRequest().id), TypeError);
  output.speak("圆圆的常见水果", input.getSpeechRequest().id);
  assert.throws(() => output.vote(ids[1]));
  finishUndercoverSpeeches(game, ids);
  assert.equal(game.getState().phase, UndercoverPhase.Vote);

  // 首轮 6 人局 2 名玩家同票（2/6 < 50%），两人一起出局。
  assert.throws(() => game.submitDecision(ids[0], { type: UndercoverDecisionType.Vote, value: ids[0] }), RangeError);
  castVotes(game, {
    [undercovers[0]]: civilians[0],
    [undercovers[1]]: civilians[0],
    [civilians[0]]: undercovers[0],
    [civilians[1]]: undercovers[0],
    [civilians[2]]: civilians[1],
    [civilians[3]]: civilians[2],
  });
  assert.deepEqual(new Set(game.getState().votes[0].eliminatedIds), new Set([undercovers[0], civilians[0]]));
  assert.equal(game.getState().phase, UndercoverPhase.Speak);
  assert.equal(game.getState().round, 2);

  // 第二轮剩余 4 人（1 卧底 vs 3 平民），仅存活玩家依次发言并投出最后一位卧底。
  finishUndercoverSpeeches(game, ids);
  const living = game.getState().players.filter(({ alive }) => alive).map(({ playerId }) => playerId);
  assert.equal(living.length, 4);
  castVotes(game, Object.fromEntries(living.map((id) => [
    id,
    id === undercovers[1] ? civilians[1] : undercovers[1],
  ])));

  const finalState = game.getState();
  assert.equal(finalState.phase, UndercoverPhase.Finished);
  assert.equal(finalState.winner, UndercoverRole.Civilian);
  assert.equal(finalState.civilianWord, observer.civilianWord);
  assert.equal(finalState.undercoverWord, observer.undercoverWord);
  for (const player of finalState.players) {
    if (player.role === UndercoverRole.Civilian) {
      assert.equal(player.won, true);
      assert.equal(player.score, 2);
    } else {
      assert.equal(player.won, false);
      assert.equal(player.score, 0);
    }
  }
  verifyReplay(UndercoverGame, game, ids);
});

test("谁是卧底平票达到总人数 50% 时进行第二轮加投并累加票数，存活卧底达半数时仅存活卧底得分", () => {
  const wordBank = [{ category: "交通", words: ["火车", "高铁"] }];
  const ids = playerIds(6);
  const game = new UndercoverGame({ playerIds: ids, undercoverCount: 2, wordBank, random: () => NO_SHUFFLE_SAMPLE });
  game.start();
  const observer = game.getObserverState().observer;
  const undercovers = observer.players.filter(({ role }) => role === UndercoverRole.Undercover).map(({ playerId }) => playerId);
  const civilians = observer.players.filter(({ role }) => role === UndercoverRole.Civilian).map(({ playerId }) => playerId);

  // 第一轮：3 名平民各得 2 票（3/6 = 50%），触发针对这 3 人的第二轮加投。
  finishUndercoverSpeeches(game, ids);
  castVotes(game, {
    [civilians[0]]: civilians[1],
    [civilians[1]]: civilians[0],
    [civilians[2]]: civilians[0],
    [civilians[3]]: civilians[2],
    [undercovers[0]]: civilians[1],
    [undercovers[1]]: civilians[2],
  });
  assert.equal(game.getState().phase, UndercoverPhase.RunoffVote);
  assert.deepEqual(new Set(game.getState().runoffCandidateIds), new Set(civilians.slice(0, 3)));
  assert.throws(() => game.submitDecision(undercovers[0], { type: UndercoverDecisionType.Vote, value: civilians[3] }), RangeError);

  // 第二轮：civilians[0] 与 civilians[1] 各得 3 票，累加后均 5 票（2/6 < 50%），两人一起出局。
  castVotes(game, {
    [civilians[0]]: civilians[1],
    [civilians[1]]: civilians[0],
    [civilians[2]]: civilians[0],
    [civilians[3]]: civilians[1],
    [undercovers[0]]: civilians[0],
    [undercovers[1]]: civilians[1],
  });
  const runoffResult = game.getState().votes[1];
  assert.equal(runoffResult.runoff, true);
  assert.equal(runoffResult.totals[civilians[0]], 5);
  assert.equal(runoffResult.totals[civilians[1]], 5);
  assert.equal(runoffResult.totals[civilians[2]], 2);
  assert.deepEqual(new Set(runoffResult.eliminatedIds), new Set([civilians[0], civilians[1]]));

  // 剩余 4 人（2 卧底 vs 2 平民 -> 存活卧底占 50%），卧底立即获胜；m = 4 - 2 = 2 分。
  const endState = game.getState();
  assert.equal(endState.phase, UndercoverPhase.Finished);
  assert.equal(endState.winner, UndercoverRole.Undercover);
  for (const player of endState.players) {
    assert.equal(player.score, player.role === UndercoverRole.Undercover ? 2 : 0);
  }

  // 另建一局测试：一名卧底先出局后剩余卧底获胜，被淘汰卧底不得分，存活卧底得 m = 4 - 1 = 3 分。
  const partialWin = new UndercoverGame({ playerIds: ids, undercoverCount: 2, wordBank, random: () => NO_SHUFFLE_SAMPLE });
  partialWin.start();
  const obs2 = partialWin.getObserverState().observer;
  const u2 = obs2.players.filter(({ role }) => role === UndercoverRole.Undercover).map(({ playerId }) => playerId);
  const c2 = obs2.players.filter(({ role }) => role === UndercoverRole.Civilian).map(({ playerId }) => playerId);

  // 第 1 轮先淘汰 u2[0] -> 剩 5 人 (1U, 4C)
  finishUndercoverSpeeches(partialWin, ids);
  castVotes(partialWin, Object.fromEntries(ids.map((id) => [id, id === u2[0] ? c2[0] : u2[0]])));
  // 第 2 轮淘汰 c2[0] -> 剩 4 人 (1U, 3C)
  finishUndercoverSpeeches(partialWin, ids);
  castVotes(partialWin, Object.fromEntries(partialWin.getState().players.filter((p) => p.alive).map((p) => [
    p.playerId,
    p.playerId === c2[0] ? c2[1] : c2[0],
  ])));
  // 第 3 轮淘汰 c2[1] 与 c2[2]（2/4 >= 50% 触发加投 -> 改为单人出局 1 人剩 3 人，再轮 1 人或第 3 轮只淘汰 c2[1]）
  finishUndercoverSpeeches(partialWin, ids);
  const alive3 = partialWin.getState().players.filter((p) => p.alive).map((p) => p.playerId);
  castVotes(partialWin, Object.fromEntries(alive3.map((id) => [id, id === c2[1] ? c2[2] : c2[1]])));
  // 第 4 轮剩 3 人 (1U, 2C)，淘汰 c2[2] -> 剩 2 人 (1U, 1C -> 50% 卧底胜利！)
  finishUndercoverSpeeches(partialWin, ids);
  const alive4 = partialWin.getState().players.filter((p) => p.alive).map((p) => p.playerId);
  castVotes(partialWin, Object.fromEntries(alive4.map((id) => [id, id === c2[2] ? c2[3] : c2[2]])));

  const final2 = partialWin.getState();
  assert.equal(final2.phase, UndercoverPhase.Finished);
  assert.equal(final2.winner, UndercoverRole.Undercover);
  const survivorScore = final2.players.find((p) => p.playerId === u2[1]);
  const eliminatedScore = final2.players.find((p) => p.playerId === u2[0]);
  assert.deepEqual({ won: survivorScore.won, score: survivorScore.score }, { won: true, score: 3 });
  assert.deepEqual({ won: eliminatedScore.won, score: eliminatedScore.score }, { won: false, score: 0 });
  verifyReplay(UndercoverGame, partialWin, ids);
});

test("额头猜词视角隔离、二元问答、猜词机会与前后名次结算及回放", () => {
  const wordBank = [{ category: "动物", words: ["大象", "企鹅", "海豚", "熊猫"] }];
  const ids = playerIds(4);
  assert.throws(() => new HedbanzGame({ playerIds: playerIds(1), wordBank }), RangeError);
  assert.throws(() => new HedbanzGame({ playerIds: ids, maxGuesses: 0, wordBank }), RangeError);

  const game = new HedbanzGame({ playerIds: ids, maxGuesses: 2, wordBank, random: () => NO_SHUFFLE_SAMPLE });
  const input = new HedbanzGameInput();
  const output = new HedbanzGameOutput();
  game.registerInput(input, ids[0]);
  game.registerOutput(output, ids[0]);
  game.start();

  const observerWords = Object.fromEntries(game.getObserverState().observer.players.map((p) => [p.playerId, p.word]));
  assert.equal(new Set(Object.values(observerWords)).size, 4);

  // 每位玩家看不到自己的词，但能看到所有其他玩家的词。
  for (const id of ids) {
    const view = game.getState(id);
    assert.equal(view.self.word, null);
    for (const player of view.players) {
      assert.equal(player.word, player.playerId === id ? null : observerWords[player.playerId]);
    }
  }
  assert.ok(game.getState(null).players.every((p) => p.word === null));

  // 回合 1（seat-0）：向 seat-1 定向提问，回答“是”，seat-0 猜错 1 次（剩余 1 次）。
  assert.equal(game.getState().currentPlayerId, ids[0]);
  output.askQuestion("它是水生动物吗？", ids[1], input.getState().self.request.id);
  assert.equal(game.getState(ids[1]).self.request.targetWord, observerWords[ids[0]]);
  assert.equal(game.getState(ids[2]).self.request, null);
  submit(game, ids[1], HedbanzDecisionType.AnswerQuestion, HedbanzBinaryAnswer.Yes);
  output.guessWord("错误猜词1", input.getState().self.request.id);
  assert.equal(game.getState(ids[0]).self.remainingGuesses, 1);
  assert.equal(game.getState(ids[0]).self.status, HedbanzPlayerStatus.Active);

  // 回合 2（seat-1）：向全体其他在场玩家提问，收到不同二元回答后选择跳过猜词（不消耗次数）。
  submit(game, ids[1], HedbanzDecisionType.AskQuestion, { question: "它有黑白毛色吗？", targetId: null });
  submit(game, ids[0], HedbanzDecisionType.AnswerQuestion, HedbanzBinaryAnswer.HaveNot);
  submit(game, ids[2], HedbanzDecisionType.AnswerQuestion, HedbanzBinaryAnswer.Have);
  assert.equal(game.getState().currentQuestion.answers.length, 0);
  submit(game, ids[3], HedbanzDecisionType.AnswerQuestion, HedbanzBinaryAnswer.Correct);
  assert.equal(game.getState().qaHistory.at(-1).answers.length, 3);
  submit(game, ids[1], HedbanzDecisionType.GuessWord, null);
  assert.equal(game.getState(ids[1]).self.remainingGuesses, 2);

  // 回合 3（seat-2）：提问后直接猜中 -> 获得第 1 名！
  submit(game, ids[2], HedbanzDecisionType.AskQuestion, { question: "它黑白相间吃竹子吗？", targetId: ids[0] });
  submit(game, ids[0], HedbanzDecisionType.AnswerQuestion, HedbanzBinaryAnswer.Yes);
  submit(game, ids[2], HedbanzDecisionType.GuessWord, observerWords[ids[2]]);
  assert.equal(game.getState(ids[2]).self.status, HedbanzPlayerStatus.Guessed);
  assert.equal(game.getState(ids[2]).self.rank, 1);

  // 回合 4（seat-3）：提问后选择跳过。
  submit(game, ids[3], HedbanzDecisionType.AskQuestion, { question: "它会飞吗？", targetId: ids[0] });
  submit(game, ids[0], HedbanzDecisionType.AnswerQuestion, HedbanzBinaryAnswer.No);
  submit(game, ids[3], HedbanzDecisionType.GuessWord, null);

  // 回合 5（seat-0）：再次猜错用尽第 2 次机会 -> 成为最先出局者，获得第 4 名（最后一名）！
  output.askQuestion("它是海豚吗？", ids[1], input.getState().self.request.id);
  submit(game, ids[1], HedbanzDecisionType.AnswerQuestion, HedbanzBinaryAnswer.Incorrect);
  output.guessWord("一定猜错的词", input.getState().self.request.id);
  assert.equal(game.getState(ids[0]).self.status, HedbanzPlayerStatus.Exhausted);
  assert.equal(game.getState(ids[0]).self.rank, 4);
  assert.equal(game.getState(ids[0]).self.word, observerWords[ids[0]]);
  assert.equal(game.getState().phase, HedbanzPhase.AskQuestion);

  // 回合 6（seat-1）：连错两次用尽机会 -> 第二位出局者获得倒数第 2 名（第 3 名），场上仅剩 seat-3，游戏结束！
  submit(game, ids[1], HedbanzDecisionType.AskQuestion, { question: "它大吗？", targetId: ids[3] });
  submit(game, ids[3], HedbanzDecisionType.AnswerQuestion, HedbanzBinaryAnswer.Big);
  submit(game, ids[1], HedbanzDecisionType.GuessWord, "错1");
  assert.equal(game.getState().currentPlayerId, ids[3]);
  submit(game, ids[3], HedbanzDecisionType.AskQuestion, { question: "它是陆地动物吗？", targetId: ids[1] });
  submit(game, ids[1], HedbanzDecisionType.AnswerQuestion, HedbanzBinaryAnswer.No);
  submit(game, ids[3], HedbanzDecisionType.GuessWord, null);
  submit(game, ids[1], HedbanzDecisionType.AskQuestion, { question: "它很重吗？", targetId: ids[3] });
  submit(game, ids[3], HedbanzDecisionType.AnswerQuestion, HedbanzBinaryAnswer.Yes);
  submit(game, ids[1], HedbanzDecisionType.GuessWord, "错2");

  const finalState = game.getState();
  assert.equal(finalState.phase, HedbanzPhase.Finished);
  assert.deepEqual(finalState.winnerIds, [ids[2]]);
  assert.deepEqual(finalState.rankings.map(({ playerId, rank }) => ({ playerId, rank })), [
    { playerId: ids[2], rank: 1 },
    { playerId: ids[3], rank: 2 },
    { playerId: ids[1], rank: 3 },
    { playerId: ids[0], rank: 4 },
  ]);
  verifyReplay(HedbanzGame, game, ids);
});

test("Bot 容器继承各自 Input 并保护重叠/过期决策", async () => {
  const undercoverIds = playerIds(4);
  const undercoverGame = new UndercoverGame({
    playerIds: undercoverIds,
    wordBank: [{ category: "食物", words: ["包子", "饺子"] }],
    random: () => NO_SHUFFLE_SAMPLE,
  });
  undercoverGame.start();

  let resolveSpeech;
  const undercoverBot = new UndercoverGameBotContainer({
    decide: (state) => ({ type: UndercoverDecisionType.Vote, value: state.self.request.targetIds[0] }),
    speak: () => new Promise((resolve) => { resolveSpeech = resolve; }),
  });
  assert.ok(undercoverBot instanceof UndercoverGameInput);
  assert.ok(undercoverBot.output instanceof UndercoverGameOutput);
  undercoverBot.registerToGame(undercoverGame, undercoverIds[0]);
  const pending = undercoverBot.takeTurn();
  assert.equal(await undercoverBot.takeTurn(), false);
  undercoverBot.output.speak("手动抢先描述");
  resolveSpeech("过期描述");
  assert.equal(await pending, false);
  assert.equal(undercoverGame.getState().speechHistory[0].text, "手动抢先描述");
  undercoverBot.unregister();

  const hedbanzIds = playerIds(2);
  const hedbanzGame = new HedbanzGame({
    playerIds: hedbanzIds,
    maxGuesses: 1,
    wordBank: [{ category: "自然", words: ["太阳", "月亮"] }],
    random: () => NO_SHUFFLE_SAMPLE,
  });
  hedbanzGame.start();

  const bots = hedbanzIds.map((id) => {
    const bot = new HedbanzGameBotContainer({
      decide: (state) => {
        const request = state.self.request;
        if (request.type === HedbanzDecisionType.AskQuestion) {
          return { type: HedbanzDecisionType.AskQuestion, value: { question: "晚上能看见吗？", targetId: request.targetIds[0] } };
        }
        if (request.type === HedbanzDecisionType.AnswerQuestion) {
          return { type: HedbanzDecisionType.AnswerQuestion, value: HedbanzBinaryAnswer.Yes };
        }
        const otherWord = state.players.find((p) => p.playerId !== state.self.playerId).word;
        return { type: HedbanzDecisionType.GuessWord, value: otherWord === "太阳" ? "月亮" : "太阳" };
      },
    });
    assert.ok(bot instanceof HedbanzGameInput);
    assert.ok(bot.output instanceof HedbanzGameOutput);
    bot.registerToGame(hedbanzGame, id);
    return bot;
  });

  while (hedbanzGame.getState().phase !== HedbanzPhase.Finished) {
    let progressed = false;
    for (const bot of bots) {
      if (await bot.takeTurn()) {
        progressed = true;
      }
    }
    assert.equal(progressed, true);
  }
  assert.equal(hedbanzGame.getState().rankings[0].rank, 1);
  assert.equal(hedbanzGame.getState().rankings[0].status, HedbanzPlayerStatus.Guessed);
  assert.equal(hedbanzGame.getState().rankings[1].rank, 2);
  assert.equal(hedbanzGame.getState().rankings[1].status, HedbanzPlayerStatus.Remaining);
});

test("谁是卧底四人局第二轮仍平票达半数时无人出局，十人额头猜词正常发词开局", async () => {
  const ids = playerIds(4);
  const game = new UndercoverGame({
    playerIds: ids,
    wordBank: [{ category: "文具", words: ["铅笔", "钢笔"] }],
    random: () => NO_SHUFFLE_SAMPLE,
  });
  game.start();
  finishUndercoverSpeeches(game, ids);
  // 首轮 2:2 平票（2/4 = 50%）触发加投。
  castVotes(game, {
    [ids[0]]: ids[1],
    [ids[1]]: ids[0],
    [ids[2]]: ids[0],
    [ids[3]]: ids[1],
  });
  assert.equal(game.getState().phase, UndercoverPhase.RunoffVote);
  // 次轮仍 2:2 累加后 4:4（2/4 = 50%），无人出局进入第 2 轮发言。
  castVotes(game, {
    [ids[0]]: ids[1],
    [ids[1]]: ids[0],
    [ids[2]]: ids[0],
    [ids[3]]: ids[1],
  });
  assert.equal(game.getState().phase, UndercoverPhase.Speak);
  assert.equal(game.getState().round, 2);
  assert.deepEqual(game.getState().eliminations, []);

  const bigHedbanz = await HedbanzGame.create({ playerIds: playerIds(10), random: () => FIRST_ITEM_SAMPLE });
  bigHedbanz.start();
  const obs = bigHedbanz.getObserverState().observer;
  assert.equal(obs.players.length, 10);
  assert.equal(new Set(obs.players.map((p) => p.word)).size, 10);
});
