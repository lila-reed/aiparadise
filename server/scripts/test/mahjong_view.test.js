import assert from "node:assert/strict";
import test from "node:test";
import {
  getRoundScoreDeltas, getScoredKongRecords, matchingExchanges, requiresDiscardConfirmation, suitName,
  handRuleHint, playerWind, riichiCaption, winLabel, winPatterns, winValue,
} from "../../resources/scripts/browser/games/mahjong/mahjong_view.js";
import { getMahjongMeldSound } from "../../resources/scripts/browser/games/mahjong/mahjong_audio.js";
import { createMahjongRules } from "../../resources/scripts/common/games/mahjong/index.js";

test("开门和牌型提示合并本家鸣牌，区分单张杠、吃牌和三元对子", () => {
  const state = {
    phase: "discard", self: { seat: 0, hand: [2, 3, 4, 10, 11, 12], legalActions: [] },
    players: [{ melds: [] }],
  };
  const ne = createMahjongRules("dongbei");
  assert.equal(handRuleHint(state, ne), "尚未开门 · 缺筒 · 缺幺九或字牌 · 缺刻子");
  state.players[0].melds.push({ type: "chi", tiles: [18, 19, 20] });
  assert.equal(handRuleHint(state, ne), "缺刻子");
  state.self.hand.push(31, 31);
  assert.equal(handRuleHint(state, ne), "");
  const wh = createMahjongRules("wuhan");
  state.players[0].melds = [{ type: "singleKong", tiles: [31] }];
  assert.equal(handRuleHint(state, wh), "尚未开口 · 小胡需二五八将");
  state.wildTile = 3;
  assert.equal(handRuleHint(state, wh), "尚未开口");
  state.selfDrawOnly = true;
  assert.equal(handRuleHint(state, wh), "");
});

test("立直自风、场风与符番在移庄后仍按当前局显示", () => {
  assert.equal(playerWind({ seatWind: 27 }, 2), "东");
  assert.equal(playerWind({}, 2), "西");
  assert.equal(riichiCaption({ dealer: 2, roundWind: 28, repeat: 3 }), "南3局 · 3 本场");
  assert.equal(winValue({ fan: 4, fu: 30, basePoints: 2000 }), "4 番 30 符 满贯");
  assert.equal(winValue({ fan: 26, fu: 0, yakuman: 2, basePoints: 16000 }), "26 番 2 倍役满");
  assert.equal(winLabel({ fu: 40, fromSeat: 2 }), "荣和");
  assert.deepEqual(winPatterns({ patterns: [{ id: "jpRiichi", fan: 1 }, { id: "jpUraDora", fan: 2 }] }),
    ["立直 1 番", "里宝牌 2 番"]);
});

test("武汉大小胡及东北飘胡显示中文名称，特殊杠复用杠牌语音", () => {
  const win = { bigCount: 2, fan: 1, patterns: [{ id: "whPure", fan: 0 }, { id: "whPungs", fan: 0 },
    { id: "whSoft", fan: 0 }, { id: "whOpen", fan: 1 }] };
  assert.equal(winValue(win), "2 项大胡 · 1 番");
  assert.deepEqual(winPatterns(win), ["清一色", "碰碰胡", "软胡", "开口 1 番"]);
  assert.deepEqual(winPatterns({ patterns: [{ id: "singlePiao", fan: 4 }] }, false), ["单飘"]);
  for (const type of ["windKong", "dragonKong", "singleKong"]) assert.equal(getMahjongMeldSound(type), "gang");
});

test("换牌选择按实体张数匹配，保留同面牌且不混入其他动作", () => {
  const duplicate = { type: "exchange", tiles: [1, 1, 2] };
  const straight = { type: "exchange", tiles: [1, 2, 3] };
  const actions = [duplicate, straight, { type: "discard", tile: 1 }];
  assert.deepEqual(matchingExchanges(actions, [2, 1]), [duplicate, straight]);
  assert.deepEqual(matchingExchanges(actions, [1, 1]), [duplicate]);
  assert.deepEqual(matchingExchanges(actions, [1, 1, 1]), []);
  assert.deepEqual(matchingExchanges(actions, [1, 9]), []);
  assert.deepEqual(matchingExchanges(actions, [3, 2, 1]), [straight]);
  assert.deepEqual(["characters", "bamboo", "dots"].map(suitName), ["万", "条", "筒"]);
});

test("显示流局中已结算的杠分", () => {
  const scores = [6, -2, -2, -2];
  assert.deepEqual(getRoundScoreDeltas({ result: { wins: [], scores } }), scores);
  assert.deepEqual(getRoundScoreDeltas({ result: { wins: [{ seat: 0 }], scores } }), scores);
  assert.equal(getRoundScoreDeltas({ result: { wins: [], scores: [0, 0, 0, 0] } }), null);
  assert.equal(getRoundScoreDeltas({ result: null }), null);
});

test("只记录至少有一名玩家获分的杠牌", () => {
  const scored = { scores: [2, -2, 0, 0] };
  const noScore = { scores: [0, 0, 0, 0] };
  assert.deepEqual(getScoredKongRecords([scored, noScore]), [scored]);
});

test("打出宝牌或听牌必须二次确认", () => {
  const waits = new Set([5]);
  assert.equal(requiresDiscardConfirmation(9, 9, waits), true);
  assert.equal(requiresDiscardConfirmation(5, 9, waits), true);
  assert.equal(requiresDiscardConfirmation(4, 9, waits), false);
});
