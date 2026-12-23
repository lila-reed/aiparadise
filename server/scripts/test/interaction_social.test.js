import assert from "node:assert/strict";
import test from "node:test";
import { HedbanzGame, HedbanzDecisionType, HedbanzPhase } from "../../resources/scripts/common/games/interaction/hedbanz/index.js";
import { UndercoverGame, UndercoverDecisionType, UndercoverPhase, UndercoverRole } from "../../resources/scripts/common/games/interaction/undercover/index.js";

const ids = ["seat-0", "seat-1", "seat-2", "seat-3"];
const hedbanzBank = [{ category: "animals", words: ["otter", "fox", "owl", "bear"] }];
const undercoverBank = [{ category: "fruit", words: ["apple", "pear"] }];

function act(game, playerId, value) {
  const request = game.getState(playerId).self.request;
  assert.ok(request, `expected request for ${playerId}`);
  game.submitDecision(playerId, { type: request.type, value }, request.id);
  return request;
}

function hedbanzWrongGuess(game, playerId, guess) {
  act(game, playerId, { question: "Is it an animal?" });
  const responder = ids.find((id) => game.getState(id).self.request?.type === HedbanzDecisionType.AnswerQuestion);
  act(game, responder, "yes");
  act(game, playerId, guess);
}

function replayToEnd(Game, game, playerIds) {
  const dataset = JSON.parse(JSON.stringify(game.exportReplayDataset()));
  const replay = Game.createReplay(dataset);
  while (replay.advanceReplay()) {}
  assert.deepEqual(replay.exportReplayDataset(), dataset);
  for (const playerId of [null, ...playerIds]) {
    assert.deepEqual(replay.getState(playerId), { ...game.getState(playerId), isReplay: true });
  }
}

test("hedbanz schedules comments after wrong guesses and reflection after final result", () => {
  const playerIds = ids.slice(0, 2);
  const game = new HedbanzGame({ playerIds, wordBank: hedbanzBank, maxGuesses: 1, socialRounds: true, random: () => 0 });
  game.start();
  hedbanzWrongGuess(game, playerIds[0], "wrong");

  assert.equal(game.getState().phase, HedbanzPhase.Comment);
  assert.equal(game.getState().socialSpeakerId, playerIds[1]);
  const commentRequest = game.getState(playerIds[1]).self.request;
  assert.deepEqual(
    { type: commentRequest.type, channel: commentRequest.channel, targetId: commentRequest.targetId, guess: commentRequest.guess, allowSkip: commentRequest.allowSkip },
    { type: "speak", channel: "public", targetId: playerIds[0], guess: "wrong", allowSkip: false },
  );
  game.submitDecision(playerIds[1], { type: "speak", value: "Maybe think of a mammal." }, commentRequest.id);
  assert.equal(game.getState().phase, HedbanzPhase.Reflection);
  assert.deepEqual(game.getState().rankings.map(({ playerId }) => playerId).sort(), [...playerIds].sort());
  assert.equal(game.getState().players[0].word, game.getObserverState().observer.players[0].word);
  for (const playerId of playerIds) {
    const request = game.getState(playerId).self.request;
    assert.equal(request.type, "speak");
    assert.equal(request.channel, "public");
    game.submitDecision(playerId, { type: "speak", value: `reflection ${playerId}` }, request.id);
  }
  assert.equal(game.getState().phase, HedbanzPhase.Finished);
  assert.deepEqual(game.getState().socialHistory.map(({ topic, playerId }) => [topic, playerId]), [
    ["comment", playerIds[1]], ["reflection", playerIds[0]], ["reflection", playerIds[1]],
  ]);
  assert.equal(game.exportReplayDataset().options.socialRounds, true);
  replayToEnd(HedbanzGame, game, playerIds);
});

test("三人猜词按座次点评，已出局玩家也能发言，跳过不触发点评", () => {
  const players = ids.slice(0, 3);
  const game = new HedbanzGame({ playerIds: players, wordBank: hedbanzBank, maxGuesses: 1, socialRounds: true });
  game.start();
  act(game, ids[0], { question: "是动物吗？" });
  act(game, ids[1], "对呀");
  assert.deepEqual(game.getState().currentQuestion.answers, []);
  act(game, ids[2], "没错");
  act(game, ids[0], null);
  assert.equal(game.getState().phase, HedbanzPhase.AskQuestion);
  hedbanzWrongGuessWithTarget(ids[1], ids[2]);
  assert.equal(game.getState().socialSpeakerId, ids[0]);
  assert.equal(game.getState(ids[2]).self.request, null);
  act(game, ids[0], "想想毛色");
  act(game, ids[2], "加油！");
  hedbanzWrongGuessWithTarget(ids[2], ids[0]);
  act(game, ids[0], "差一点");
  act(game, ids[1], "下次一定猜中");
  const { phase, socialHistory } = game.getState();
  assert.equal(phase, HedbanzPhase.Reflection);
  assert.deepEqual(socialHistory.map(item => item.targetId), [ids[1], ids[1], ids[2], ids[2]]);
  assert.equal(new Set(socialHistory.map(item => item.requestId)).size, 4);
  for (const id of players) act(game, id, "赛后感言");
  replayToEnd(HedbanzGame, game, players);

  function hedbanzWrongGuessWithTarget(player, targetId) {
    act(game, player, { question: "会飞吗？", targetId });
    act(game, targetId, "不会哦");
    act(game, player, "错误猜测");
  }
});

test("旧回放未指定社交环节时仍按原有规则推进", () => {
  const playerIds = ids.slice(0, 2);
  const game = new HedbanzGame({ playerIds, wordBank: hedbanzBank, random: () => 0 });
  game.start();
  hedbanzWrongGuess(game, playerIds[0], "错误猜测");
  assert.equal(game.getState().phase, HedbanzPhase.AskQuestion);
  assert.deepEqual(game.getState().socialHistory, []);
  const dataset = game.exportReplayDataset();
  delete dataset.options.socialRounds;
  const replay = HedbanzGame.createReplay(dataset);
  while (replay.advanceReplay()) {}
  assert.equal(replay.getState().phase, HedbanzPhase.AskQuestion);
});

test("undercover reveals final results in reflection and finishes after every seat speaks", () => {
  const game = new UndercoverGame({ playerIds: ids, undercoverCount: 1, wordBank: undercoverBank, socialRounds: true, random: () => 0 });
  game.start();
  const roles = game.getObserverState().observer.players;
  const undercoverId = roles.find(({ role }) => role === UndercoverRole.Undercover).playerId;
  for (const playerId of ids) {
    const request = game.getState(playerId).self.request;
    assert.equal(request.type, "speak");
    game.submitDecision(playerId, { type: "speak", value: `clue ${playerId}` }, request.id);
  }
  const civilianId = roles.find(({ role }) => role === UndercoverRole.Civilian).playerId;
  for (const playerId of ids) act(game, playerId, playerId === undercoverId ? civilianId : undercoverId);

  const state = game.getState();
  assert.equal(state.phase, UndercoverPhase.Reflection);
  assert.equal(state.civilianWord, game.getObserverState().observer.civilianWord);
  assert.ok(state.players.every(({ role, word }) => role !== null && word !== null));
  assert.equal(state.socialSpeakerId, ids[0]);
  for (const playerId of ids) {
    const request = game.getState(playerId).self.request;
    assert.deepEqual({ type: request.type, channel: request.channel, allowSkip: request.allowSkip }, { type: "speak", channel: "public", allowSkip: false });
    game.submitDecision(playerId, { type: "speak", value: `reflection ${playerId}` }, request.id);
  }
  assert.equal(game.getState().phase, UndercoverPhase.Finished);
  assert.equal(game.getState().winner, UndercoverRole.Civilian);
  assert.deepEqual(game.getState().socialHistory.map(({ playerId }) => playerId), ids);
  assert.equal(game.exportReplayDataset().options.socialRounds, true);
  replayToEnd(UndercoverGame, game, ids);
});

