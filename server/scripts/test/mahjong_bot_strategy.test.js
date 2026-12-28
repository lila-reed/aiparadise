import assert from "node:assert/strict";
import test from "node:test";
import {
  MahjongAction as A, MahjongGame, MahjongGameBotExample, MahjongPhase as Phase, createMahjongRules,
} from "../../resources/scripts/common/games/mahjong/index.js";
import { arrange } from "./fixtures/mahjong_game.js";

function stateFor(hand, legalActions, options = {}) {
  const players = Array.from({ length: 4 }, (_, seat) => ({
    seat, seatWind: 27 + seat, melds: [], discards: [], discardHistory: [],
    declaredReady: false, won: false,
  }));
  Object.assign(players[0], options.selfPlayer ?? {});
  for (const [seat, values] of Object.entries(options.opponents ?? {})) Object.assign(players[seat], values);
  return {
    variant: options.variant ?? "basic", phase: options.phase ?? Phase.Discard,
    remainingDraws: options.remainingDraws ?? 40, wildTile: options.wildTile ?? null,
    doraTiles: options.doraTiles ?? [], roundWind: options.roundWind ?? 27,
    offer: options.offer ?? null,
    players,
    self: {
      seat: 0, hand, melds: options.melds ?? [], waits: null, drawnTile: null,
      waitContext: {}, furiten: options.furiten ?? false, legalActions,
    },
  };
}

function choose(rules, state) {
  return new MahjongGameBotExample(rules).chooseAction(state);
}

for (const variant of ["riichi", "wuhan", "dongbei"]) {
  test(`${variant} 四家机器人仅用座位快照打完整局，收付守恒且回放结果相同`, () => {
    const rules = createMahjongRules(variant);
    const game = new MahjongGame({ variant, rules });
    const bot = new MahjongGameBotExample(rules);
    game.start(arrange(rules));
    const seats = [0, 1, 2, 3];
    let state = game.getState();
    while (!state.result) {
      assert.ok(state.actionCount < 400, "动作数超出单局上限");
      const candidates = state.phase === Phase.Discard ? [state.currentSeat] : seats;
      const view = candidates.map(seat => game.getState(seat)).find(s => s.self.legalActions.length);
      assert.ok(view, "未结束的牌局必须有人能行动");
      assert.ok(view.players.every(player => !Object.hasOwn(player, "hand")));
      const decision = bot.chooseAction(view);
      assert.ok(view.self.legalActions.includes(decision), "Bot 必须选择裁判给出的合法动作");
      game.submitAction(view.self.seat, decision);
      state = game.getState();
      assert.equal(state.players.reduce((sum, player) => sum + player.score, state.riichiPool ?? 0), rules.initialPoints * 4);
    }
    assert.ok(state.result.wins.length || state.result.exhausted);
    const replay = MahjongGame.createReplay(JSON.parse(JSON.stringify(game.exportReplayDataset())));
    while (replay.advanceReplay()) {}
    assert.deepEqual(replay.getState(), { ...state, isReplay: true, isReplayFinished: true });
  });
}

test("日本麻将对立直者优先打现物", () => {
  const hand = [0, 2, 4, 9, 11, 13, 18, 20, 22, 24, 26, 27, 28, 30];
  const actions = [{ type: A.Discard, tile: 28 }, { type: A.Discard, tile: 27 }];
  const state = stateFor(hand, actions, { opponents: { 1: { declaredReady: true, discardHistory: [27] } } });
  assert.strictEqual(choose(createMahjongRules("basic"), state), actions[0]);
  assert.strictEqual(choose(createMahjongRules("riichi"), state), actions[1]);
});

test("日本麻将依据实际宝牌面留牌", () => {
  const hand = [27, 28, 0, 2, 4, 9, 11, 13, 18, 20, 22, 24, 26, 30];
  const actions = [{ type: A.Discard, tile: 27 }, { type: A.Discard, tile: 28 }];
  const state = stateFor(hand, actions, { doraTiles: [27], roundWind: 29 });
  assert.strictEqual(choose(createMahjongRules("basic"), state), actions[0]);
  assert.strictEqual(choose(createMahjongRules("riichi"), state), actions[1]);
});

test("日麻避免无役吃牌，武汉会主动开口，日麻吃牌能成一气通贯时愿意副露", () => {
  const hand = [0, 1, 3, 4, 5, 21, 22, 23, 9, 10, 11, 12, 27];
  const actions = [{ type: A.Pass }, { type: A.Chi, start: 0 }];
  const options = { phase: Phase.Response, offer: { tile: 2, seat: 3 } };
  const state = stateFor(hand, actions, options);
  assert.strictEqual(choose(createMahjongRules("riichi"), state), actions[0]);
  assert.strictEqual(choose(createMahjongRules("wuhan"), state), actions[1]);
  const straight = stateFor([0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 27], actions, options);
  assert.strictEqual(choose(createMahjongRules("riichi"), straight), actions[1]);
});

test("日麻听口有活张时立直，四张全现或牌山已空时不白交供托", () => {
  const hand = [0, 1, 2, 12, 13, 14, 23, 24, 25, 3, 5, 27, 27, 8];
  const actions = [{ type: A.Discard, tile: 8 }, { type: A.DeclareReady, tile: 8 }];
  const rules = createMahjongRules("riichi");
  assert.strictEqual(choose(rules, stateFor(hand, actions)), actions[1]);
  const seen = { opponents: { 1: { discards: [4, 4, 4] } }, doraIndicators: [4] };
  assert.strictEqual(choose(rules, { ...stateFor(hand, actions, seen), doraIndicators: [4] }), actions[0]);
  assert.strictEqual(choose(rules, stateFor(hand, actions, { remainingDraws: 0 })), actions[0]);
});

test("武汉保留258将，唯一癞子留用，多张癞子时杠掉一张", () => {
  const rules = createMahjongRules("wuhan");
  const redKong = { type: A.SingleKong, tile: 31 };
  const discardRed = { type: A.Discard, tile: 31 };
  const redCenter = stateFor([0, 2, 4, 9, 11, 13, 18, 20, 22, 24, 26, 28, 30, 31],
    [discardRed, redKong]);
  assert.strictEqual(choose(rules, redCenter), redKong);

  const jiangHand = [19, 19, 11, 11, 0, 3, 6, 9, 13, 16, 18, 21, 24, 28];
  const jiangActions = [{ type: A.Discard, tile: 19 }, { type: A.Discard, tile: 11 }];
  assert.strictEqual(choose(createMahjongRules("basic"), stateFor(jiangHand, jiangActions)), jiangActions[0]);
  assert.strictEqual(choose(rules, stateFor(jiangHand, jiangActions)), jiangActions[1]);

  const wildAction = { type: A.SingleKong, tile: 32 };
  const discardWild = { type: A.Discard, tile: 32 };
  const discardHonor = { type: A.Discard, tile: 30 };
  const singleWild = stateFor([0, 2, 4, 9, 11, 13, 18, 20, 22, 24, 26, 29, 30, 32],
    [wildAction, discardWild, discardHonor], { wildTile: 32 });
  assert.strictEqual(choose(rules, singleWild), discardHonor);

  const multipleWilds = stateFor([0, 2, 4, 9, 11, 13, 18, 20, 22, 24, 26, 30, 32, 32],
    [wildAction, discardWild, discardHonor], { wildTile: 32 });
  assert.strictEqual(choose(rules, multipleWilds), wildAction);
});

test("东北保留三门牌，夹胡条件同分时倾向幺九字和刻将", () => {
  const rules = createMahjongRules("dongbei");
  const hand = [0, 1, 3, 4, 6, 9, 11, 13, 15, 20, 27, 28, 29, 31];
  const actions = [{ type: A.Discard, tile: 20 }, { type: A.Discard, tile: 1 }];
  assert.strictEqual(choose(createMahjongRules("basic"), stateFor(hand, actions)), actions[0]);
  assert.strictEqual(choose(rules, stateFor(hand, actions)), actions[1]);

  const honorPairHand = [31, 31, 30, 30, 0, 2, 4, 9, 11, 13, 18, 20, 22, 24];
  const honorActions = [{ type: A.Discard, tile: 31 }, { type: A.Discard, tile: 30 }];
  assert.strictEqual(choose(rules, stateFor(honorPairHand, honorActions)), honorActions[1]);
});

test("个人回合评估风杠和喜杠，分张阶段只过", () => {
  const pass = { type: A.Pass };
  const windKong = { type: A.WindKong };
  const winds = stateFor([27, 28, 29, 30, 0, 2, 4, 6, 9, 11, 13, 18, 20, 22],
    [windKong, { type: A.Discard, tile: 6 }]);
  const dongbei = createMahjongRules("dongbei");
  assert.strictEqual(choose(dongbei, winds), windKong);

  const dragonKong = { type: A.DragonKong };
  const dragons = stateFor([31, 32, 33, 0, 2, 4, 6, 9, 11, 13, 18, 20, 22, 24],
    [{ type: A.Discard, tile: 6 }, dragonKong]);
  assert.strictEqual(choose(dongbei, dragons), dragonKong);

  const lastTile = stateFor([27, 28, 29, 30, 0, 2, 4, 6, 9, 11, 13, 18, 20, 22],
    [windKong, pass], { selfPlayer: { finalTile: 22 } });
  lastTile.selfDrawOnly = true;
  assert.strictEqual(choose(dongbei, lastTile), pass);
});
