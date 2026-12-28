import assert from "node:assert/strict";
import test from "node:test";
import { MahjongAction as A, createMahjongRules } from "../../resources/scripts/common/games/mahjong/index.js";
import { MahjongGameBotExample } from "../../resources/scripts/common/games/mahjong/mahjong_game_bot_example.js";
import { deal } from "./fixtures/mahjong_game.js";

function openingState(hand, legalActions) {
  return {
    variant: "basic", phase: "exchange", wildTile: null,
    self: { seat: 0, hand, melds: [], legalActions },
    players: Array.from({ length: 4 }, (_, seat) => ({
      seat, melds: [], discards: [], declaredReady: false, won: false,
    })),
  };
}

test("换三张只选择合法组合，重复调用结果一致", () => {
  const hand = [0, 0, 1, 2, 3, 9, 10, 11, 13, 18, 20, 22, 24];
  const legalActions = [
    { type: A.Exchange, tiles: [0, 1, 2] },
    { type: A.Exchange, tiles: [0, 0, 3] },
    { type: A.Exchange, tiles: [9, 10, 11] },
    { type: A.Exchange, tiles: [18, 20, 22] },
    { type: A.Exchange, tiles: [18, 22, 24] },
  ];
  const bot = new MahjongGameBotExample(createMahjongRules());
  const state = openingState(hand, legalActions);
  const first = bot.chooseAction(state);
  const second = bot.chooseAction(state);
  assert.ok(legalActions.includes(first));
  assert.strictEqual(second, first);
  assert.deepEqual(first.tiles, [18, 20, 22]);
  assert.equal(first.tiles.length, 3);
  const remaining = [...hand];
  for (const tile of first.tiles) {
    const index = remaining.indexOf(tile);
    assert.notEqual(index, -1);
    remaining.splice(index, 1);
  }
});

test("定缺优先牌数最少的一门，数量相同时选搭子较弱的一门", () => {
  const hand = [0, 1, 2, 4, 9, 11, 14, 16, 18, 19, 20, 21, 27];
  const actions = ["characters", "bamboo", "dots"].map(suit => ({ type: A.ChooseSuit, suit }));
  const state = openingState(hand, actions);
  state.phase = "chooseSuit";
  const decision = new MahjongGameBotExample().chooseAction(state);
  assert.ok(actions.includes(decision));
  assert.equal(decision.suit, "bamboo");
});

test("行牌只需本家手牌和公开信息，并先打完自己的缺门", () => {
  const hand = [0, 1, 2, 3, 9, 10, 11, 12, 18, 19, 20, 22, 22];
  const rules = createMahjongRules("basic", { requireMissingSuit: true, includeHonors: false });
  const game = deal("basic", { hands: [hand], draws: [26] }, rules);
  for (const seat of [0, 1, 2, 3]) game.submitAction(seat, { type: A.ChooseSuit, suit: "bamboo" });
  const state = game.getState(0);
  for (const player of state.players.slice(1)) {
    Object.defineProperty(player, "hand", { get() { throw new Error("Bot read a hidden hand"); } });
  }
  const decision = new MahjongGameBotExample(rules).chooseAction(state);
  assert.equal(decision.type, A.Discard);
  assert.ok([9, 10, 11, 12].includes(decision.tile));
  game.submitAction(0, decision);
});

test("已胡座位不进行额外行牌预演", () => {
  const state = openingState([], []);
  state.phase = "discard";
  state.players[0].won = true;
  assert.equal(new MahjongGameBotExample().chooseAction(state), null);
});
