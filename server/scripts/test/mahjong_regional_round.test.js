import test from "node:test";
import assert from "node:assert/strict";
import {
  MahjongAction as A, MahjongGame, MahjongPhase as Phase, MahjongSpecialMeld as Meld,
  createMahjongRules, nextIndicatorFace, scoreWin, settleWins,
} from "../../resources/scripts/common/games/mahjong/index.js";
import { MahjongSettlement } from "../../resources/scripts/common/games/mahjong/mahjong_settlement.js";
import { deal, discardDraw, options, respond } from "./fixtures/mahjong_game.js";

const WH = createMahjongRules("wuhan");
const NE = createMahjongRules("dongbei");
const peng = (tile, fromSeat = 0) => ({ type: A.Peng, tiles: Array(3).fill(tile), fromSeat });
const chow = (start, fromSeat = 0) => ({ type: A.Chi, tiles: [start, start + 1, start + 2], fromSeat });
const discard = (game, seat, tile) => game.submitAction(seat, { type: A.Discard, tile });

/** 测试从完整规则快照恢复，不依赖原玩法 ID 重新查找默认值。 */
function checkReplay(game) {
  const data = game.exportReplayDataset();
  const replay = MahjongGame.createReplay({ ...data, variant: "legacy" });
  while (replay.advanceReplay()) {}
  assert.deepEqual(replay.getState(0), { ...game.getState(0), variant: "legacy", isReplay: true, isReplayFinished: true });
}

test("武汉发完庄家十四张后翻指示牌，红中与赖子均能单张杠，补牌不占面子", () => {
  assert.deepEqual([8, 17, 26, 27, 28, 29, 30, 31, 32, 33].map(tile => nextIndicatorFace(tile, true)),
    [0, 9, 18, 28, 29, 30, 32, 32, 33, 27]);
  const game = deal("wuhan", { hands: [[31, 3]], draws: [12, 13], indicator: 2, tail: [6, 7] });
  const initial = game.getState(0);
  assert.equal(initial.remainingDraws, 72);
  assert.equal(initial.indicatorTile, 2);
  assert.equal(initial.wildTile, 3);
  assert.equal(initial.self.drawnTile, 12);
  assert.equal(initial.self.waitContext.indicatorTile, 2);
  assert.deepEqual(options(game, 0, A.SingleKong).map(a => a.tile), [3, 31]);
  assert.throws(() => game.submitAction(0, { type: A.SingleKong, tile: 12 }), /不能/);
  for (const [tile, replacement] of [[31, 6], [3, 7]]) {
    game.submitAction(0, { type: A.SingleKong, tile });
    const s = game.getState(0);
    assert.equal(s.self.drawnTile, replacement);
    assert.equal(s.players[0].handSize, 14);
    assert.deepEqual(s.players[0].melds.at(-1), { type: Meld.SingleKong, tiles: [tile], fromSeat: null });
    assert.equal(s.remainingDraws, 72);
  }
  discardDraw(game, 0);
  assert.equal(game.getState(1).self.drawnTile, 13);
  checkReplay(game);
});

test("武汉赖子不能吃碰杠和接炮，即使是拿自己的赖子参与吃牌也禁止", () => {
  const game = deal("wuhan", { hands: [null, [1, 1, 1, 2]], draws: [1, 8], indicator: 0 });
  discard(game, 0, 1);
  assert.equal(game.phase, Phase.Discard);
  assert.equal(game.getState(1).self.drawnTile, 8);
  const other = deal("wuhan", { hands: [null, [1, 2]], draws: [0], indicator: 0 });
  discard(other, 0, 0);
  assert.equal(options(other, 1, A.Chi).length, 0);
  const red = deal("wuhan", { hands: [null, [31, 31, 31]], draws: [31], indicator: 30 });
  discard(red, 0, 31);
  assert.equal(red.phase, Phase.Discard);
});

test("关闭赖子单张杠不会解除叫牌限制，房间可另行允许普通碰牌和接炮", () => {
  const fixture = { hands: [null, [1, 1]], draws: [1, 8], indicator: 0 };
  for (const blockWildCalls of [true, false]) {
    const overrides = { wildKong: false, blockWildCalls };
    const game = deal("wuhan", fixture, overrides);
    assert.equal(options(game, 0, A.SingleKong).some(a => a.tile === 1), false);
    discard(game, 0, 1);
    assert.equal(options(game, 1, A.Peng).length, Number(!blockWildCalls));
    const rules = createMahjongRules("wuhan", overrides);
    const hand = [0, 1, 2, 9, 10, 11, 18, 19, 20, 4, 4];
    const context = { winningTile: 1, indicatorTile: 0 };
    assert.equal(!!scoreWin(hand, [peng(27)], rules, 1, { ...context, selfDraw: false }), !blockWildCalls);
    assert.ok(scoreWin(hand, [peng(27)], rules, 1, { ...context, selfDraw: true }));
    checkReplay(game);
  }
});

test("武汉吃碰开口后才可胡，小胡按赢家、庄家和放冲者分别收付", () => {
  const hand = [27, 27, 0, 1, 2, 9, 10, 11, 18, 19, 20, 4, 6];
  const game = deal("wuhan", { hands: [null, hand], draws: [27, 4], indicator: 24 });
  discard(game, 0, 27);
  respond(game, { 1: { type: A.Peng } });
  discard(game, 1, 6);
  respond(game);
  discard(game, 2, 4);
  assert.equal(options(game, 1, A.Win)[0].bigCount, 0);
  respond(game, { 1: { type: A.Win } });
  const { result } = game.getState();
  assert.equal(result.wins[0].hard, true);
  assert.equal(result.wins[0].fan, 2);
  assert.deepEqual(result.scores, [-8, 20, -8, -4]);
  checkReplay(game);
});

test("武汉软硬胡按赖子实际用途判定，口口翻独立配置，大胡可累计并逐家封顶", () => {
  const hand = [0, 1, 2, 9, 10, 11, 18, 19, 20, 4, 4];
  const open = [peng(27)];
  const hard = scoreWin(hand, open, WH, 1);
  const soft = scoreWin(hand.with(1, 33), open, WH, 33);
  assert.equal(hard.hard, true);
  assert.equal(soft.hard, false);
  assert.equal(hard.basePoints, soft.basePoints * 2);
  const both = scoreWin([4, 4, 4, 7, 7, 7, 10, 10, 10, 13, 13], [peng(1)], WH);
  assert.deepEqual(both.patterns.map(p => p.id), ["whPungs", "whJiang", "whHard", "whOpen"]);
  assert.equal(both.basePoints, 80);
  const melds = [peng(1, 1), peng(4, 2), peng(7, 3), peng(0, 1)];
  const win = { ...scoreWin([2, 2], melds, WH, null, { selfDraw: false }), seat: 0, fromSeat: 1, melds };
  assert.equal(win.bigCount, 3);
  assert.equal(win.basePoints, 120);
  assert.equal(scoreWin([2, 2], melds, { ...WH, perMeldFan: true }).basePoints, 960);
  const players = [[], [], [peng(9)], [peng(18), { type: A.ConcealedKong, tiles: [27, 27, 27, 27] }]]
    .map(melds => ({ melds, discardHistory: [] }));
  assert.deepEqual(settleWins([win], 0, 0, WH, [], players), [820, -180, -240, -400]);
  const ledger = new MahjongSettlement(WH, 0, 0);
  ledger.payWins([win], null, players);
  assert.equal(ledger.wins[0].liableSeat, 3);
  assert.deepEqual(ledger.winScores, [820, 0, 0, -820]);
});

test("武汉全求人仅由未听者承包，抢杠则由被抢者承包，关闭承包后恢复逐家支付", () => {
  const melds = [chow(0, 3), peng(8, 2), peng(16, 2), peng(19, 1)];
  const players = [[], [peng(22)], [], []].map(melds => ({ hand: [], melds, discardHistory: [] }));
  const settle = (ready, robKong, liability = true) => {
    // 抢杠时 22 的四张都在补杠者手中，赢家只能用一张赖子配这张将。
    players[1].melds = [peng(robKong ? 22 : 27)];
    players[1].hand = ready ? [0, 1, 2, 9, 10, 11, 18, 19, 20, 4] : [0, 3, 5, 9, 12, 15, 18, 21, 24, 28];
    const rules = createMahjongRules("wuhan", { liability });
    const win = {
      ...scoreWin([robKong ? 33 : 22, 22], melds, rules, 33, { selfDraw: false, robKong, winningTile: 22 }), melds,
      seat: 0, fromSeat: 1, robKong,
    };
    assert.ok(win.patterns.some(p => p.id === "whAllCalled"));
    const ledger = new MahjongSettlement(rules, 0, 0);
    ledger.payWins([win], null, players, 33, 32);
    return ledger;
  };
  assert.deepEqual(settle(true, false).winScores, [200, -120, -40, -40]);
  assert.deepEqual(settle(false, false).winScores, [200, -200, 0, 0]);
  assert.deepEqual(settle(true, true).winScores, [200, -200, 0, 0]);
  assert.deepEqual(settle(true, true, false).winScores, [200, -120, -40, -40]);
});

test("东北旋风杠补一张，喜杠只固定三张，均不算开门且各记一副", () => {
  const game = deal("dongbei", { hands: [[27, 28, 29, 30, 31, 32, 33, 0, 1, 2, 9, 10, 11]], draws: [18], tail: [18] });
  game.submitAction(0, { type: A.WindKong });
  assert.equal(game.getState(0).self.drawnTile, 18);
  assert.equal(game.getState(0).self.hand.length, 11);
  assert.equal(game.getState().remainingDraws, 82);
  game.submitAction(0, { type: A.DragonKong });
  const state = game.getState(0);
  assert.equal(state.self.hand.length, 8);
  assert.equal(state.remainingDraws, 82);
  assert.equal(options(game, 0, A.Win).length, 0);
  // 默认乘进胡分，杠牌当下不再独立收款。
  assert.deepEqual(state.players.map(p => p.kongScore), [0, 0, 0, 0]);
  assert.deepEqual(state.players[0].melds.map(m => m.tiles), [[27, 28, 29, 30], [31, 32, 33]]);
  const complete = scoreWin([9, 10, 11, 18, 18], [...state.players[0].melds, chow(0)], NE, null, { winningTile: 9 });
  assert.equal(complete.fan, 4);
  assert.deepEqual(complete.patterns, [{ id: "concealedKong", fan: 4 }]);
  checkReplay(game);
});

test("东北夹、边、单飘和双飘分开计番，庄倍不随连庄递增，未开门加倍并封顶", () => {
  const melds = [peng(0)];
  const hand = [9, 10, 11, 18, 19, 20, 21, 22, 23, 31, 31];
  for (const [winningTile, expected] of [[9, 0], [10, 1], [11, 1], [31, 1]]) {
    assert.equal(scoreWin(hand, melds, NE, null, { winningTile }).fan, expected);
  }
  const pungs = [9, 9, 9, 18, 18, 18, 22, 22, 22, 28, 28];
  const single = scoreWin(pungs, melds, NE, null, { winningTile: 28 });
  const double = scoreWin(pungs, melds, NE, null, { winningTile: 22 });
  assert.equal(single.fan, 4);
  assert.equal(scoreWin(pungs, melds, NE).fan, single.fan);
  assert.equal(double.fan, 3);
  assert.equal(single.patterns[0].id, "singlePiao");
  assert.equal(double.patterns[0].id, "doublePiao");
  const terminal = scoreWin([9, 10, 11, 19, 20, 21, 12, 13, 14, 22, 22], [peng(3)], NE, null, { winningTile: 9 });
  assert.deepEqual(terminal.patterns, [{ id: "onlyTerminal", fan: 1 }]);
  const players = [[], melds, [chow(18)], []].map(melds => ({ melds }));
  const win = { ...double, seat: 1, fromSeat: null };
  assert.deepEqual(settleWins([win], 0, 3, NE, [], players), [-64, 112, -16, -32]);
  assert.deepEqual(settleWins([{ ...win, fromSeat: 0 }], 0, 3, NE, [], players), [-100, 100, 0, 0]);
});

for (const variant of ["wuhan", "dongbei"]) {
  test(variant + " 最后四张逐家分张，不能打牌或开杠，过后不公开该牌", () => {
    const game = deal(variant, {});
    while (!game.getState().selfDrawOnly) discardDraw(game, game.getState().currentSeat);
    const rivers = game.getState().players.map(p => p.discardHistory);
    for (let remaining = 3; remaining >= 0; remaining--) {
      const seat = game.getState().currentSeat;
      const state = game.getState(seat);
      assert.equal(state.remainingDraws, remaining);
      assert.ok(state.self.legalActions.every(a => [A.Win, A.Pass].includes(a.type)));
      assert.throws(() => discard(game, seat, state.self.drawnTile), /不能/);
      game.submitAction(seat, { type: A.Pass });
      if (remaining) assert.equal("finalTile" in game.getState().players[seat], false);
    }
    const state = game.getState();
    assert.equal(state.result.exhausted, true);
    assert.deepEqual(state.players.map(p => p.discardHistory), rivers);
    assert.ok(state.players.every(p => Number.isInteger(p.finalTile)));
    checkReplay(game);
  });
}
