import assert from "node:assert/strict";
import test from "node:test";
import {
  MahjongAction as A, MahjongGame, MahjongGameBotExample, MahjongPhase as Phase, MAHJONG_SUITS,
  createMahjongRules, tileSuit,
} from "../../resources/scripts/common/games/mahjong/index.js";
import { MahjongSettlement } from "../../resources/scripts/common/games/mahjong/mahjong_settlement.js";
import { arrange, deal, discardDraw, options, respond } from "./fixtures/mahjong_game.js";

const SEATS = [0, 1, 2, 3];
const WAIT = [0, 1, 2, 3, 4, 5, 9, 10, 11, 12, 13, 14, 6];
const OTHER_WAIT = [18, 19, 20, 21, 22, 23, 24, 25, 26, 15, 16, 17, 10];
const UNREADY = [0, 0, 1, 3, 3, 5, 6, 8, 9, 11, 13, 15, 17];

/** 固定牌例省略换牌，仍由四家提交定缺。 */
function start(fixture, suits, overrides = {}) {
  const game = deal("sichuan", fixture, { exchangeThree: false, ...overrides });
  suits.forEach((suit, seat) => game.submitAction(seat, { type: A.ChooseSuit, suit }));
  return game;
}

/** 文件来回序列化后，逐个座位比对手牌、开局选择、操作和结算结果。 */
function checkReplay(game) {
  const replay = MahjongGame.createReplay(JSON.parse(JSON.stringify(game.exportReplayDataset())));
  while (replay.advanceReplay()) { /* 播放到最后一个动作。 */ }
  for (const seat of [null, ...SEATS]) {
    assert.deepEqual(replay.getState(seat), { ...game.getState(seat), isReplay: true, isReplayFinished: true });
  }
}

test("同门换三张按三种方向同时交付，私有选择和定缺均等四人确认后才生效", () => {
  const rules = createMahjongRules("sichuan");
  const wall = arrange(rules, { hands: [[1, 1, 2, 9, 18, 3, 4, 5, 6, 7, 8, 10, 11]], draws: [12] });
  for (const [index, random] of [0, 0.5, 0.99].entries()) {
    const game = new MahjongGame({ variant: "sichuan", random: () => random, allowTestingTileSwap: true });
    game.start(wall);
    const before = game.getState(0);
    assert.equal(before.phase, Phase.Exchange);
    assert.equal(before.currentSeat, null);
    assert.equal(before.remainingDraws, 55);
    assert.deepEqual(before.players.map(player => player.handSize), [14, 13, 13, 13]);
    assert.deepEqual(game.getTestingSwapOptions(0), []);
    for (const tiles of [[1, 9, 18], [1, 1, 1], [1, 2], [1, 1, "2"], null]) {
      assert.throws(() => game.submitAction(0, { type: A.Exchange, tiles }));
    }
    assert.deepEqual(game.getState(0), before);
    const hands = SEATS.map(seat => game.getState(seat).self.hand);
    const sent = SEATS.map(seat => {
      const choices = options(game, seat, A.Exchange);
      assert.ok(choices.every(({ tiles }) => tiles.length === 3 && new Set(tiles.map(tileSuit)).size === 1));
      assert.equal(new Set(choices.map(({ tiles }) => tiles.join())).size, choices.length);
      return seat === 0 ? [1, 1, 2] : choices[0].tiles;
    });
    const exchange = seat => game.submitAction(seat, { type: A.Exchange, tiles: sent[seat].toReversed() });
    exchange(0);
    assert.throws(() => exchange(0));
    assert.deepEqual(game.getState(0).self.openingChoice.tiles, sent[0]);
    assert.deepEqual(game.getState(0).self.legalActions, []);
    assert.equal(game.getState(1).self.openingChoice, null);
    assert.deepEqual(game.getState().openingSeats, [0]);
    assert.equal(game.getState().exchangeOffset, null);
    assert.ok(game.getState().players.every(player => !("exchange" in player) && !("hand" in player)));
    checkReplay(game);
    exchange(3);
    exchange(1);
    assert.deepEqual(game.getState(3).self.hand, hands[3]);
    exchange(2);

    const offset = index + 1;
    assert.equal(game.getState().exchangeOffset, offset);
    assert.equal(game.phase, Phase.ChooseSuit);
    assert.throws(() => game.submitAction(1, { type: A.ChooseSuit, suit: "honor" }));
    const suits = ["characters", "bamboo", "dots", "characters"];
    for (const seat of SEATS) {
      const { self, players } = game.getState(seat);
      const received = sent[(seat + 4 - offset) % 4];
      const kept = [...hands[seat]];
      for (const tile of sent[seat]) kept.splice(kept.indexOf(tile), 1);
      assert.deepEqual(self.hand, [...kept, ...received]);
      assert.deepEqual(self.exchange, { sent: sent[seat], received });
      assert.deepEqual(self.legalActions.map(action => action.suit), MAHJONG_SUITS);
      assert.ok(players.every(player => player.missingSuit === null));
      game.submitAction(seat, { type: A.ChooseSuit, suit: suits[seat] });
    }
    const state = game.getState(0);
    assert.equal(state.phase, Phase.Discard);
    assert.equal(state.currentSeat, 0);
    assert.deepEqual(state.players.map(player => player.missingSuit), suits);
    assert.equal(state.self.drawnTile, state.self.hand.at(-1));
    assert.ok(options(game, 0, A.Discard).every(action => tileSuit(action.tile) === suits[0]));
    checkReplay(game);
    const data = game.exportReplayDataset();
    data.actions[0].exchangeOffset = 0;
    assert.throws(() => MahjongGame.createReplay(data).advanceReplay());
  }
});

test("不同预设能独立开启换牌或定缺，旧版规则快照缺少开关时沿用传统流程", () => {
  const game = deal("basic", {}, { exchangeThree: true });
  for (const seat of SEATS) game.submitAction(seat, options(game, seat, A.Exchange)[0]);
  assert.equal(game.phase, Phase.Discard);
  assert.ok(game.getState().players.every(player => player.missingSuit === null));
  const data = game.exportReplayDataset();
  data.variant = "removedProfile";
  const replay = MahjongGame.createReplay(data);
  while (replay.advanceReplay()) { /* 使用保存的规则及方向。 */ }
  assert.equal(replay.getState().exchangeOffset, game.getState().exchangeOffset);

  const old = deal("basic", {}).exportReplayDataset();
  delete old.rules.exchangeThree;
  delete old.rules.requireMissingSuit;
  delete old.rules.continueAfterWin;
  delete old.rules.fan.root;
  const legacy = MahjongGame.createReplay(old);
  legacy.advanceReplay();
  assert.equal(legacy.phase, Phase.Discard);
});

test("一炮双响按座次离场，最后一名赢家的下家续摸，第三家自摸只向剩余玩家收分", () => {
  const game = start({ hands: [[6], WAIT, WAIT, OTHER_WAIT], draws: [8, 10] },
    ["characters", "dots", "dots", "characters"]);
  game.submitAction(0, { type: A.Discard, tile: 6 });
  respond(game, { 1: { type: A.Win }, 2: { type: A.Win } });
  const state = game.getState(3);
  assert.deepEqual(state.wins.map(win => win.seat), [1, 2]);
  assert.ok(state.wins.every(win => !("shape" in win) && !("hand" in win)));
  assert.deepEqual(state.players.map(player => player.winScore), [-2, 1, 1, 0]);
  assert.ok(state.players.every(player => !("hand" in player)));
  assert.equal(state.result, null);
  assert.equal(state.currentSeat, 3);
  assert.equal(state.self.drawnTile, 10);
  assert.deepEqual(game.getState(2).self.legalActions, []);
  assert.throws(() => game.submitAction(1, { type: A.Win }));
  checkReplay(game);
  game.submitAction(3, { type: A.Win });
  const { result, players } = game.getState();
  assert.deepEqual(result.wins.map(win => win.gain), [1, 1, 2]);
  assert.deepEqual(result.winScores, [-4, 1, 1, 2]);
  assert.deepEqual(players.map(player => player.score), result.scores);
  assert.equal(result.exhausted, false);
  assert.deepEqual(result.checks, []);
  game.startNextRound();
  assert.equal(game.getState().dealer, 0);
  assert.equal(game.getState().repeat, 1);
  assert.deepEqual(game.getState().wins, []);
  checkReplay(game);
});

test("首胡者不在点炮者下家时按胡牌座位续摸，之后的赢家不改变首胡庄位", () => {
  const game = start({ hands: [[6], WAIT, WAIT, OTHER_WAIT], draws: [8, 10, 7, 6] },
    ["characters", "dots", "dots", "characters"]);
  game.submitAction(0, { type: A.Discard, tile: 6 });
  respond(game, { 2: { type: A.Win } });
  assert.equal(game.getState().currentSeat, 3);
  game.submitAction(3, { type: A.Win });
  assert.equal(game.getState().currentSeat, 0);
  discardDraw(game, 0);
  game.submitAction(1, { type: A.Win });
  const { result } = game.getState();
  assert.deepEqual(result.wins.map(win => win.seat), [2, 3, 1]);
  assert.deepEqual(result.wins.map(win => win.gain), [1, 4, 2]);
  assert.deepEqual(result.winScores, [-5, 0, 1, 4]);
  game.startNextRound();
  assert.equal(game.getState().dealer, 2);
  checkReplay(game);
});

test("过胡锁定同番，直到本人下次摸牌，期间允许加番的杠上炮", () => {
  for (const kong of [false, true]) {
    const game = start({ hands: [[6], [25, 25, 25, 25], [], WAIT], draws: [8, 6, 10] },
      ["characters", "characters", "dots", "dots"]);
    game.submitAction(0, { type: A.Discard, tile: 6 });
    assert.equal(options(game, 3, A.Win)[0].fan, 0);
    respond(game);
    assert.equal(game.getState(3).self.passedFan, 0);
    if (kong) game.submitAction(1, { type: A.ConcealedKong, tile: 25 });
    game.submitAction(1, { type: A.Discard, tile: 6 });
    assert.deepEqual(options(game, 3, A.Win).map(action => action.fan), kong ? [1] : []);
    respond(game);
    assert.equal(game.getState(3).self.passedFan, kong ? 1 : 0);
    const first = options(game, 2, A.Discard)[0];
    game.submitAction(2, first);
    respond(game);
    assert.equal(game.getState().currentSeat, 3);
    assert.equal(game.getState(3).self.passedFan, null);
    checkReplay(game);
  }
});

test("连杠从墙头补牌，多响时按配置转移全部收入、退还末杠或保留", () => {
  const dealer = [24, 24, 24, 24, 25, 25, 25, 25, 6, 18, 19, 20, 21];
  for (const [policy, expected] of [
    ["transfer", [0, 2, 2, -4]], ["refund", [6, -2, -2, -2]], ["keep", [12, -4, -4, -4]],
  ]) {
    const game = start({ hands: [dealer, WAIT, WAIT], draws: [22, 23, 26] },
      ["characters", "dots", "dots", "bamboo"], { kongDiscardPolicy: policy });
    game.submitAction(0, { type: A.ConcealedKong, tile: 24 });
    assert.equal(game.getState(0).self.drawnTile, 23);
    game.submitAction(0, { type: A.ConcealedKong, tile: 25 });
    assert.equal(game.getState(0).self.drawnTile, 26);
    assert.equal(game.getState().remainingDraws, 53);
    game.submitAction(0, { type: A.Discard, tile: 6 });
    respond(game, { 2: { type: A.Win }, 1: { type: A.Win } });
    const { players, wins } = game.getState();
    assert.deepEqual(players.map(player => player.kongScore), expected);
    assert.deepEqual(wins.map(win => win.fan), [1, 1]);
    assert.deepEqual(players.map(player => player.winScore), [-4, 2, 2, 0]);
    checkReplay(game);
  }
});

test("抢补杠保留原碰，未成杠不记账，赢家退出后继续行牌", () => {
  const wait = [9, 10, 11, 12, 13, 14, 0, 1, 2, 16, 16, 5, 6];
  const game = start({
    hands: [[7], [7, 7, 26], wait], draws: [8, 22, 23, 8, 7, 25],
  }, ["characters", "dots", "dots", "dots"]);
  game.submitAction(0, { type: A.Discard, tile: 7 });
  respond(game, { 1: { type: A.Peng } });
  game.submitAction(1, { type: A.Discard, tile: 26 });
  respond(game);
  for (const seat of [2, 3, 0]) discardDraw(game, seat);
  game.submitAction(1, { type: A.AddedKong, tile: 7 });
  assert.deepEqual(options(game, 2, A.Win)[0].patterns, [{ id: "robKong", fan: 1 }]);
  respond(game, { 2: { type: A.Win } });
  const state = game.getState(3);
  assert.equal(state.currentSeat, 3);
  assert.equal(state.self.drawnTile, 25);
  assert.equal(state.players[1].melds[0].type, A.Peng);
  assert.deepEqual(state.players.map(player => player.kongScore), [0, 0, 0, 0]);
  assert.deepEqual(state.wins, [{ seat: 2, fromSeat: 1, fan: 1, gain: 2, robKong: true }]);
  checkReplay(game);
});

test("海底自摸与点炮分开加番，摸完只查还在场的三家，首胡者坐庄", () => {
  for (const selfDraw of [true, false]) {
    const game = deal("sichuan", { hands: [[], [], WAIT, WAIT], lastDraw: 6 }, {
      exchangeThree: false, requireMissingSuit: false, passWinRestriction: false,
    });
    while (game.getState().remainingDraws) discardDraw(game, game.getState().currentSeat);
    assert.equal(game.getState().currentSeat, 3);
    assert.deepEqual(options(game, 3, A.ConcealedKong), []);
    if (selfDraw) game.submitAction(3, { type: A.Win });
    else {
      game.submitAction(3, { type: A.Discard, tile: 6 });
      respond(game, { 2: { type: A.Win } });
    }
    const winner = selfDraw ? 3 : 2;
    const { result } = game.getState();
    assert.deepEqual(result.wins[0].patterns, [{ id: selfDraw ? "lastTileDraw" : "lastTileDiscard", fan: 1 }]);
    assert.equal(result.wins[0].gain, selfDraw ? 9 : 2);
    assert.equal(result.exhausted, true);
    assert.deepEqual(result.checks.map(check => check.seat), SEATS.filter(seat => seat !== winner));
    assert.equal(result.checkScores[winner], 0);
    assert.equal(result.scores.reduce((sum, n) => sum + n), 0);
    game.startNextRound();
    assert.equal(game.getState().dealer, winner);
    assert.equal(game.getState().dealerChanges, 1);
    checkReplay(game);
  }
});

/** 账目测试只需各家的查牌材料，无需复现此前的摸打过程。 */
function checkPlayer(hand) {
  return { hand, melds: [], missingSuit: "dots" };
}

test("花猪按在场非花猪人数赔付，无叫向有叫按最高番封顶赔付，之前的杠分原路退还", () => {
  const ledger = new MahjongSettlement(createMahjongRules("sichuan"), 0, 0);
  ledger.payKong(0, A.ConcealedKong, null, [23, 23, 23, 23]);
  ledger.payKong(2, A.AddedKong, 1, [11, 11, 11, 11]);
  ledger.payWins([{ seat: 3, fromSeat: 1, fan: 0 }]);
  const players = [UNREADY, [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6], [...UNREADY.slice(1), 18], WAIT];
  const result = ledger.finish(players.map(checkPlayer), null, true);
  assert.deepEqual(result.checks, [
    { seat: 0, flowerPig: false, ready: false, maxFan: 0, amount: 0 },
    { seat: 1, flowerPig: false, ready: true, maxFan: 4, amount: 8 },
    { seat: 2, flowerPig: true, ready: false, maxFan: 0, amount: 0 },
  ]);
  assert.deepEqual(result.checkScores, [8, 24, -32, 0]);
  assert.deepEqual(result.kongScores, [0, 0, 0, 0]);
  assert.deepEqual(result.kongAdjustments.map(item => item.reason), ["unready", "unready"]);
  assert.deepEqual(result.scores, [8, 23, -32, 1]);
});

test("杠上炮不足整除的尾差由点炮者补齐，已转移的杠分不再退还", () => {
  const ledger = new MahjongSettlement(createMahjongRules("sichuan"), 0, 0);
  ledger.payKong(0, A.AddedKong, 1, [9, 9, 9, 9]);
  ledger.payWins([{ seat: 1, fromSeat: 0, fan: 1 }, { seat: 3, fromSeat: 0, fan: 1 }], 0);
  ledger.payKong(2, A.ConcealedKong, null, [21, 21, 21, 21]);
  const result = ledger.finish([UNREADY, WAIT, WAIT, WAIT].map(checkPlayer), null, true);
  assert.deepEqual(result.kongRecords[1].scores, [-2, 0, 2, 0]);
  assert.deepEqual(result.kongAdjustments, [{ seat: 0, reason: "transfer", scores: [-4, 2, 0, 2] }]);
  assert.deepEqual(result.kongScores, [-3, 1, 1, 1]);
  assert.deepEqual(result.checkScores, [-1, 0, 1, 0]);
  assert.equal(result.scores.reduce((a, b) => a + b), 0);
});

test("杠后补牌再报补杠被抢，上一笔杠分不触发杠上炮转移", () => {
  const ledger = new MahjongSettlement(createMahjongRules("sichuan"), 0, 0);
  ledger.payKong(0, A.ConcealedKong, null, [0, 0, 0, 0]);
  ledger.payWins([{ seat: 1, fromSeat: 0, fan: 1, robKong: true }], 0);
  assert.deepEqual(ledger.kongScores, [6, -2, -2, -2]);
  assert.deepEqual(ledger.kongAdjustments, []);
});

test("四名示例 Bot 自动完成开局和血战，逐步保持张数和分数守恒，跨局回放一致", () => {
  let seed = 8792;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const game = new MahjongGame({ variant: "sichuan", random });
  const bot = new MahjongGameBotExample(createMahjongRules("sichuan"));
  game.start();
  for (let round = 1; round <= 2; round++) {
    if (round > 1) game.startNextRound();
    for (let i = 0; !game.getState().result; i++) {
      assert.ok(i < 200);
      const active = SEATS.map(seat => game.getState(seat)).find(view => view.self.legalActions.length);
      assert.ok(active);
      assert.equal(active.players[active.self.seat].won, false);
      game.submitAction(active.self.seat, bot.chooseAction(active));
      const { players, remainingDraws } = game.getState();
      const used = players.reduce((sum, p) => sum + p.handSize + p.discards.length
        + p.melds.reduce((total, meld) => total + meld.tiles.length, 0), 0);
      assert.equal(used + remainingDraws, 108);
      assert.equal(players.reduce((sum, p) => sum + p.kongScore + p.winScore, 0), 0);
    }
    const { result } = game.getState();
    assert.ok(result.exhausted || result.wins.length === 3);
    assert.equal(result.scores.reduce((sum, delta) => sum + delta), 0);
    checkReplay(game);
  }
});
