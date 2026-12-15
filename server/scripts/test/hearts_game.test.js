import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import {
  createPokerDeck,
  getPokerCard,
  PokerJoker,
  PokerRank,
  PokerSuit,
  shufflePokerDeck,
} from "../../resources/scripts/common/games/poker/poker_cards.js";
import {
  HEARTS_PASS_COUNT,
  HEARTS_TRICKS_PER_ROUND,
  HeartsGame,
  HeartsGameBotContainer,
  HeartsGameBotExample,
  HeartsGameInput,
  HeartsGameOutput,
  HeartsPassDirection,
  HeartsPhase,
} from "../../resources/scripts/common/games/poker/hearts/index.js";
import { getLegalCards } from "../../resources/scripts/common/games/poker/hearts/hearts_rules.js";

const PLAYERS = ["north", "east", "south", "west"];
const NO_SHUFFLE_SAMPLE = 0.999;

/** 构造能将标准牌组洗成指定顺序的随机源。 */
function randomForDeck(targetDeck) {
  const deck = createPokerDeck();
  const samples = [];
  for (let index = deck.length - 1; index > 0; index -= 1) {
    const sourceIndex = deck.indexOf(targetDeck[index]);
    assert.ok(sourceIndex >= 0 && sourceIndex <= index);
    samples.push((sourceIndex + 0.5) / (index + 1));
    [deck[index], deck[sourceIndex]] = [deck[sourceIndex], deck[index]];
  }
  let sampleIndex = 0;
  return () => samples[sampleIndex++];
}

/** 根据首轮换牌后应出现的手牌创建对局。 */
function startWithHands(requiredCards, excludedSuitBySeat = [], scoreLimit = 100) {
  const reserved = new Set(requiredCards.flat());
  const remaining = createPokerDeck().filter((card) => !reserved.has(card));
  const hands = requiredCards.map((cards) => [...cards]);
  const seatsNeedingSuit = PLAYERS.map((_, index) => index)
    .sort((left, right) => Number(Boolean(excludedSuitBySeat[right])) - Number(Boolean(excludedSuitBySeat[left])));
  for (const playerIndex of seatsNeedingSuit) {
    const hand = hands[playerIndex];
    while (hand.length < HEARTS_TRICKS_PER_ROUND) {
      const cardIndex = remaining.findIndex((card) => getPokerCard(card).suit !== excludedSuitBySeat[playerIndex]);
      assert.notEqual(cardIndex, -1);
      hand.push(remaining.splice(cardIndex, 1)[0]);
    }
  }
  const initialHands = hands.map((hand, index) => [
    ...hand.slice(0, -HEARTS_PASS_COUNT),
    ...hands[(index + 1) % PLAYERS.length].slice(-HEARTS_PASS_COUNT),
  ]);
  const deck = hands[0].flatMap((_, index) => initialHands.map((hand) => hand[index]));
  const game = new HeartsGame({ playerIds: PLAYERS, scoreLimit, random: randomForDeck(deck) });
  game.start();
  for (const playerId of PLAYERS) {
    game.submitPass(playerId, game.getState(playerId).self.hand.slice(-HEARTS_PASS_COUNT));
  }
  assert.deepEqual(PLAYERS.map((playerId) => game.getState(playerId).self.hand), hands);
  return game;
}

/** 从当前进度开始，每次提交一张合法牌，直至本轮结算。 */
function finishRound(game, afterPlay = () => {}) {
  while (game.getState().phase === HeartsPhase.Playing) {
    const { currentPlayerId } = game.getState();
    const [card] = game.getState(currentPlayerId).self.legalCards;
    assert.ok(card);
    game.playCard(currentPlayerId, card);
    afterPlay();
  }
}

test("扑克牌牌组可独立洗牌，所有牌标识都对应现有图片", () => {
  const deck = createPokerDeck();
  const withJokers = createPokerDeck(true);
  assert.equal(new Set(deck).size, 52);
  assert.deepEqual(withJokers, [...deck, PokerJoker.Black, PokerJoker.Red]);
  assert.equal(getPokerCard("clubs_a").rank, PokerRank.Ace);
  assert.equal(getPokerCard("joker_black").suit, null);
  assert.equal(getPokerCard("missing"), null);
  for (const card of withJokers) {
    const faceUrl = new URL(`../../resources/image/poker/${getPokerCard(card).imageFile}`, import.meta.url);
    assert.ok(existsSync(faceUrl), card);
  }
  const shuffled = shufflePokerDeck(deck, () => 0);
  assert.notDeepEqual(shuffled, deck);
  assert.deepEqual(new Set(shuffled), new Set(deck));
  assert.deepEqual(deck, createPokerDeck());
  assert.throws(() => shufflePokerDeck(deck, () => 1), RangeError);
});

test("四轮换牌方向循环，四人提交之前手牌和收牌信息保持独立", () => {
  const game = new HeartsGame({ playerIds: PLAYERS, scoreLimit: 1000, random: () => NO_SHUFFLE_SAMPLE });
  const spectator = new HeartsGameInput();
  const player = new HeartsGameInput();
  game.registerInput(spectator);
  game.registerInput(player, PLAYERS[0]);
  game.start();
  const directions = [
    HeartsPassDirection.Left, HeartsPassDirection.Right, HeartsPassDirection.Across, HeartsPassDirection.Hold,
    HeartsPassDirection.Left,
  ];
  const offsets = [1, -1, 2, 0, 1];

  for (const [index, direction] of directions.entries()) {
    if (index > 0) {
      game.startNextRound();
    }
    assert.equal(spectator.getState().self, null);
    assert.equal(spectator.getState().passDirection, direction);
    assert.equal(player.getState().self.canPass, direction !== HeartsPassDirection.Hold);
    const hands = PLAYERS.map((playerId) => game.getState(playerId).self.hand);
    if (direction === HeartsPassDirection.Hold) {
      assert.equal(game.getState().phase, HeartsPhase.Playing);
      assert.throws(() => game.submitPass(0, hands[0].slice(0, HEARTS_PASS_COUNT)));
    } else {
      const passes = hands.map((hand) => hand.slice(0, HEARTS_PASS_COUNT));
      assert.throws(() => game.submitPass(0, passes[0].slice(1)), RangeError);
      assert.throws(() => game.submitPass(0, [passes[0][0], passes[0][0], passes[0][1]]), RangeError);
      assert.throws(() => game.submitPass(0, passes[1]), RangeError);
      for (const [seat, playerId] of PLAYERS.entries()) {
        game.submitPass(playerId, passes[seat]);
        if (seat < PLAYERS.length - 1) {
          assert.equal(game.getState().phase, HeartsPhase.Passing);
          assert.deepEqual(player.getState().self.hand, hands[0]);
          assert.deepEqual(game.getState(1).self.receivedCards, []);
          assert.throws(() => game.submitPass(playerId, passes[seat]));
        }
      }
      for (const [seat, playerId] of PLAYERS.entries()) {
        const passedFrom = (seat - offsets[index] + PLAYERS.length) % PLAYERS.length;
        const { self } = game.getState(playerId);
        assert.deepEqual(self.passedCards, passes[seat]);
        assert.deepEqual(self.receivedCards, passes[passedFrom]);
        assert.deepEqual(self.hand, [...hands[seat].slice(HEARTS_PASS_COUNT), ...passes[passedFrom]]);
      }
    }
    const ownerOfOpeningCard = PLAYERS.find((playerId) => game.getState(playerId).self.hand.includes("clubs_2"));
    assert.equal(game.getState().currentPlayerId, ownerOfOpeningCard);
    finishRound(game);
    assert.equal(game.getState().phase, HeartsPhase.RoundEnded);
  }
});

test("出牌遵守梅花 2 开局、跟花色、首墩禁罚分和红桃破门规则", () => {
  const game = startWithHands([
    ["clubs_2", "hearts_2", "spades_2"],
    ["clubs_a", "clubs_k", "spades_a", "hearts_3"],
    ["spades_q", "hearts_4", "diamonds_a"],
    ["clubs_3", "spades_k"],
  ], [null, null, PokerSuit.Clubs]);

  assert.deepEqual(game.getState(0).self.legalCards, ["clubs_2"]);
  assert.throws(() => game.playCard(1, "clubs_a"));
  assert.throws(() => game.playCard(0, "spades_2"), RangeError);
  game.playCard(0, "clubs_2");
  assert.throws(() => game.playCard(1, "spades_a"), RangeError);
  game.playCard(1, "clubs_a");
  assert.throws(() => game.playCard(2, "hearts_4"), RangeError);
  assert.throws(() => game.playCard(2, "spades_q"), RangeError);
  game.playCard(2, "diamonds_a");
  game.playCard(3, "clubs_3");
  assert.equal(game.getState().completedTricks[0].winnerId, PLAYERS[1]);
  assert.equal(game.getState().currentPlayerId, PLAYERS[1]);

  assert.throws(() => game.playCard(1, "hearts_3"), RangeError);
  game.playCard(1, "spades_a");
  game.playCard(2, "spades_q");
  game.playCard(3, "spades_k");
  game.playCard(0, "spades_2");
  assert.equal(game.getState().completedTricks[1].points, 13);
  assert.equal(game.getState().heartsBroken, false);

  game.playCard(1, "clubs_k");
  game.playCard(2, "hearts_4");
  assert.equal(game.getState().heartsBroken, true);
  for (const seat of [3, 0]) {
    game.playCard(seat, game.getState(seat).self.legalCards[0]);
  }
  assert.ok(game.getState(1).self.legalCards.includes("hearts_3"));
  finishRound(game);
  const { lastRound } = game.getState();
  assert.equal(lastRound.moonPlayerId, null);
  assert.equal(lastRound.scores.reduce((total, score) => total + score.addedPoints, 0), 26);
});

test("首墩只有罚分牌时可以垫红桃", () => {
  const penaltyHand = createPokerDeck().filter((card) => getPokerCard(card).suit === PokerSuit.Hearts).slice(0, -1);
  const game = startWithHands([["clubs_2"], ["clubs_a"], [...penaltyHand, "spades_q"], []]);
  game.playCard(0, "clubs_2");
  game.playCard(1, "clubs_a");
  assert.deepEqual(game.getState(2).self.legalCards, penaltyHand);
  game.playCard(2, penaltyHand[0]);
  assert.equal(game.getState().heartsBroken, true);
});

test("射月按轮结算，最低累计分获胜并拒绝开启新一轮", () => {
  const clubs = createPokerDeck().filter((card) => getPokerCard(card).suit === PokerSuit.Clubs);
  const game = startWithHands([clubs, [], [], []], [], 26);
  finishRound(game);
  const state = game.getState();
  assert.equal(state.completedTricks.length, HEARTS_TRICKS_PER_ROUND);
  assert.equal(state.phase, HeartsPhase.GameOver);
  assert.equal(state.lastRound.moonPlayerId, PLAYERS[0]);
  assert.deepEqual(state.lastRound.scores.map((score) => score.capturedPoints), [26, 0, 0, 0]);
  assert.deepEqual(state.lastRound.scores.map((score) => score.addedPoints), [0, 26, 26, 26]);
  assert.deepEqual(state.winnerIds, [PLAYERS[0]]);
  assert.throws(() => game.startNextRound());
});

test("JSON 回放逐个重建操作，包括轮次结算和未打完的换牌", () => {
  const game = new HeartsGame({ playerIds: PLAYERS, random: () => NO_SHUFFLE_SAMPLE });
  const snapshots = [];
  const views = [null, ...PLAYERS];
  /** 保存各视角在同一操作之后的状态。 */
  function saveState() {
    snapshots.push(views.map((playerId) => game.getState(playerId)));
  }

  game.start();
  saveState();
  for (const playerId of PLAYERS) {
    game.submitPass(playerId, game.getState(playerId).self.hand.slice(0, HEARTS_PASS_COUNT));
    saveState();
  }
  finishRound(game, saveState);
  game.startNextRound();
  saveState();
  game.submitPass(0, game.getState(0).self.hand.slice(0, HEARTS_PASS_COUNT));
  saveState();

  const dataset = JSON.parse(JSON.stringify(game.exportReplayDataset()));
  const replay = HeartsGame.createReplay(dataset);
  dataset.actions[0].deck.reverse();
  assert.throws(() => replay.registerOutput(new HeartsGameOutput(), 0));
  for (const expected of snapshots) {
    assert.equal(replay.advanceReplay(), true);
    assert.deepEqual(views.map((playerId) => ({
      ...replay.getState(playerId), isReplay: false, isReplayFinished: false,
    })), expected);
  }
  assert.equal(replay.advanceReplay(), false);
  assert.equal(replay.isReplayFinished, true);
  assert.deepEqual(replay.exportReplayDataset(), game.exportReplayDataset());
  assert.equal(replay.getState().phase, HeartsPhase.Passing);

  const invalid = game.exportReplayDataset();
  invalid.actions[0].deck[0] = invalid.actions[0].deck[1];
  const invalidReplay = HeartsGame.createReplay(invalid);
  assert.throws(() => invalidReplay.advanceReplay(), RangeError);
  assert.equal(invalidReplay.getState().phase, HeartsPhase.Ready);
});

test("机器人和手动决策接口可共用对局，取消绑定及过期决策保持状态一致", async () => {
  const game = new HeartsGame({ playerIds: PLAYERS, random: () => NO_SHUFFLE_SAMPLE });
  let resolvePlay;
  const bot = new HeartsGameBotContainer({
    choosePass: (state) => state.self.hand.slice(-HEARTS_PASS_COUNT),
    chooseCard: () => new Promise((resolve) => {
      resolvePlay = resolve;
    }),
  });
  const occupied = game.registerOutput(bot.output, 1);
  assert.throws(() => bot.registerToGame(game, 0));
  assert.equal(bot.isRegistered, false);
  occupied.cancel();
  const registration = bot.registerToGame(game, PLAYERS[0]);
  const human = new HeartsGameOutput();
  game.registerOutput(human, 1);
  game.start();
  assert.equal(await bot.takeTurn(), true);
  assert.equal(await bot.takeTurn(), false);
  human.submitPass(game.getState(1).self.hand.slice(-HEARTS_PASS_COUNT));
  for (const seat of [2, 3]) {
    game.submitPass(seat, game.getState(seat).self.hand.slice(-HEARTS_PASS_COUNT));
  }
  const botView = bot.getState();
  botView.self.hand.length = 0;
  botView.players[0].handSize = 0;
  assert.equal(bot.getState().self.hand.length, HEARTS_TRICKS_PER_ROUND);
  assert.equal(game.getState(0).players[0].handSize, HEARTS_TRICKS_PER_ROUND);
  const pending = bot.takeTurn();
  const card = bot.getState().self.legalCards[0];
  assert.equal(card, "clubs_2");
  resolvePlay(card);
  assert.equal(await pending, true);
  assert.equal(game.getState().currentTrick[0].cardId, card);
  while (game.getState().currentPlayerId !== PLAYERS[0]) {
    const { currentPlayerId } = game.getState();
    game.playCard(currentPlayerId, game.getState(currentPlayerId).self.legalCards[0]);
  }
  const stale = bot.takeTurn();
  const staleCard = bot.getState().self.legalCards[0];
  registration.cancel();
  assert.deepEqual([bot.isRegistered, bot.output.isRegistered], [false, false]);
  bot.registerToGame(game, 0);
  resolvePlay(staleCard);
  assert.equal(await stale, false);
  assert.equal(game.getState().currentPlayerId, PLAYERS[0]);
  bot.unregister();
  assert.throws(() => bot.getState());
});

test("红心大战示例机器人通过容器完成换牌和整轮出牌", async () => {
  const game = new HeartsGame({ playerIds: PLAYERS, scoreLimit: 1, random: () => NO_SHUFFLE_SAMPLE });
  const bots = new Map(PLAYERS.map((playerId) => {
    const bot = new HeartsGameBotContainer(new HeartsGameBotExample());
    bot.registerToGame(game, playerId);
    return [playerId, bot];
  }));
  game.start();
  for (const bot of bots.values()) {
    assert.equal(await bot.takeTurn(), true);
  }
  for (let index = 0; index < PLAYERS.length * HEARTS_TRICKS_PER_ROUND; index += 1) {
    const { currentPlayerId } = game.getState();
    assert.equal(await bots.get(currentPlayerId).takeTurn(), true);
  }
  const state = game.getState();
  assert.equal(state.phase, HeartsPhase.GameOver);
  assert.equal(state.completedTricks[0].plays[0].cardId, "clubs_2");
  assert.equal(state.completedTricks.length, HEARTS_TRICKS_PER_ROUND);
});

test("红心大战机器人仅在安全的末位跟牌时用大牌收墩", () => {
  const bot = new HeartsGameBotExample();

  /** 按真实跟牌规则给策略生成一手合法出牌。 */
  function choose(hand, tableCards) {
    const currentTrick = tableCards.map((cardId, index) => ({ cardId, playerId: PLAYERS[index] }));
    return bot.chooseCard({
      currentTrick,
      self: { hand, legalCards: getLegalCards(hand, currentTrick, false, true) },
    });
  }

  const hand = ["clubs_a", "clubs_4", "diamonds_2"];
  const safeTable = ["clubs_j", "clubs_10", "diamonds_k"];
  assert.equal(choose(hand, safeTable), "clubs_a");
  assert.equal(choose(["clubs_a", "clubs_4", "diamonds_3"], safeTable), "clubs_a");
  assert.equal(choose(["clubs_a", "clubs_4", "diamonds_4"], safeTable), "clubs_4");
  assert.equal(choose(hand, safeTable.slice(0, 2)), "clubs_4");
  assert.equal(choose(hand, ["clubs_8", "clubs_7", "diamonds_a"]), "clubs_4");
  assert.equal(choose(hand, ["clubs_j", "clubs_10", "hearts_9"]), "clubs_4");
  assert.equal(choose(hand, ["clubs_j", "clubs_10", "spades_q"]), "clubs_4");
  assert.equal(choose(["spades_q", "spades_3"], ["spades_j", "spades_8", "clubs_4"]), "spades_3");
});
