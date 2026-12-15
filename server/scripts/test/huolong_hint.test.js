import assert from "node:assert/strict";
import test from "node:test";
import { PokerRank } from "../../resources/scripts/common/games/poker/poker_cards.js";
import { getHuolongPlayConstraint, requireHuolongPlay, resolveHuolongTrick } from "../../resources/scripts/common/games/poker/huolong/huolong_rules.js";
import { hintHuolongPlay } from "../../resources/scripts/browser/games/poker/poker_huolong.js";

const trump = { suit: "clubs", rank: PokerRank.Eight, constantTrumpTwo: false };
const playerIds = ["south", "east", "north", "west"];
const teams = [0, 1, 0, 1];

/** 按真实牌桌约束构造末手或第三手的快照。 */
function fixture(hand, trick, { trumpRank = trump.rank, constantTrumpTwo = false } = {}) {
  const actualTrump = { ...trump, rank: trumpRank, constantTrumpTwo };
  const players = playerIds.map((playerId, index) => ({ playerId, teamIndex: teams[index] }));
  const state = {
    trumpSuit: actualTrump.suit,
    trumpRank: actualTrump.rank,
    rules: { deckCount: 2, constantTrumpTwo },
    players,
    currentTrick: trick,
    completedTricks: [],
    bottomCards: [],
    self: { playerId: "west", hand, bottomCards: [], playConstraint: getHuolongPlayConstraint(hand, trick, actualTrump) },
  };
  return { state, actualTrump };
}

/** 读取提示并用同一牌桌规则验证其合法性。 */
function hint({ state, actualTrump }, selected = []) {
  const cards = hintHuolongPlay(state, new Set(selected));
  assert.ok(cards.length, "hint should return a play");
  requireHuolongPlay(state.self.hand, cards, state.currentTrick, actualTrump);
  return cards;
}

/** 构造一名玩家已出的单张或同面牌组。 */
function play(playerId, ...cardIds) { return { playerId, cardIds }; }

test("末手给领先队友垫分时，依次提示单 10、单 K、拆对 10、拆对 K 和 5", () => {
  const hand = ["clubs_10:1", "diamonds_k:1", "hearts_10:1", "hearts_10:2", "clubs_k:1", "clubs_k:2", "hearts_5:1"];
  const trick = [play("south", "spades_7:1"), play("east", "joker_red:1"), play("north", "spades_6:1")];
  const f = fixture(hand, trick);
  assert.equal(resolveHuolongTrick(trick, trump).winnerId, "east");
  let selected = [];
  for (const card of ["clubs_10:1", "diamonds_k:1", "hearts_10:1", "clubs_k:1", "hearts_5:1", "clubs_10:1"]) {
    selected = hint(f, selected);
    assert.deepEqual(selected, [card]);
  }
});

test("主点数为 A，末手有其他垫牌可选时跳过 K", () => {
  const hand = ["clubs_k:1", "clubs_5:1", "clubs_6:1"];
  const trick = [play("south", "spades_7:1"), play("east", "joker_red:1"), play("north", "spades_6:1")];
  const f = fixture(hand, trick, { trumpRank: PokerRank.Ace });
  assert.deepEqual(hint(f), ["clubs_5:1"]);
  assert.deepEqual(hint(f, ["clubs_5:1"]), ["clubs_6:1"]);
  assert.deepEqual(hint(f, ["clubs_6:1"]), ["clubs_5:1"]);
  assert.deepEqual(hint(fixture(["clubs_k:1"], trick, { trumpRank: PokerRank.Ace })), ["clubs_k:1"]);
});

test("给队友垫分时跳过会抢走该墩的分牌", () => {
  const hand = ["clubs_10:1", "clubs_5:1", "clubs_7:1"];
  const trick = [play("south", "clubs_4:1"), play("east", "clubs_9:1"), play("north", "clubs_6:1")];
  const f = fixture(hand, trick);
  assert.deepEqual(hint(f), ["clubs_5:1"]);
  assert.deepEqual(hint(f, ["clubs_7:1"]), ["clubs_5:1"]);
  assert.deepEqual(hint(f, ["clubs_10:1"]), ["clubs_5:1"]);
});

test("敌方领先且无法压过时，混牌也能按从小到大循环", () => {
  const hand = ["clubs_4:1", "diamonds_3:1", "hearts_5:1", "hearts_6:1"];
  const trick = [play("south", "clubs_a:1", "clubs_a:2"), play("east", "clubs_3:1", "clubs_2:1"),
    play("north", "clubs_2:2", "clubs_6:2")];
  const f = fixture(hand, trick);
  let selected = [];
  for (const card of ["diamonds_3:1", "hearts_5:1", "hearts_6:1", "diamonds_3:1"]) {
    selected = hint(f, selected);
    assert.deepEqual(new Set(selected), new Set(["clubs_4:1", card]));
  }
});

test("末手可收墩时先提示分牌，再按牌力递增提示其余收墩牌", () => {
  const hand = ["clubs_3:1", "clubs_9:1", "clubs_10:1", "clubs_j:1", "clubs_k:1"];
  const trick = [play("south", "clubs_7:1"), play("east", "clubs_4:1"), play("north", "clubs_5:1")];
  const f = fixture(hand, trick);
  assert.deepEqual(hint(f), ["clubs_10:1"]);
  let selected = [];
  for (const card of ["clubs_10:1", "clubs_9:1", "clubs_j:1", "clubs_k:1", "clubs_10:1"]) {
    selected = hint(f, selected);
    assert.deepEqual(selected, [card]);
  }
});

test("第三手在上家领先的无分墩选最小拦分牌，有主 A 先用 A，无 A 则用常主 2", () => {
  const hand = ["clubs_9:1", "clubs_a:1", "clubs_2:1", "joker_red:1"];
  const trick = [play("east", "clubs_4:1"), play("north", "clubs_6:1")];
  const f = fixture(hand, trick, { constantTrumpTwo: true });
  assert.deepEqual(hint(f), ["clubs_a:1"]);
  assert.deepEqual(hint(fixture(hand.filter((id) => id !== "clubs_a:1"), trick, { constantTrumpTwo: true })), ["clubs_2:1"]);
});

test("第三手拦分时不将主点数分牌计入威胁", () => {
  const hand = ["clubs_7:1", "clubs_j:1", "clubs_q:1", "clubs_a:1"];
  const trick = [play("east", "clubs_4:1"), play("north", "clubs_6:1")];
  assert.deepEqual(hint(fixture(hand, trick, { trumpRank: PokerRank.King })), ["clubs_j:1"]);
});
