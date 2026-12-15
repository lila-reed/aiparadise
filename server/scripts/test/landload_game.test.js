import assert from "node:assert/strict";
import test from "node:test";
import { createPokerDeck, PokerJoker } from "../../resources/scripts/common/games/poker/poker_cards.js";
import {
  beatsLandloadCombination,
  classifyLandloadCards,
  getLandloadLegalMoves,
  LANDLOAD_HAND_SIZE,
  LandloadCombinationType as Type,
  LandloadGame,
  LandloadGameBotContainer,
  LandloadGameBotExample,
  LandloadGameInput,
  LandloadGameOutput,
  LandloadPhase,
  LandloadRank,
  LandloadRole,
  LandloadSpring,
} from "../../resources/scripts/common/games/poker/landload/index.js";

const IDS = ["one", "two", "three"];
const SUITS = ["clubs", "diamonds", "hearts", "spades"];

/** 按点数和所需张数构造测试牌。 */
function cards(rank, count = 1) {
  return SUITS.slice(0, count).map((suit) => `${suit}_${rank}`);
}

/** 通过合法的洗牌随机源为实时对局构造固定牌序。 */
function gameWithHands(requiredHands, bottomCards) {
  const deck = createPokerDeck(true);
  const reserved = new Set([...requiredHands.flat(), ...bottomCards]);
  const unassigned = deck.filter((card) => !reserved.has(card));
  const hands = requiredHands.map((hand) => [
    ...hand,
    ...unassigned.splice(0, LANDLOAD_HAND_SIZE - hand.length),
  ]);
  const desiredDeck = [
    ...Array.from({ length: LANDLOAD_HAND_SIZE }, (_, index) => hands.map((hand) => hand[index])).flat(),
    ...bottomCards,
  ];
  const samples = [];
  for (let index = deck.length - 1; index > 0; index -= 1) {
    const sourceIndex = deck.indexOf(desiredDeck[index]);
    assert.ok(sourceIndex >= 0 && sourceIndex <= index);
    samples.push((sourceIndex + 0.5) / (index + 1));
    [deck[index], deck[sourceIndex]] = [deck[sourceIndex], deck[index]];
  }
  const game = new LandloadGame({ playerIds: IDS, firstBidder: 0, random: () => samples.shift() });
  game.start();
  for (const [index, hand] of hands.entries()) {
    assert.deepEqual(game.getState(index).self.hand, hand);
  }
  return game;
}

test("识别 14 种斗地主牌型，带牌不参与同型比较", () => {
  const triple = cards(3, 3);
  const airplane = [...triple, ...cards(4, 3)];
  const four = cards(3, 4);
  const fixtures = [
    [cards(3), Type.Single],
    [cards(3, 2), Type.Pair],
    [triple, Type.Triple],
    [[...triple, ...cards(2)], Type.TripleSingle],
    [[...triple, ...cards(2, 2)], Type.TriplePair],
    [[3, 4, 5, 6, 7].flatMap((rank) => cards(rank)), Type.Straight],
    [[3, 4, 5].flatMap((rank) => cards(rank, 2)), Type.PairStraight],
    [airplane, Type.Airplane],
    [[...airplane, ...cards(5), ...cards(2)], Type.AirplaneSingles],
    [[...airplane, ...cards(5, 2), ...cards(2, 2)], Type.AirplanePairs],
    [[...four, ...cards(4), ...cards(5)], Type.FourTwoSingles],
    [[...four, ...cards(4, 2), ...cards(5, 2)], Type.FourTwoPairs],
    [four, Type.Bomb],
    [[PokerJoker.Black, PokerJoker.Red], Type.Rocket],
  ];
  for (const [hand, type] of fixtures) {
    assert.equal(classifyLandloadCards([...hand].reverse()).type, type);
    assert.equal(classifyLandloadCards(hand).cardCount, hand.length);
    const moves = getLandloadLegalMoves(hand);
    assert.ok(moves.some((move) => move.combination.type === type && move.cardIds.length === hand.length));
  }

  assert.equal(classifyLandloadCards(cards(2)).mainRank, LandloadRank.Two);
  assert.equal(classifyLandloadCards([PokerJoker.Red]).mainRank, LandloadRank.BigJoker);
  for (const hand of [
    ["missing"],
    ["clubs_3", "clubs_3"],
    [2, 3, 4, 5, 6].flatMap((rank) => cards(rank)),
    ["j", "q", "k", "a", 2].flatMap((rank) => cards(rank)),
    [...cards("a", 3), ...cards(2, 3)],
    [...airplane, PokerJoker.Black, PokerJoker.Red],
    [...airplane, ...cards(5, 2)],
    [...cards(3, 4), ...cards(4, 4)],
  ]) {
    assert.equal(classifyLandloadCards(hand), null);
  }

  const higherBody = classifyLandloadCards([...cards(4, 3), ...cards(5)]);
  const lowerBody = classifyLandloadCards([...triple, PokerJoker.Red]);
  const bomb = classifyLandloadCards(four);
  const rocket = classifyLandloadCards([PokerJoker.Black, PokerJoker.Red]);
  assert.equal(beatsLandloadCombination(higherBody, lowerBody), true);
  assert.equal(beatsLandloadCombination(bomb, higherBody), true);
  assert.equal(beatsLandloadCombination(rocket, bomb), true);
  assert.equal(beatsLandloadCombination(rocket, rocket), false);
  assert.equal(beatsLandloadCombination(bomb, classifyLandloadCards(cards(4, 4))), false);
  const shortStraight = classifyLandloadCards([3, 4, 5, 6, 7].flatMap((rank) => cards(rank)));
  const longStraight = classifyLandloadCards([4, 5, 6, 7, 8, 9].flatMap((rank) => cards(rank)));
  assert.equal(beatsLandloadCombination(longStraight, shortStraight), false);
});

test("三家不叫后重发，叫分必须递增，确定地主才公示底牌", () => {
  const randomFirstBidder = new LandloadGame({ playerIds: IDS, random: () => 0.999 });
  randomFirstBidder.start();
  assert.equal(randomFirstBidder.getState().currentPlayerId, IDS[2]);

  const game = new LandloadGame({ playerIds: IDS, firstBidder: "two", random: () => 0.999 });
  const observer = new LandloadGameInput();
  const reader = new LandloadGameInput();
  game.registerInput(observer);
  game.registerInput(reader, "two");
  const output = new LandloadGameOutput();
  game.registerOutput(output, "two");
  game.start();
  assert.deepEqual(observer.getState().players.map((player) => player.handSize), [17, 17, 17]);
  assert.equal(observer.getState().self, null);
  assert.deepEqual(reader.getState().self.legalBids, [0, 1, 2, 3]);
  assert.deepEqual(reader.getState().bottomCards, []);
  assert.throws(() => game.submitBid("one", 3));
  assert.throws(() => output.submitBid(4), RangeError);
  assert.throws(() => game.redeal());
  output.submitBid(0);
  game.submitBid("three", 0);
  game.submitBid("one", 0);
  assert.equal(game.getState().phase, LandloadPhase.Redeal);
  game.redeal();
  assert.equal(game.getState().dealNumber, 2);
  assert.equal(game.getState().currentPlayerId, "three");
  assert.deepEqual(game.getState().bids, []);

  game.submitBid("three", 1);
  assert.deepEqual(game.getState("one").self.legalBids, [0, 2, 3]);
  assert.throws(() => game.submitBid("one", 1), RangeError);
  game.submitBid("one", 2);
  output.submitBid(0);
  const state = observer.getState();
  assert.equal(state.currentPlayerId, "one");
  assert.equal(state.landlordId, "one");
  assert.equal(state.highestBid, 2);
  assert.equal(state.bottomCards.length, 3);
  assert.deepEqual(state.players.map((player) => player.role), [LandloadRole.Landlord, LandloadRole.Farmer, LandloadRole.Farmer]);
  assert.deepEqual(state.players.map((player) => player.handSize), [20, 17, 17]);
  assert.ok(state.bottomCards.every((card) => game.getState("one").self.hand.includes(card)));
  state.bottomCards.pop();
  assert.equal(observer.getState().bottomCards.length, 3);
});

test("地主首引，两次过牌交还牌权，炸弹、王炸与春天分别翻倍", () => {
  const bombs = [3, 4, 5, 6].map((rank) => cards(rank, 4));
  const kings = cards("k", 2);
  const game = gameWithHands(
    [[...bombs.flat(), kings[0]], [], []],
    [kings[1], PokerJoker.Black, PokerJoker.Red]
  );
  game.submitBid(0, 3);
  assert.equal(game.getState().bids.length, 1);
  assert.throws(() => game.playCards(0, []));
  assert.throws(() => game.playCards(0, [kings[0], kings[0]]), RangeError);
  game.playCards(0, kings);
  assert.equal(game.getState(1).self.canPass, true);
  assert.throws(() => game.playCards(1, [game.getState(1).self.hand[0]]), RangeError);
  game.playCards(1, []);
  game.playCards(2, []);
  assert.equal(game.getState().currentPlayerId, IDS[0]);
  assert.equal(game.getState().currentPlay, null);
  for (const bomb of bombs) {
    game.playCards(0, bomb);
    game.playCards(1, []);
    game.playCards(2, []);
  }
  assert.equal(game.getState().multiplier, 16);
  game.playCards(0, [PokerJoker.Black, PokerJoker.Red]);
  const state = game.getState();
  assert.equal(state.phase, LandloadPhase.GameOver);
  assert.equal(state.result.spring, LandloadSpring.Spring);
  assert.equal(state.result.winningRole, LandloadRole.Landlord);
  assert.deepEqual(state.result.winnerIds, [IDS[0]]);
  assert.equal(state.multiplier, 64);
  assert.deepEqual(state.result.scores.map(({ delta }) => delta), [384, -192, -192]);
  assert.throws(() => game.playCards(0, []));
});

test("任一农民出完即两名农民取胜，地主只出一手时为反春天", () => {
  const game = gameWithHands([cards(3), cards(4), []], ["clubs_a", "diamonds_a", PokerJoker.Black]);
  game.submitBid(0, 2);
  game.submitBid(1, 0);
  game.submitBid(2, 0);
  game.playCards(0, cards(3));
  game.playCards(1, cards(4));
  while (game.getState().phase === LandloadPhase.Playing) {
    game.playCards(2, []);
    game.playCards(0, []);
    game.playCards(1, game.getState(1).self.hand.slice(0, 1));
  }
  const { result, multiplier } = game.getState();
  assert.equal(result.finisherId, IDS[1]);
  assert.equal(result.spring, LandloadSpring.ReverseSpring);
  assert.equal(result.winningRole, LandloadRole.Farmer);
  assert.deepEqual(result.winnerIds, [IDS[1], IDS[2]]);
  assert.equal(multiplier, 2);
  assert.deepEqual(result.scores.map(({ delta }) => delta), [-8, 4, 4]);
});

test("回放经 JSON 往返后保留无人叫分、重发、过牌与未结束的对局状态", () => {
  const game = new LandloadGame({ playerIds: IDS, firstBidder: 0, random: () => 0.999 });
  const steps = [
    () => game.start(),
    () => game.submitBid(0, 0),
    () => game.submitBid(1, 0),
    () => game.submitBid(2, 0),
    () => game.redeal(),
    () => game.submitBid(1, 3),
    () => game.playCards(1, game.getState(1).self.legalPlays[0].cardIds),
    () => game.playCards(2, []),
  ];
  const snapshots = steps.map((step) => {
    step();
    return [game.getState(), ...IDS.map((seat) => game.getState(seat))];
  });
  const dataset = JSON.parse(JSON.stringify(game.exportReplayDataset()));
  const replay = LandloadGame.createReplay(dataset);
  assert.throws(() => replay.registerOutput(new LandloadGameOutput(), 0));
  dataset.actions[0].deck.reverse();
  for (const views of snapshots) {
    assert.equal(replay.advanceReplay(), true);
    const actual = [replay.getState(), ...IDS.map((seat) => replay.getState(seat))];
    assert.deepEqual(actual.map((state) => ({ ...state, isReplay: false, isReplayFinished: false })), views);
  }
  assert.equal(replay.advanceReplay(), false);
  assert.equal(replay.isReplayFinished, true);
  assert.deepEqual(replay.exportReplayDataset(), game.exportReplayDataset());

  const invalid = game.exportReplayDataset();
  invalid.actions[1].playerId = IDS[2];
  const invalidReplay = LandloadGame.createReplay(invalid);
  invalidReplay.advanceReplay();
  assert.throws(() => invalidReplay.advanceReplay());
  assert.equal(invalidReplay.getState().actionCount, 1);
});

test("异步机器人只能提交当前操作，取消绑定后可以重新注册", async () => {
  const game = new LandloadGame({ playerIds: IDS, firstBidder: 0, random: () => 0.999 });
  let resolvePlay;
  const bot = new LandloadGameBotContainer({
    chooseBid: async () => 3,
    choosePlay: () => new Promise((resolve) => {
      resolvePlay = resolve;
    }),
  });
  const registration = bot.registerToGame(game, IDS[0]);
  game.start();
  assert.equal(await bot.takeTurn(), true);
  assert.equal(bot.getState().landlordId, IDS[0]);
  const firstPlay = bot.getState().self.legalPlays[0].cardIds;
  const pendingDecision = bot.takeTurn();
  bot.output.playCards(firstPlay);
  game.playCards(1, []);
  game.playCards(2, []);
  assert.equal(bot.getState().currentPlayerId, IDS[0]);
  resolvePlay(firstPlay);
  assert.equal(await pendingDecision, false);
  assert.equal(bot.getState().playHistory.length, 3);

  registration.cancel();
  assert.equal(bot.isRegistered, false);
  assert.equal(bot.output.isRegistered, false);
  assert.throws(() => bot.output.playCards(firstPlay));
  bot.registerToGame(game, 0);
  const nextPlay = bot.getState().self.legalPlays[0].cardIds;
  const validDecision = bot.takeTurn();
  resolvePlay(nextPlay);
  assert.equal(await validDecision, true);
  bot.unregister();
});

test("斗地主示例机器人通过容器完成叫分、出牌和过牌", async () => {
  const game = new LandloadGame({ playerIds: IDS, firstBidder: 0, random: () => 0.999 });
  const bots = new Map(IDS.map((playerId) => {
    const bot = new LandloadGameBotContainer(new LandloadGameBotExample());
    bot.registerToGame(game, playerId);
    return [playerId, bot];
  }));
  game.start();
  while (game.getState().phase !== LandloadPhase.GameOver) {
    const { actionCount, currentPlayerId } = game.getState();
    assert.ok(actionCount < 170);
    assert.equal(await bots.get(currentPlayerId).takeTurn(), true);
  }
  const { result, playHistory } = game.getState();
  assert.ok(result.winnerIds.includes(result.finisherId));
  assert.ok(playHistory.some((play) => play.cardIds.length === 0));
  assert.ok(playHistory.some((play) => play.cardIds.length > 1));
});

test("继续斗地主保留积分，重发不增加局数，回放逐局恢复积分", () => {
  const game = new LandloadGame({ playerIds: IDS, firstBidder: 0, random: () => 0.999 });
  const bot = new LandloadGameBotExample();

  /** 由首叫座位做地主，并使用示例策略完成当前局。 */
  function finishRound() {
    game.submitBid(game.getState().currentPlayerId, 3);
    while (game.getState().phase === LandloadPhase.Playing) {
      const { currentPlayerId } = game.getState();
      game.playCards(currentPlayerId, bot.choosePlay(game.getState(currentPlayerId)));
    }
    return game.getState();
  }

  game.start();
  assert.throws(() => game.startNextRound());
  const first = finishRound();
  const firstScores = first.result.scores.map(({ delta }) => delta);
  assert.deepEqual(first.players.map(({ score }) => score), firstScores);

  const singleRound = game.exportReplayDataset();
  assert.equal(singleRound.version, 1);
  const singleReplay = LandloadGame.createReplay(singleRound);
  while (singleReplay.advanceReplay()) {}
  assert.deepEqual(singleReplay.getState().players.map(({ score }) => score), firstScores);

  game.startNextRound();
  const next = game.getState();
  assert.equal(next.phase, LandloadPhase.Bidding);
  assert.equal(next.roundNumber, 2);
  assert.equal(next.dealNumber, 2);
  assert.equal(next.currentPlayerId, IDS[1]);
  assert.equal(next.landlordId, null);
  assert.equal(next.currentPlay, null);
  assert.equal(next.result, null);
  assert.equal(next.highestBid, 0);
  assert.equal(next.multiplier, 1);
  assert.deepEqual(next.bottomCards, []);
  assert.deepEqual(next.bids, []);
  assert.deepEqual(next.playHistory, []);
  assert.ok(next.players.every(({ handSize, role }) => handSize === LANDLOAD_HAND_SIZE && role === null));
  assert.deepEqual(next.players.map(({ score }) => score), firstScores);
  for (let index = 0; index < IDS.length; index += 1) {
    game.submitBid(game.getState().currentPlayerId, 0);
  }
  game.redeal();
  assert.equal(game.getState().roundNumber, 2);
  assert.equal(game.getState().dealNumber, 3);
  assert.deepEqual(game.getState().players.map(({ score }) => score), firstScores);

  const second = finishRound();
  const total = second.result.scores.map(({ delta }, index) => firstScores[index] + delta);
  assert.deepEqual(second.players.map(({ score }) => score), total);

  const dataset = JSON.parse(JSON.stringify(game.exportReplayDataset()));
  assert.equal(dataset.version, 2);
  const replay = LandloadGame.createReplay(dataset);
  for (let index = 0; index < first.actionCount; index += 1) replay.advanceReplay();
  assert.deepEqual(replay.getState().result, first.result);
  replay.advanceReplay();
  assert.equal(replay.getState().roundNumber, 2);
  assert.deepEqual(replay.getState().players.map(({ score }) => score), firstScores);
  while (replay.advanceReplay()) {}
  assert.deepEqual({ ...replay.getState(), isReplay: false, isReplayFinished: false }, second);
});

/** 根据敌我座位、剩牌和前一手，为斗地主策略构造合法候选。 */
function chooseLandloadPlay(hand, handSizes, { landlordId = IDS[0], leadPlayer, leadCards } = {}) {
  const currentPlay = leadCards
    ? { playerId: leadPlayer, cardIds: leadCards, combination: classifyLandloadCards(leadCards) }
    : null;
  return new LandloadGameBotExample().choosePlay({
    landlordId,
    currentPlay,
    players: IDS.map((playerId, index) => ({ playerId, handSize: handSizes[index] })),
    self: {
      playerId: IDS[0],
      hand,
      canPass: currentPlay !== null,
      legalPlays: getLandloadLegalMoves(hand, currentPlay?.combination ?? null),
    },
  });
}

test("斗地主机器人在敌方剩牌少时优先用较大的合法牌堵牌", () => {
  const hand = ["clubs_6", "clubs_k", "clubs_2"];
  const follow = { leadPlayer: IDS[2], leadCards: ["clubs_5"] };
  assert.deepEqual(chooseLandloadPlay(hand, [3, 7, 4], follow), ["clubs_6"]);
  assert.deepEqual(chooseLandloadPlay(hand, [3, 7, 2], follow), ["clubs_2"]);

  const leadHand = [...cards(3, 2), ...cards(7, 2), "clubs_a"];
  assert.deepEqual(chooseLandloadPlay(leadHand, [5, 2, 7]), cards(7, 2));
});

test("斗地主机器人阻击报单时优先组合牌，必须出单张时选最大的牌", () => {
  const pair = cards(4, 2);
  assert.deepEqual(chooseLandloadPlay([...pair, "clubs_a", "clubs_2"], [4, 1, 8]), pair);
  assert.deepEqual(chooseLandloadPlay(["clubs_3", "clubs_a", "clubs_2"], [3, 1, 8]), ["clubs_2"]);

  const follow = { leadPlayer: IDS[1], leadCards: ["clubs_5"] };
  const bomb = cards(9, 4);
  assert.deepEqual(chooseLandloadPlay([...bomb, "clubs_k"], [5, 1, 8], follow), bomb);
  assert.deepEqual(chooseLandloadPlay(["clubs_6", "clubs_k", "clubs_2"], [3, 1, 8], follow), ["clubs_2"]);
});

test("斗地主机器人区分报单的农民队友和即将接牌的地主", () => {
  const hand = ["clubs_6", "clubs_k", "clubs_2"];
  assert.deepEqual(chooseLandloadPlay(hand, [3, 7, 1], {
    landlordId: IDS[1], leadPlayer: IDS[1], leadCards: ["clubs_5"],
  }), ["clubs_6"]);
  assert.deepEqual(chooseLandloadPlay(hand, [3, 1, 4], {
    landlordId: IDS[1], leadPlayer: IDS[2], leadCards: ["clubs_5"],
  }), ["clubs_2"]);
  assert.deepEqual(chooseLandloadPlay(hand, [3, 4, 1], {
    landlordId: IDS[2], leadPlayer: IDS[1], leadCards: ["clubs_5"],
  }), []);
});

test("农民首引时用最小单张接应报单队友，自己能走完时优先走完", () => {
  const farmer = { landlordId: IDS[1] };
  const pair = cards(6, 2);
  const hand = [...pair, "clubs_k"];
  assert.deepEqual(chooseLandloadPlay(hand, [3, 3, 1], farmer), ["clubs_6"]);
  assert.deepEqual(chooseLandloadPlay(hand, [3, 4, 1], farmer), ["clubs_6"]);
  assert.deepEqual(chooseLandloadPlay(hand, [3, 2, 1], farmer), pair);
  assert.deepEqual(chooseLandloadPlay(hand, [3, 3, 2], farmer), pair);
  assert.deepEqual(chooseLandloadPlay(hand, [3, 3, 1]), pair);
  assert.deepEqual(chooseLandloadPlay(pair, [2, 3, 1], farmer), pair);
  assert.deepEqual(chooseLandloadPlay(hand, [3, 3, 1], {
    ...farmer, leadPlayer: IDS[2], leadCards: ["clubs_5"],
  }), []);
});
