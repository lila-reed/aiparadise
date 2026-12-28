import test from "node:test";
import assert from "node:assert/strict";
import {
  MahjongAction as A, MahjongGame, MahjongPhase as Phase, createMahjongRules, getMahjongWaitDetails,
  nextIndicatorFace, settleWins,
} from "../../resources/scripts/common/games/mahjong/index.js";
import { responseChoices, turnChoices } from "../../resources/scripts/common/games/mahjong/mahjong_turn.js";
import { riichiLiabilities } from "../../resources/scripts/common/games/mahjong/mahjong_riichi.js";
import { arrange, deal, discardDraw, options, respond } from "./fixtures/mahjong_game.js";

const RULES = createMahjongRules("riichi");
// 夹五万，平时无役。另一个牌例两面听三六万，可做平和。
const CLOSED = [0, 1, 2, 12, 13, 14, 23, 24, 25, 3, 5, 27, 27];
const TWO_SIDED = [0, 1, 2, 12, 13, 14, 23, 24, 25, 3, 4, 10, 10];
const DISCARD = (game, seat, tile) => game.submitAction(seat, { type: A.Discard, tile });
const DECLARE = (game, tile) => game.submitAction(0, { type: A.DeclareReady, tile });
const patternIds = score => score.patterns.map(item => item.id);

/** 验证供托和所有玩家持点守恒，以及每个视角的回放完整性。 */
function checkReplay(game) {
  const state = game.getState();
  assert.equal(state.players.reduce((sum, p) => sum + p.score, state.riichiPool), 120000);
  const replay = MahjongGame.createReplay(JSON.parse(JSON.stringify(game.exportReplayDataset())));
  while (replay.advanceReplay()) {}
  for (const seat of [null, 0, 1, 2, 3]) {
    assert.deepEqual(replay.getState(seat), { ...game.getState(seat), isReplay: true, isReplayFinished: true });
  }
}

test("立直牌墙分开风、三元和数牌指示循环，杠后补王牌、减活牌、翻杠宝牌", () => {
  assert.deepEqual([8, 17, 26, 27, 28, 29, 30, 31, 32, 33].map(t => nextIndicatorFace(t)), [0, 9, 18, 28, 29, 30, 27, 33, 31, 32]);
  const game = deal("riichi", {
    hands: [[0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3]], draws: [3], tail: [3, 3, 17, 11, 8, 33, 30, 32, 31, 9, 32, 22, 33],
  });
  assert.equal(game.getState().remainingDraws, 69);
  assert.deepEqual(game.getState().players.map(p => p.seatWind), [27, 28, 29, 30]);
  assert.deepEqual(game.getState().doraTiles, [0]);
  assert.equal(game.getState().wildTile, null);
  for (const tile of [0, 1, 2, 3]) {
    game.submitAction(0, { type: A.ConcealedKong, tile });
    assert.equal(game.getState().remainingDraws, 68 - tile);
    assert.equal(game.getState().doraTiles.length, 2 + tile);
    assert.equal(game.getState().players[0].melds.at(-1).tiles[0], tile);
  }
  assert.deepEqual(game.getState().doraIndicators, [8, 30, 31, 32, 33]);
  assert.deepEqual(game.getState().doraTiles, [0, 27, 33, 31, 32]);
  assert.equal(game.getState(0).self.drawnTile, 11);
  assert.equal(game.getState(1).self.drawnTile, null);
  checkReplay(game);
});

test("立直宣言成立后扣一千点，预览不泄露里宝，荣和后才计入并领取供托", () => {
  const game = deal("riichi", { hands: [CLOSED], draws: [8, 4], tail: [26, 26, 26, 26, 6, 8] });
  assert.equal(getMahjongWaitDetails(game.getState(0), RULES, 8)[0].minFan, 2);
  assert.equal(getMahjongWaitDetails(game.getState(0), RULES, 8, false)[0].canRon, false);
  DECLARE(game, 8);
  respond(game);
  assert.equal(game.getState().players[0].score, 29000);
  assert.equal(game.getState().riichiPool, 1000);
  assert.equal(game.getState().players[0].readyDiscard, 0);
  DISCARD(game, 1, 4);
  const [preview] = options(game, 0, A.Win);
  assert.deepEqual(patternIds(preview), ["jpDoubleRiichi", "jpIppatsu"]);
  for (const seat of [0, 1, 2, 3, null]) assert.doesNotMatch(JSON.stringify(game.getState(seat)), /uraIndicators|uraDoraTiles|jpUraDora/);
  respond(game, { 0: { type: A.Win } });
  const { result, riichiPool } = game.getState();
  const [win] = result.wins;
  assert.deepEqual(win.uraIndicators, [8]);
  assert.ok(patternIds(win).includes("jpUraDora"));
  assert.equal(win.fan, 4);
  assert.equal(win.fu, 40);
  assert.equal(win.riichiAward, 1000);
  assert.equal(riichiPool, 0);
  assert.deepEqual(result.scores, [12000, -12000, 0, 0]);
  checkReplay(game);
});

test("测试换牌排除表里指示牌，立直后不能靠换牌重置门前手和供托", () => {
  const game = new MahjongGame({ variant: "riichi", allowTestingTileSwap: true });
  game.start(arrange(RULES, { hands: [CLOSED], draws: [8, 7, 7, 7, 4], tail: [26, 26, 26, 26, 6, 8] }));
  assert.equal(game.getTestingSwapOptions(0).reduce((sum, item) => sum + item.count, 0), 69 + 4);
  DECLARE(game, 8);
  respond(game);
  for (const seat of [1, 2, 3]) discardDraw(game, seat);
  assert.deepEqual(game.getTestingSwapOptions(0), []);
  assert.throws(() => game.swapTileForTesting(0, 3, 5), /无法执行/);
  assert.equal(game.getState().riichiPool, 1000);
  assert.equal(options(game, 0, A.Win).length, 1);
  checkReplay(game);
});

test("宣言牌放铳不收供托，两家荣和只取顺位近者，首巡可得人和", () => {
  const waiting = [9, 10, 11, 12, 13, 14, 18, 19, 20, 6, 7, 22, 22];
  const game = deal("riichi", { hands: [CLOSED, waiting, waiting], draws: [8], tail: [26, 26, 26, 26, 33] });
  DECLARE(game, 8);
  respond(game, { 1: { type: A.Win }, 2: { type: A.Win } });
  const state = game.getState();
  assert.deepEqual(state.result.wins.map(win => win.seat), [1]);
  assert.deepEqual(patternIds(state.result.wins[0]), ["jpRenhou"]);
  assert.deepEqual(state.result.readyScores, [0, 0, 0, 0]);
  assert.equal(state.players[0].declaredReady, false);
  assert.equal(state.riichiPool, 0);
  checkReplay(game);
});

test("无役不能仅凭宝牌荣和，漏掉成牌仍为同巡振听，下次摸牌解除", () => {
  const game = deal("riichi", { hands: [CLOSED], draws: [8, 4, 7, 7, 4], tail: [33, 33, 33, 33, 3] });
  discardDraw(game, 0);
  DISCARD(game, 1, 4);
  assert.equal(options(game, 0, A.Win).length, 0);
  respond(game);
  assert.equal(game.getState(0).self.furiten, true);
  assert.equal("furiten" in game.getState(1).players[0], false);
  discardDraw(game, 2);
  discardDraw(game, 3);
  assert.equal(game.getState(0).self.furiten, false);
  assert.ok(patternIds(options(game, 0, A.Win)[0]).includes("jpMenzenTsumo"));
  game.submitAction(0, { type: A.Win });
  checkReplay(game);
});

test("舍牌振听覆盖全部听口，立直见逃不能再荣和，但仍允许自摸", () => {
  for (const discard of [2, 8]) {
    const game = deal("riichi", { hands: [TWO_SIDED], draws: [discard, 5, 7, 7, 8, 5, 6, 6, 2] });
    DECLARE(game, discard);
    respond(game);
    DISCARD(game, 1, 5);
    assert.equal(options(game, 0, A.Win).length, discard === 2 ? 0 : 1);
    respond(game);
    for (const seat of [2, 3]) discardDraw(game, seat);
    assert.deepEqual(game.getState(0).self.legalActions, [{ type: A.Discard, tile: 8 }]);
    assert.equal(game.getState(0).self.furiten, true);
    assert.ok(getMahjongWaitDetails(game.getState(0), RULES).every(wait => !wait.canRon && wait.canSelfDraw));
    discardDraw(game, 0);
    DISCARD(game, 1, 5);
    assert.equal(options(game, 0, A.Win).length, 0);
    respond(game);
    for (const seat of [2, 3]) discardDraw(game, seat);
    assert.equal(options(game, 0, A.Win).length, 1);
    game.submitAction(0, { type: A.Win });
    checkReplay(game);
  }
});

test("日麻食替和副露立直由裁判拒绝，不能选择吃完就没有合法弃牌的吃法", () => {
  const game = deal("riichi", { hands: [null, [0, 1, 2, 3, 9, 10, 11, 12, 13, 14, 18, 19, 20]], draws: [0] });
  DISCARD(game, 0, 0);
  respond(game, { 1: { type: A.Chi, start: 0 } });
  assert.equal(game.getState().currentSeat, 1);
  for (const tile of [0, 3]) assert.throws(() => DISCARD(game, 1, tile), /不能/);
  assert.equal(options(game, 1, A.DeclareReady).length, 0);
  const player = { hand: [0, 1, 2, 3], melds: [], waits: null };
  const choices = responseChoices(player, { type: A.Discard, seat: 0, tile: 0 }, 1, RULES, null, true);
  assert.ok(!choices.some(choice => choice.type === A.Chi));
  checkReplay(game);
});

test("立直后只可杠本巡摸入且不改变拆解和胡口的牌", () => {
  const melds = [], waits = [27];
  const hand = [31, 31, 31, 0, 1, 2, 9, 10, 11, 18, 19, 20, 27, 31];
  function kongs(hand, drawnTile) {
    return turnChoices({ hand, melds, waits }, { drawnTile }, RULES, null, true).filter(action => action.type === A.ConcealedKong);
  }
  assert.deepEqual(kongs(hand, 31), [{ type: A.ConcealedKong, tile: 31 }]);
  assert.deepEqual(kongs(hand, 27), []);
  // 111222333 同时可拆成三个顺子，暗杠会破坏后一种拆法。
  assert.deepEqual(kongs([0, 0, 0, 1, 1, 1, 2, 2, 2, 18, 19, 20, 27, 0], 0), []);
  // 1113 已暗杠 2222，实际只听 3。理论上的第五张 2 仍可把 1113 拆成 11 和 123。
  const locked = {
    hand: [0, 0, 0, 2, 9, 10, 11, 18, 19, 20, 0], waits: [2],
    melds: [{ type: A.ConcealedKong, tiles: [1, 1, 1, 1] }],
  };
  assert.deepEqual(turnChoices(locked, { drawnTile: 0 }, RULES, null, true), [{ type: A.Discard, tile: 0 }]);
});

test("流局形式听牌结算 3000 点，庄听连庄，未领取供托跨局，庄未听轮庄也累积本场", () => {
  const game = deal("riichi", { hands: [CLOSED], draws: [8] });
  DECLARE(game, 8);
  respond(game);
  const finishDraw = () => {
    while (game.phase === Phase.Discard) discardDraw(game, game.getState().currentSeat);
    const state = game.getState();
    assert.ok(state.result.exhausted);
    return state.result;
  };
  const first = finishDraw();
  assert.equal(first.checks[0].ready, true);
  assert.deepEqual(first.checkScores, [3000, -1000, -1000, -1000]);
  assert.deepEqual(first.scores, [2000, -1000, -1000, -1000]);
  game.startNextRound(arrange(RULES, { hands: [[0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 28, 29, 30]] }));
  assert.equal(game.getState().repeat, 1);
  assert.equal(game.getState().dealer, 0);
  assert.equal(game.getState().riichiPool, 1000);
  assert.equal(finishDraw().checks[0].ready, false);
  game.startNextRound(arrange(RULES, { hands: [CLOSED], draws: [4] }));
  assert.equal(game.getState().repeat, 2);
  assert.equal(game.getState().dealer, 1);
  assert.equal(game.getState().players[0].seatWind, 30);
  game.submitAction(1, { type: A.Win });
  assert.deepEqual(game.getState().result.readyScores, [0, 1000, 0, 0]);
  assert.equal(game.getState().riichiPool, 0);
  checkReplay(game);
});

test("WRC 允许不足一千点时在最后一张立直，不能再吃碰杠，流局保留供托", () => {
  const game = deal("riichi", { hands: [null, CLOSED], lastDraw: 8 }, { initialPoints: 500 });
  while (game.getState().remainingDraws) discardDraw(game, game.getState().currentSeat);
  const state = game.getState(1);
  assert.equal(state.currentSeat, 1);
  assert.equal(state.self.drawnTile, 8);
  assert.equal(state.players[1].score, 500);
  game.submitAction(1, { type: A.DeclareReady, tile: 8 });
  for (const seat of [0, 2, 3]) {
    assert.ok(game.getState(seat).self.legalActions.every(a => [A.Win, A.Pass].includes(a.type)));
  }
  respond(game);
  const final = game.getState();
  assert.equal(final.result.exhausted, true);
  assert.equal(final.result.readyScores[1], -1000);
  assert.equal(final.riichiPool, 1000);
  assert.equal(final.players.reduce((sum, player) => sum + player.score, final.riichiPool), 2000);
});

test("符番点数按家进百，责任支付只分摊对应役满，本场只收一次", () => {
  assert.deepEqual(settleWins([{ seat: 1, fromSeat: null, basePoints: 320 }], 0, 1, RULES), [-800, 1800, -500, -500]);
  const win = { seat: 0, fromSeat: 2, basePoints: 8000, patterns: [{ id: "jpDaisangen" }],
    melds: [31, 32, 33].map((tile, i) => ({ type: A.Peng, tiles: Array(3).fill(tile), fromSeat: i === 2 ? 1 : 3 })) };
  win.liabilities = riichiLiabilities(win, []);
  assert.deepEqual(win.liabilities, [{ id: "jpDaisangen", seat: 1 }]);
  assert.deepEqual(settleWins([win], 0, 1, RULES), [48300, -24000, -24300, 0]);
  win.fromSeat = null;
  assert.deepEqual(settleWins([win], 0, 1, RULES), [48300, -48300, 0, 0]);
  win.basePoints = 16000;
  assert.deepEqual(settleWins([win], 0, 1, RULES), [96300, -64100, -16100, -16100]);
});
