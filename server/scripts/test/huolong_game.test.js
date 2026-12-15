import assert from "node:assert/strict";
import test from "node:test";
import { PokerRank, PokerSuit } from "../../resources/scripts/common/games/poker/poker_cards.js";
import {
  createHuolongDeck, getHuolongCard, getHuolongPower, getHuolongSuit, HUOLONG_TRUMP_SUIT,
  HuolongGame, HuolongGameBotContainer, HuolongGameBotExample, HuolongGameInput, HuolongGameOutput,
  HuolongPhase, HuolongTrumpMode,
} from "../../resources/scripts/common/games/poker/huolong/index.js";
import {
  advanceHuolongLevel, getHuolongPlayConstraint, getHuolongUpgradeCount, requireHuolongPlay,
  resolveHuolongTrick, settleHuolongRound,
} from "../../resources/scripts/common/games/poker/huolong/huolong_rules.js";

const SEATS = ["south", "east", "north", "west"];
const FIRST_DECLARATION = [[0, "joker_red:1"], [4, "clubs_a:1"]];
const CARDS_PER_DECK = 54;

/** 在标准实体牌中固定指定牌位，其余依原顺序填充。 */
function arrangeDeck(deckCount, positions) {
  const original = createHuolongDeck(deckCount);
  const fixed = new Map(positions);
  assert.equal(fixed.size, positions.length);
  const reserved = new Set(fixed.values());
  assert.equal(reserved.size, fixed.size);
  assert.ok([...fixed].every(([index, id]) => index >= 0 && index < original.length && original.includes(id)));
  const remainder = original.filter((id) => !reserved.has(id));
  return original.map((_, index) => fixed.get(index) ?? remainder.shift());
}

/** 给实时洗牌提供能得到已知牌序的 Fisher–Yates 随机样本。 */
function createGame(decks, options = {}) {
  const deckCount = decks[0].length / CARDS_PER_DECK;
  const samples = [];
  for (const desired of decks) {
    const deck = createHuolongDeck(deckCount);
    for (let index = deck.length - 1; index > 0; index -= 1) {
      const target = deck.indexOf(desired[index]);
      assert.ok(target >= 0 && target <= index);
      samples.push((target + 0.5) / (index + 1));
      [deck[index], deck[target]] = [deck[target], deck[index]];
    }
  }
  let sampleIndex = 0;
  return new HuolongGame({ playerIds: SEATS, deckCount, random: () => samples[sampleIndex++], ...options });
}

/** 按当前摸牌顺序摸指定张数，不发起额外定主。 */
function drawCards(game, count = game.getState().drawRemaining) {
  for (let index = 0; index < count; index += 1) game.drawCard(game.getState().currentPlayerId);
}

/** 首家公开定主，推进到庄家扣底。 */
function startFirstRound(game) {
  game.start();
  drawCards(game, 1);
  game.declareTrump(0);
  drawCards(game);
  assert.equal(game.getState().phase, HuolongPhase.ReturningBottom);
}

/** 用引擎给出的合法约束逐张结束当前一局。 */
function playToSettlement(game) {
  let remaining = game.getState().players.reduce((total, player) => total + player.handSize, 0);
  while (game.getState().phase === HuolongPhase.Playing) {
    assert.ok(remaining-- > 0);
    const { currentPlayerId } = game.getState();
    const { hand, playConstraint } = game.getState(currentPlayerId).self;
    const card = (playConstraint.cardCount === null ? playConstraint.leadGroups[0][0] : playConstraint.matchingCardIds[0]) ?? hand[0];
    game.playCards(currentPlayerId, [card]);
  }
  return game.getState();
}

test("攉龙实体牌能区分各副，并按主点数、常主、花色和王排序", () => {
  for (const count of [2, 3, 4, 5]) {
    const deck = createHuolongDeck(count);
    assert.equal(new Set(deck).size, CARDS_PER_DECK * count);
    assert.equal(getHuolongCard(`clubs_k:${count}`).imageFile, "clubs_k.png");
  }
  assert.throws(() => createHuolongDeck(1), RangeError);
  assert.throws(() => new HuolongGame({ deckCount: 6 }), RangeError);
  const trump = { suit: PokerSuit.Spades, rank: PokerRank.Jack, constantTrumpTwo: true };
  const ordered = ["hearts_a:1", "spades_a:1", "hearts_2:1", "spades_2:1",
    "hearts_j:1", "spades_j:1", "joker_black:1", "joker_red:1"];
  for (let index = 1; index < ordered.length; index += 1) {
    assert.ok(getHuolongPower(ordered[index], trump) > getHuolongPower(ordered[index - 1], trump));
  }
  assert.equal(getHuolongPower("diamonds_j:2", trump), getHuolongPower("hearts_j:1", trump));
  assert.equal(getHuolongSuit("diamonds_j:2", trump), HUOLONG_TRUMP_SUIT);
  assert.equal(getHuolongSuit("diamonds_2:1", { ...trump, constantTrumpTwo: false }), PokerSuit.Diamonds);
});

test("攉龙默认启用常主 2，显式禁用和旧回放的关规则照常生效", () => {
  assert.equal(new HuolongGame().getState().rules.constantTrumpTwo, true);
  const game = new HuolongGame({ constantTrumpTwo: false });
  const replay = HuolongGame.createReplay(JSON.parse(JSON.stringify(game.exportReplayDataset())));
  assert.equal(replay.getState().rules.constantTrumpTwo, false);
});

test("无人定主时重发，后来亮出更多大王可覆盖，翻到王时继续等本座位", () => {
  const deck = arrangeDeck(3, [
    ...FIRST_DECLARATION, [1, "joker_red:2"], [5, "joker_red:3"],
    [9, "joker_black:1"], [13, "diamonds_k:1"],
  ]);
  const game = createGame([deck, deck]);
  game.start();
  drawCards(game);
  assert.equal(game.getState().phase, HuolongPhase.Redeal);
  assert.deepEqual(game.getState().dealtBottomCards, []);
  game.redeal();
  const input = new HuolongGameInput();
  const output = new HuolongGameOutput();
  const registration = game.registerInput(input, SEATS[0]);
  game.registerOutput(output, SEATS[0]);
  assert.throws(() => output.declareTrump());
  output.drawCard();
  assert.deepEqual(input.getState().self.hand, ["joker_red:1"]);
  assert.equal(game.getState().self, null);
  output.declareTrump();
  drawCards(game, 5);
  assert.equal(game.getState().trumpSuit, PokerSuit.Clubs);
  game.declareTrump(1);
  drawCards(game, 4);
  assert.equal(game.getState().pendingDeclaration.jokerCount, 2);
  assert.equal(game.getState().trumpSuit, PokerSuit.Clubs);
  drawCards(game, 4);
  assert.equal(game.getState().trumpSuit, PokerSuit.Diamonds);
  assert.equal(game.getState().declaration.cardId, "diamonds_k:1");
  drawCards(game);
  const state = game.getState();
  assert.equal(state.roundNumber, 1);
  assert.equal(state.dealNumber, 2);
  assert.equal(state.dealerId, SEATS[1]);
  assert.equal(state.trumpRank, PokerRank.Three);
  assert.deepEqual(state.dealtBottomCards, deck.slice(-6));
  assert.deepEqual(state.players.map(({ handSize }) => handSize), [39, 45, 39, 39]);
  registration.cancel();
  assert.throws(() => input.getState());
});

test("栽王按座位换回庄家原牌，同点副牌可以选择，扣底和手牌数守恒", () => {
  const bottom = ["diamonds_4:1", "hearts_4:1", "spades_5:1", "spades_k:1"];
  const deck = arrangeDeck(2, [
    ...FIRST_DECLARATION, [1, "joker_red:2"], [2, "joker_black:2"], [8, "joker_black:1"],
    ...bottom.map((id, index) => [12 + index * 4, id]),
  ]);
  const game = createGame([deck]);
  startFirstRound(game);
  assert.throws(() => game.returnBottomCards(0, ["joker_black:1", ...bottom.slice(1)]), RangeError);
  game.returnBottomCards(0, bottom);
  assert.deepEqual(game.getState().bottomCards, []);
  assert.deepEqual(game.getState(0).self.bottomCards, bottom);
  const beforeCheck = game.getState(1);
  assert.equal(beforeCheck.self.initialTrumpCount, null);
  assert.equal(game.canPlantJokers(2, ["joker_black:2"]), false);
  assert.equal(game.canPlantJokers(1, ["joker_red:2"]), true);
  assert.equal(game.canPlantJokers(1, ["hearts_4:1"]), false);
  assert.deepEqual(game.getState(1), beforeCheck);
  assert.throws(() => game.plantJokers(2, ["joker_black:2"]));
  game.plantJokers(1, ["joker_red:2"]);
  assert.equal(game.getState().phase, HuolongPhase.TakingBottom);
  assert.deepEqual(game.getState().bottomCards, bottom);
  assert.deepEqual(game.getState().pendingJokers, ["joker_red:2"]);
  assert.equal(game.getState(2).self.bottomExchange, null);
  const exchange = game.getState(1).self.bottomExchange;
  assert.equal(exchange.choiceCount, 1);
  assert.deepEqual(new Set(exchange.choices), new Set(bottom.slice(0, 2)));
  assert.throws(() => game.takeBottomCards(1, ["spades_5:1"]), RangeError);
  game.takeBottomCards(1, ["hearts_4:1"]);
  assert.ok(game.getState(1).self.hand.includes("hearts_4:1"));
  assert.equal(game.canPlantJokers(2, ["joker_black:2"]), true);
  game.plantJokers(2, ["joker_black:2"]);
  game.plantJokers(3, []);
  const state = game.getState(0);
  assert.equal(state.phase, HuolongPhase.Playing);
  assert.equal(state.currentPlayerId, SEATS[0]);
  assert.deepEqual(state.bottomCards, [...bottom.slice(2), "joker_red:2", "joker_black:2"]);
  assert.equal(getHuolongUpgradeCount(state.bottomCards), 5);
  assert.ok(state.players.every(({ handSize }) => handSize === 26));
  const actual = SEATS.flatMap((playerId) => game.getState(playerId).self.hand).concat(state.bottomCards);
  assert.deepEqual(new Set(actual), new Set(deck));
  const initial = SEATS.map((id) => game.getState(id).self.trumpCount);
  assert.deepEqual(SEATS.map((id) => game.getState(id).self.initialTrumpCount), initial);
  game.playCards(0, ["joker_red:1"]);
  assert.equal(game.getState(0).self.trumpCount, initial[0] - 1);
  assert.equal(game.getState(0).self.initialTrumpCount, initial[0]);
  const replay = HuolongGame.createReplay(game.exportReplayDataset());
  while (replay.advanceReplay()) {}
  assert.equal(replay.getState(0).self.initialTrumpCount, initial[0]);
});

test("攉龙跟牌用有效花色，混牌无法取胜，杀牌能赢且同牌先出者优先", () => {
  const trump = { suit: PokerSuit.Spades, rank: PokerRank.Three, constantTrumpTwo: true };
  const lead = ["clubs_6:1", "clubs_6:2"];
  const first = [{ playerId: SEATS[0], cardIds: lead }];
  const hand = ["clubs_5:1", "clubs_3:1", "spades_k:1"];
  assert.throws(() => requireHuolongPlay(hand, ["clubs_3:1", "spades_k:1"], first, trump), RangeError);
  assert.doesNotThrow(() => requireHuolongPlay(hand, ["clubs_3:1", "clubs_5:1"], first, trump));
  assert.throws(() => requireHuolongPlay(hand, ["clubs_5:1", "clubs_3:1"], [], trump), RangeError);
  assert.throws(() => requireHuolongPlay(lead, ["clubs_6:1", "clubs_6:1"], [], trump), RangeError);
  const plays = [
    ...first,
    { playerId: SEATS[1], cardIds: ["clubs_5:1", "clubs_a:1"] },
    { playerId: SEATS[2], cardIds: ["spades_2:1", "spades_2:2"] },
    { playerId: SEATS[3], cardIds: ["hearts_3:1", "hearts_3:2"] },
  ];
  const trick = resolveHuolongTrick(plays, trump);
  assert.equal(trick.winnerId, SEATS[3]);
  assert.equal(trick.points, 5);
  assert.equal(resolveHuolongTrick(plays.slice(0, 2), trump).winnerId, SEATS[0]);
  const tied = resolveHuolongTrick([
    { playerId: SEATS[0], cardIds: ["clubs_6:1"] },
    { playerId: SEATS[1], cardIds: ["clubs_6:2"] },
    { playerId: SEATS[2], cardIds: ["hearts_a:1"] },
    { playerId: SEATS[3], cardIds: ["diamonds_k:1"] },
  ], trump);
  assert.equal(tied.winnerId, SEATS[0]);
  assert.equal(tied.points, 10);
});

test("胜负含底牌分，升级须抠底，连升停在关键等级，闲家可使庄家降级", () => {
  assert.equal(advanceHuolongLevel(PokerRank.Nine, 5, true), PokerRank.Jack);
  assert.equal(advanceHuolongLevel(PokerRank.Jack, 5, true), PokerRank.Ace);
  assert.equal(advanceHuolongLevel(PokerRank.Jack, 3, false), PokerRank.Jack);
  assert.equal(advanceHuolongLevel(PokerRank.Ace, 1, true), PokerRank.Two);
  const setup = {
    levels: [PokerRank.Jack, PokerRank.Ace], teamScores: [120, 80], dealerTeamIndex: 0, collectorTeamIndex: 1,
    targetScore: 80, trumpRank: PokerRank.Jack, winningCardId: "spades_j:1",
    bottom: ["joker_red:1", "joker_black:1"], allowDowngrade: true,
  };
  const downgrade = settleHuolongRound(setup);
  assert.equal(downgrade.winningTeamIndex, 1);
  assert.deepEqual(downgrade.levelsAfter, [PokerRank.Three, PokerRank.Ace]);
  assert.ok(downgrade.downgraded);
  const fromAce = settleHuolongRound({
    ...setup, levels: [PokerRank.Ace, PokerRank.Three], trumpRank: PokerRank.Ace, winningCardId: "spades_a:1",
  });
  assert.deepEqual(fromAce.levelsAfter, [PokerRank.Jack, PokerRank.Eight]);
  assert.deepEqual(settleHuolongRound({ ...setup, allowDowngrade: false }).levelsAfter, setup.levels);
  assert.deepEqual(settleHuolongRound({ ...setup, winningCardId: "joker_red:2" }).levelsAfter, setup.levels);
  assert.deepEqual(settleHuolongRound({ ...setup, collectorTeamIndex: 0 }).levelsAfter, setup.levels);
  const dealer = settleHuolongRound({ ...setup, teamScores: [121, 79], collectorTeamIndex: 0 });
  assert.equal(dealer.winningTeamIndex, 0);
  assert.equal(dealer.levelsAfter[0], PokerRank.Ace);
});

test("死主保留花色、胜方轮庄，整局积分守恒且 JSON 回放逐操作一致", () => {
  const deck = arrangeDeck(2, FIRST_DECLARATION);
  const game = createGame([deck, deck], { constantTrumpTwo: true, allowJokerPlanting: false });
  startFirstRound(game);
  const original = game.getState(0);
  const bottom = original.self.hand.filter((id) => getHuolongCard(id).suit !== null).slice(0, original.bottomSize);
  assert.throws(() => game.returnBottomCards(0, ["joker_red:1", ...bottom.slice(1)]));
  game.returnBottomCards(0, bottom);
  const result = playToSettlement(game);
  assert.equal(result.phase, HuolongPhase.RoundEnded);
  assert.equal(result.players.reduce((total, player) => total + player.score, 0), 200);
  assert.equal(result.completedTricks.length, 26);
  assert.deepEqual(result.bottomCards, []);
  assert.deepEqual(game.getState(result.lastRound.bottomCollectorId).self.bottomCards, bottom);
  const winner = result.lastRound.winningTeamIndex;
  assert.equal(result.lastRound.nextDealerId, winner === 0 ? SEATS[2] : SEATS[1]);
  game.startNextRound();
  assert.equal(game.getState().trumpSuit, PokerSuit.Clubs);
  assert.equal(game.getState().dealerId, result.lastRound.nextDealerId);
  assert.equal(game.getState().currentPlayerId, result.lastRound.nextDealerId);
  drawCards(game, 5);
  assert.ok(game.getState().players.every(({ playerId }) => !game.getState(playerId).self.canDeclareTrump));
  drawCards(game);
  const state = game.getState(2);
  const replay = HuolongGame.createReplay(JSON.parse(JSON.stringify(game.exportReplayDataset())));
  assert.throws(() => replay.drawCard(0));
  while (replay.advanceReplay()) {}
  assert.deepEqual({ ...replay.getState(2), isReplay: false, isReplayFinished: false }, state);
  assert.deepEqual(replay.exportReplayDataset(), game.exportReplayDataset());
});

test("活主后续局可以重新定色，庄家仍由上一局结算决定", () => {
  const game = createGame([
    arrangeDeck(2, FIRST_DECLARATION),
    arrangeDeck(2, [[0, "joker_red:1"], [4, "hearts_a:1"]]),
  ], { trumpMode: HuolongTrumpMode.Changeable, allowJokerPlanting: false });
  startFirstRound(game);
  const bottom = game.getState(0).self.hand.filter((id) => getHuolongCard(id).suit !== null).slice(0, 4);
  game.returnBottomCards(0, bottom);
  const settled = playToSettlement(game);
  const dealer = settled.lastRound.nextDealerId;
  game.startNextRound();
  assert.equal(game.getState().trumpSuit, null);
  assert.equal(game.getState().currentPlayerId, dealer);
  drawCards(game, 1);
  game.declareTrump(dealer);
  drawCards(game);
  assert.equal(game.getState().trumpSuit, PokerSuit.Hearts);
  assert.equal(game.getState().dealerId, dealer);
  assert.equal(game.getState().roundNumber, 2);
});

test("攉龙机器人可以跨座位定主，异步期间有其他操作则放弃旧决策", async () => {
  const game = createGame([arrangeDeck(2, FIRST_DECLARATION)]);
  let decide;
  class DelayedBot extends HuolongGameBotExample {
    /** 控制定主决定送达的时间。 */
    chooseDeclaration() {
      return new Promise((resolve) => { decide = resolve; });
    }
  }
  const bot = new HuolongGameBotContainer(new DelayedBot());
  bot.registerToGame(game, SEATS[0]);
  game.start();
  assert.equal(await bot.takeTurn(), true);
  assert.equal(game.getState().currentPlayerId, SEATS[1]);
  const stale = bot.takeTurn();
  game.drawCard(SEATS[1]);
  decide(true);
  assert.equal(await stale, false);
  assert.equal(game.getState().pendingDeclaration, null);

  const fresh = bot.takeTurn();
  decide(true);
  assert.equal(await fresh, true);
  assert.equal(game.getState().pendingDeclaration.playerId, SEATS[0]);
  assert.equal(game.getState().currentPlayerId, SEATS[2]);
  bot.unregister();
  assert.equal(bot.output.isRegistered, false);
  assert.equal(bot.isRegistered, false);
});

/** 用指定的手牌和首引快速构造真实规则下的座位选牌约束。 */
function makeBotView(hand, currentTrick = [], seat = 0, constantTrumpTwo = false) {
  const game = new HuolongGame({ playerIds: SEATS, deckCount: 2, constantTrumpTwo });
  const state = game.getState(seat);
  const trump = { suit: PokerSuit.Spades, rank: PokerRank.Three, constantTrumpTwo };
  return {
    ...state, phase: HuolongPhase.Playing, currentTrick, currentPlayerId: SEATS[seat], dealerId: SEATS[0],
    trumpSuit: trump.suit, trumpRank: trump.rank,
    self: {
      ...state.self, hand, trumpCount: hand.filter((cardId) => getHuolongSuit(cardId, trump) === HUOLONG_TRUMP_SUIT).length,
      playConstraint: getHuolongPlayConstraint(hand, currentTrick, trump),
    },
  };
}

test("攉龙机器人在队友稳收时垫分，对手仍可能压过队友时先保存分牌", () => {
  const bot = new HuolongGameBotExample();
  const trick = [
    { playerId: SEATS[0], cardIds: ["hearts_6:1"] },
    { playerId: SEATS[1], cardIds: ["hearts_a:1"] },
    { playerId: SEATS[2], cardIds: ["hearts_9:1"] },
  ];
  const hand = ["hearts_5:1", "hearts_4:1", "joker_red:1"];
  assert.deepEqual(bot.choosePlay(makeBotView(hand, trick, 3)), ["hearts_5:1"]);
  const unsafe = [
    { playerId: SEATS[0], cardIds: ["hearts_q:1"] },
    { playerId: SEATS[1], cardIds: ["hearts_6:1"] },
  ];
  assert.deepEqual(bot.choosePlay(makeBotView(hand, unsafe, 2)), ["hearts_4:1"]);
  const safeTrump = [
    { playerId: SEATS[0], cardIds: ["joker_red:1"] },
    { playerId: SEATS[1], cardIds: ["spades_4:1"] },
  ];
  assert.deepEqual(bot.choosePlay(makeBotView(["spades_k:1", "spades_7:1", "clubs_8:1"], safeTrump, 2)), ["spades_k:1"]);
});

test("攉龙机器人前期会给队友的副牌 A 垫分，已知对手缺门时先保留分牌", () => {
  const bot = new HuolongGameBotExample();
  const trick = [
    { playerId: SEATS[0], cardIds: ["hearts_a:1"] },
    { playerId: SEATS[1], cardIds: ["hearts_6:1"] },
  ];
  const state = makeBotView(["hearts_k:1", "hearts_5:1", "hearts_4:1"], trick, 2, true);
  assert.deepEqual(bot.choosePlay(state), ["hearts_k:1"]);

  state.completedTricks = [{
    plays: [
      { playerId: SEATS[0], cardIds: ["hearts_8:1"] },
      { playerId: SEATS[1], cardIds: ["hearts_9:1"] },
      { playerId: SEATS[2], cardIds: ["hearts_10:1"] },
      { playerId: SEATS[3], cardIds: ["clubs_4:1"] },
    ],
    winnerId: SEATS[2],
    points: 10,
  }];
  assert.deepEqual(bot.choosePlay(state), ["hearts_4:1"]);
});

test("攉龙机器人在副牌花色所剩不多时提防杀牌", () => {
  const bot = new HuolongGameBotExample();
  const trick = [
    { playerId: SEATS[0], cardIds: ["hearts_a:1"] },
    { playerId: SEATS[1], cardIds: ["hearts_6:1"] },
  ];
  const state = makeBotView(["hearts_k:1", "hearts_5:1", "hearts_4:1"], trick, 2, true);
  state.completedTricks = [
    {
      plays: [
        { playerId: SEATS[0], cardIds: ["hearts_7:1"] },
        { playerId: SEATS[1], cardIds: ["hearts_8:1"] },
        { playerId: SEATS[2], cardIds: ["hearts_9:1"] },
        { playerId: SEATS[3], cardIds: ["hearts_10:1"] },
      ],
      winnerId: SEATS[3],
      points: 10,
    },
    {
      plays: [
        { playerId: SEATS[3], cardIds: ["hearts_j:1"] },
        { playerId: SEATS[0], cardIds: ["hearts_q:1"] },
        { playerId: SEATS[1], cardIds: ["hearts_7:2"] },
        { playerId: SEATS[2], cardIds: ["hearts_8:2"] },
      ],
      winnerId: SEATS[0],
      points: 0,
    },
  ];
  assert.deepEqual(bot.choosePlay(state), ["hearts_4:1"]);
});

test("攉龙机器人主牌比当前均值多至少四张时才按优势主动调主", () => {
  const bot = new HuolongGameBotExample();
  const trumps = [
    "spades_2:1", "spades_4:1", "spades_5:1", "spades_6:1", "spades_7:1",
    "spades_8:1", "spades_9:1", "spades_10:1", "spades_j:1", "spades_q:1",
    "spades_k:1", "joker_red:1", "spades_a:1", "clubs_3:1", "diamonds_3:1", "hearts_3:1",
  ];
  const side = "hearts_a:1";
  // 两副牌且关闭常主 2 时，开局每家平均九张主牌。
  assert.deepEqual(bot.choosePlay(makeBotView([...trumps.slice(0, 12), side])), [side]);
  assert.deepEqual(bot.choosePlay(makeBotView([...trumps.slice(0, 13), side])), ["spades_2:1"]);
  assert.deepEqual(bot.choosePlay(makeBotView([...trumps.slice(0, 14), side])), ["spades_2:1"]);
  assert.deepEqual(bot.choosePlay(makeBotView([...trumps.slice(0, 15), side])), ["joker_red:1"]);
  assert.deepEqual(bot.choosePlay(makeBotView([...trumps, side])), ["joker_red:1"]);
  assert.deepEqual(bot.choosePlay(makeBotView([...trumps.slice(0, 13), side], [], 0, true)), [side]);
});

test("攉龙机器人没有高把握副牌时，在剩余均值减一的门槛上首引最小非分单主", () => {
  const bot = new HuolongGameBotExample();
  const trumps = [
    "spades_5:1", "spades_6:1", "spades_8:1", "spades_10:1",
    "spades_q:1", "clubs_3:1", "joker_black:1", "joker_red:1",
  ];
  const side = "hearts_4:1";
  const nearAverage = makeBotView([...trumps, side]);
  const belowAverage = makeBotView([...trumps.slice(0, 7), side]);
  assert.deepEqual(bot.choosePlay(nearAverage), ["spades_6:1"]);
  assert.deepEqual(bot.choosePlay(belowAverage), [side]);

  // 公开出过四张主，剩余均值从九降到八。
  const trump = { suit: PokerSuit.Spades, rank: PokerRank.Three, constantTrumpTwo: false };
  const highSide = makeBotView([...trumps, "hearts_a:1"]);
  assert.deepEqual(bot.choosePlay(highSide), ["hearts_a:1"]);
  highSide.completedTricks = [resolveHuolongTrick(
    ["hearts_7:1", "diamonds_4:1", "hearts_8:1", "hearts_9:1"].map((id, seat) => ({
      playerId: SEATS[seat], cardIds: [id],
    })), trump,
  )];
  assert.deepEqual(bot.choosePlay(highSide), ["spades_6:1"]);

  belowAverage.completedTricks = [resolveHuolongTrick(
    ["spades_4:1", "spades_4:2", "spades_7:1", "spades_7:2"].map((id, seat) => ({
      playerId: SEATS[seat], cardIds: [id],
    })), trump,
  )];
  assert.deepEqual(bot.choosePlay(belowAverage), ["spades_6:1"]);

  const pointTrumps = ["spades_5:1", "spades_5:2", "spades_10:1", "spades_10:2", "spades_k:1", "spades_k:2"];
  const noFreeTrump = makeBotView([...pointTrumps, side]);
  noFreeTrump.completedTricks = belowAverage.completedTricks;
  noFreeTrump.self.bottomCards = ["spades_j:1", "spades_j:2", "spades_9:1", "spades_9:2"];
  assert.deepEqual(bot.choosePlay(noFreeTrump), [side]);
});

test("攉龙机器人无主牌优势时保留副牌首引，拦分也不会改出主牌", () => {
  const bot = new HuolongGameBotExample();
  const fewTrumps = ["joker_red:1", "spades_4:1", "hearts_4:1"];
  assert.deepEqual(bot.choosePlay(makeBotView(fewTrumps)), ["hearts_4:1"]);

  const lowTrumps = [
    "spades_2:1", "spades_2:2", "spades_4:1", "spades_4:2", "spades_5:1",
    "spades_5:2", "spades_6:1", "spades_6:2", "spades_7:1", "spades_7:2",
  ];
  assert.deepEqual(bot.choosePlay(makeBotView([...lowTrumps, "hearts_a:1", "hearts_k:1", "hearts_k:2"])), ["hearts_k:1", "hearts_k:2"]);
  assert.deepEqual(bot.choosePlay(makeBotView(["spades_5:1", "spades_4:1"])), ["spades_4:1"]);
});

test("攉龙机器人只响应队友最近连续三墩领主的信号", () => {
  const bot = new HuolongGameBotExample();
  const trump = { suit: PokerSuit.Spades, rank: PokerRank.Three, constantTrumpTwo: false };
  /** 按座位和首引顺序生成一墩公开记录。 */
  const makeTrick = (cards, leadSeat = 0) => resolveHuolongTrick(SEATS.map((_, offset) => {
    const seat = (leadSeat + offset) % SEATS.length;
    return { playerId: SEATS[seat], cardIds: [cards[seat]] };
  }), trump);
  const first = ["clubs_3:1", "spades_2:2", "spades_2:1", "diamonds_4:1"];
  const second = makeTrick(["spades_7:2", "spades_5:2", "spades_4:2", "diamonds_6:1"]);
  const third = makeTrick(["spades_8:2", "spades_6:1", "spades_q:2", "hearts_7:1"]);
  const sidePair = ["hearts_k:1", "hearts_k:2"];
  const hand = ["spades_5:1", "spades_6:2", "spades_k:1", "hearts_a:1", ...sidePair];
  const state = makeBotView(hand, [], 2);

  state.completedTricks = [makeTrick(first, 1), second, third];
  assert.deepEqual(bot.choosePlay(state), sidePair);
  state.completedTricks = [makeTrick(first), second, third];
  assert.deepEqual(bot.choosePlay(state), ["spades_k:1"]);

  const withPair = makeBotView([...hand, "spades_k:2"], [], 2);
  withPair.completedTricks = state.completedTricks.slice();
  assert.deepEqual(bot.choosePlay(withPair), ["spades_k:1", "spades_k:2"]);

  const continued = makeTrick(["spades_9:2", "spades_8:1", "spades_j:1", "hearts_4:1"], 2);
  state.completedTricks.push(continued);
  assert.deepEqual(bot.choosePlay(state), sidePair);

  const noTrumps = makeBotView(["hearts_a:1", ...sidePair], [], 2);
  noTrumps.completedTricks = state.completedTricks.slice(0, 3);
  assert.deepEqual(bot.choosePlay(noTrumps), sidePair);

  state.completedTricks.push(makeTrick(["hearts_2:1", "hearts_5:1", "hearts_q:1", "hearts_7:2"], 2));
  assert.deepEqual(bot.choosePlay(state), sidePair);
});

test("攉龙机器人用最小的合法主牌杀有分的墩，花色不足时照样跟完", () => {
  const bot = new HuolongGameBotExample();
  const trick = [
    { playerId: SEATS[0], cardIds: ["hearts_10:1"] },
    { playerId: SEATS[1], cardIds: ["hearts_6:1"] },
    { playerId: SEATS[2], cardIds: ["hearts_k:1"] },
  ];
  const hand = ["spades_4:1", "spades_q:1", "joker_red:1", "clubs_8:1"];
  assert.deepEqual(bot.choosePlay(makeBotView(hand, trick, 3)), ["spades_4:1"]);
  const pairTrick = [{ playerId: SEATS[0], cardIds: ["hearts_10:1", "hearts_10:2"] }];
  const shortHand = ["hearts_8:1", "spades_4:1", "spades_4:2", "clubs_8:1"];
  assert.deepEqual(bot.choosePlay(makeBotView(shortHand, pairTrick, 1)), ["hearts_8:1", "clubs_8:1"]);
});

test("攉龙机器人为调主会杀无分墩，分线难追时优先保存大主", () => {
  const bot = new HuolongGameBotExample();
  const trick = [
    { playerId: SEATS[0], cardIds: ["hearts_7:1"] },
    { playerId: SEATS[1], cardIds: ["hearts_8:1"] },
    { playerId: SEATS[2], cardIds: ["hearts_9:1"] },
  ];
  const shortHand = ["spades_4:1", "joker_red:1", "clubs_4:1"];
  assert.deepEqual(bot.choosePlay(makeBotView(shortHand, trick, 3)), ["clubs_4:1"]);
  const lostTrumpAdvantage = makeBotView(shortHand, trick, 3);
  const trump = { suit: PokerSuit.Spades, rank: PokerRank.Three, constantTrumpTwo: false };
  lostTrumpAdvantage.completedTricks = [
    ["spades_2:1", "spades_4:2", "spades_5:1", "spades_j:1"],
    ["spades_2:2", "spades_6:1", "spades_7:1", "spades_q:1"],
    ["spades_a:1", "spades_9:1", "spades_10:1", "spades_k:1"],
  ].map((cards) => resolveHuolongTrick(
    [3, 0, 1, 2].map((seat) => ({ playerId: SEATS[seat], cardIds: [cards[seat]] })), trump,
  ));
  assert.deepEqual(bot.choosePlay(lostTrumpAdvantage), ["clubs_4:1"]);
  const manyTrumps = [
    ...shortHand, "spades_6:1", "spades_7:1", "spades_8:1", "spades_9:1",
    "spades_10:1", "spades_j:1", "spades_q:1", "spades_k:1",
  ];
  assert.deepEqual(bot.choosePlay(makeBotView(manyTrumps, trick, 3)), ["spades_4:1"]);

  const scoring = [{ playerId: SEATS[0], cardIds: ["hearts_10:1"] }, ...trick.slice(1)];
  const losing = makeBotView(manyTrumps, scoring, 3);
  losing.teams[0].score = 110;
  assert.deepEqual(bot.choosePlay(losing), ["clubs_4:1"]);
  const losingLead = makeBotView(manyTrumps, [], 3);
  losingLead.teams[0].score = 110;
  assert.deepEqual(bot.choosePlay(losingLead), ["spades_4:1"]);

  const winningOpportunity = makeBotView(["joker_red:1", "clubs_4:1"], [
    { playerId: SEATS[0], cardIds: ["hearts_5:1"] }, ...trick.slice(1),
  ], 3);
  winningOpportunity.teams[0].score = 120;
  winningOpportunity.teams[1].score = 75;
  assert.deepEqual(bot.choosePlay(winningOpportunity), ["joker_red:1"]);
});

test("队友暂时领先但可能被反超时，攉龙机器人会用能稳收的大主杀有分墩", () => {
  const bot = new HuolongGameBotExample();
  const lead = { playerId: SEATS[0], cardIds: ["hearts_q:1"] };
  const makeView = (id) => {
    const state = makeBotView(["joker_red:1", "clubs_4:1"], [lead, { playerId: SEATS[1], cardIds: [id] }], 2);
    state.self.bottomCards = ["hearts_k:1", "hearts_k:2", "clubs_7:1", "diamonds_9:1"];
    return state;
  };
  assert.deepEqual(bot.choosePlay(makeView("hearts_6:1")), ["clubs_4:1"]);
  assert.deepEqual(bot.choosePlay(makeView("hearts_5:1")), ["joker_red:1"]);
});

test("攉龙机器人主牌偏少时用大主拦截对手的第三次领主", () => {
  const bot = new HuolongGameBotExample();
  const state = makeBotView(["spades_8:2", "joker_black:1", "clubs_4:1"], [
    { playerId: SEATS[0], cardIds: ["spades_6:2"] },
    { playerId: SEATS[1], cardIds: ["spades_4:2"] },
    { playerId: SEATS[2], cardIds: ["spades_2:1"] },
  ], 3);
  const trump = { suit: PokerSuit.Spades, rank: PokerRank.Three, constantTrumpTwo: false };
  const priorTricks = [
    ["spades_j:1", "spades_4:1", "spades_5:1", "spades_6:1"],
    ["spades_q:1", "spades_7:1", "spades_8:1", "spades_9:1"],
  ].map((cards) => resolveHuolongTrick(cards.map((id, seat) => ({ playerId: SEATS[seat], cardIds: [id] })), trump));
  state.completedTricks = priorTricks.slice(1);
  assert.deepEqual(bot.choosePlay(state), ["spades_8:2"]);
  state.completedTricks = priorTricks;
  assert.deepEqual(bot.choosePlay(state), ["joker_black:1"]);
});

test("攉龙机器人在非末位用同点或更高的主牌和副牌挡住下家分牌", () => {
  const bot = new HuolongGameBotExample();
  for (const suit of ["hearts", "spades"]) {
    const trick = [
      { playerId: SEATS[0], cardIds: [`${suit}_7:1`] },
      { playerId: SEATS[1], cardIds: [`${suit}_9:1`] },
    ];
    const hand = [`${suit}_4:1`, `${suit}_q:1`, `${suit}_k:1`, `${suit}_a:1`];
    assert.deepEqual(bot.choosePlay(makeBotView(hand, trick, 2)), [`${suit}_k:1`]);
  }
  const pairTrick = [
    { playerId: SEATS[0], cardIds: ["hearts_7:1", "hearts_7:2"] },
    { playerId: SEATS[1], cardIds: ["hearts_9:1", "hearts_9:2"] },
  ];
  const pairHand = ["hearts_k:1", "hearts_j:1", "hearts_j:2", "hearts_4:1", "hearts_4:2"];
  assert.deepEqual(bot.choosePlay(makeBotView(pairHand, pairTrick, 2)), ["hearts_j:1", "hearts_j:2"]);
  const leadHand = ["hearts_q:1", "hearts_q:2", "hearts_a:1"];
  assert.deepEqual(bot.choosePlay(makeBotView(leadHand)), ["hearts_a:1"]);
});

test("攉龙机器人扣短门小散牌、保留牌组，交换优先补成对子", () => {
  const bot = new HuolongGameBotExample();
  const state = makeBotView([
    "hearts_2:1", "clubs_4:1", "clubs_4:2", "clubs_a:1", "clubs_k:1", "clubs_7:1", "spades_a:1", "joker_red:1",
  ]);
  assert.deepEqual(bot.chooseBottom({ ...state, bottomSize: 2 }), ["hearts_2:1", "clubs_7:1"]);
  state.self.bottomExchange = { required: [], choices: ["clubs_2:1", "hearts_2:2"], choiceCount: 1 };
  assert.deepEqual(bot.chooseExchange(state), ["hearts_2:2"]);
  assert.deepEqual(bot.chooseJokers(state), []);
});

test("攉龙机器人有多余主牌且公开底符合条件时才添栽小王", () => {
  const bot = new HuolongGameBotExample();
  const state = makeBotView([
    "joker_red:1", "joker_black:1", "spades_2:1", "spades_4:1", "spades_5:1", "spades_6:1", "spades_7:1",
    "spades_8:1", "spades_9:1", "spades_10:1", "spades_j:1", "spades_q:1",
  ], [], 2);
  assert.deepEqual(bot.chooseJokers(state), []);
  state.bottomVisible = true;
  state.self.bottomCards = ["joker_red:2", "hearts_4:1", "diamonds_5:1", "hearts_k:1"];
  assert.deepEqual(bot.chooseJokers(state), ["joker_black:1"]);
  state.self.bottomCards = ["joker_red:2", "hearts_10:1", "diamonds_5:1", "hearts_k:1"];
  assert.deepEqual(bot.chooseJokers(state), []);
});

test("四个攉龙机器人通过容器完成整场比赛，积分和终局可回放", async () => {
  let seed = 42;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const game = new HuolongGame({ playerIds: SEATS, deckCount: 3, random, trumpMode: HuolongTrumpMode.Changeable });
  const bots = SEATS.map((id) => {
    const bot = new HuolongGameBotContainer(new HuolongGameBotExample());
    bot.registerToGame(game, id);
    return bot;
  });
  game.start();
  let state = game.getState();
  while (state.phase !== HuolongPhase.GameOver) {
    assert.ok(state.actionCount < 30000, "机器人未能在动作上限内完成比赛");
    if (state.phase === HuolongPhase.Redeal) {
      game.redeal();
    } else if (state.phase === HuolongPhase.RoundEnded) {
      assert.equal(state.teams.reduce((sum, { score }) => sum + score, 0), 300);
      game.startNextRound();
    } else {
      const candidates = state.phase === HuolongPhase.Drawing ? bots : [bots[SEATS.indexOf(state.currentPlayerId)]];
      let acted = false;
      for (const bot of candidates) {
        if (await bot.takeTurn()) {
          acted = true;
          break;
        }
      }
      assert.ok(acted, "当前阶段需要机器人成功完成一步");
    }
    state = game.getState();
  }
  assert.equal(state.teams[state.winningTeamIndex].level, PokerRank.Two);
  assert.equal(state.teams.reduce((sum, { score }) => sum + score, 0), 300);
  const replay = HuolongGame.createReplay(JSON.parse(JSON.stringify(game.exportReplayDataset())));
  while (replay.advanceReplay()) {}
  assert.deepEqual({ ...replay.getState(), isReplay: false, isReplayFinished: false }, state);
});
