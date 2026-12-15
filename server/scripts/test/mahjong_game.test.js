import assert from "node:assert/strict";
import test from "node:test";
import {
  MahjongGame, MahjongAction as A, MahjongPhase as Phase, MahjongGameInput, MahjongGameOutput,
  MahjongGameBotContainer, MahjongGameBotExample, MahjongSpecialMeld, MahjongWinPolicy,
  createMahjongRules, createWall, isHonor,
} from "../../resources/scripts/common/games/mahjong/index.js";

/** 按抓牌实际顺序排出指定牌例，其余位置以固定种子填满，保留整副牌的份数。 */
function arrange(rules, { hands = [], draws = [], tail = [], indicator, lastDraw } = {}) {
  const pool = createWall(rules);
  const wall = Array(pool.length).fill(null);
  function place(index, tile) {
    assert.equal(wall[index], null);
    const pos = pool.indexOf(tile);
    assert.notEqual(pos, -1, `牌例中没有剩余的牌面 ${tile}`);
    pool.splice(pos, 1);
    wall[index] = tile;
  }
  for (const [seat, hand] of hands.entries()) {
    hand?.forEach((tile, i) => place(i < 12 ? Math.floor(i / 4) * 16 + seat * 4 + i % 4 : 48 + seat, tile));
  }
  draws.forEach((tile, i) => place(52 + i, tile));
  tail.forEach((tile, i) => place(wall.length - 1 - i, tile));
  if (indicator !== undefined) place(wall.length - rules.reserveTiles, indicator);
  if (lastDraw !== undefined) place(wall.length - rules.reserveTiles - 1, lastDraw);
  let seed = 983;
  for (let i = pool.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = Math.floor(seed / 2 ** 32 * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return wall.map(tile => tile ?? pool.pop());
}

/** 创建牌桌并发指定牌。 */
function deal(variant, fixture, overrides = {}) {
  const game = new MahjongGame({ variant, rules: overrides });
  game.start(arrange(createMahjongRules(variant, overrides), fixture));
  return game;
}

/** 读取指定座位已经验证的选项。 */
function options(game, seat, type) {
  return game.getState(seat).self.legalActions.filter(action => action.type === type);
}

/** 收集一张牌的应答。倒序提交，验证优先级与通信到达次序无关。 */
function respond(game, decisions = {}) {
  for (const seat of [3, 2, 1, 0]) {
    if (game.phase === Phase.Response && options(game, seat, A.Pass).length) {
      game.submitAction(seat, decisions[seat] ?? { type: A.Pass });
    }
  }
}

/** 指定座位打掉刚摸的牌，跳过其余座位对此的应答。 */
function discardDraw(game, seat) {
  const { drawnTile } = game.getState(seat).self;
  game.submitAction(seat, { type: A.Discard, tile: drawnTile });
  respond(game);
}

const MIXED_WAIT = [9, 10, 11, 12, 13, 14, 18, 19, 20, 27, 27, 5, 6];
const PURE_WAIT = [0, 1, 2, 0, 1, 2, 1, 2, 3, 4, 4, 5, 6];

test("四人依庄位每次抓四张，私有视角和端口隔离，非法操作不改变游戏", () => {
  const hands = [MIXED_WAIT, PURE_WAIT];
  const game = deal("basic", { hands, draws: [33] });
  const input = new MahjongGameInput();
  const output = new MahjongGameOutput();
  const read = game.registerInput(input, "east");
  const write = game.registerOutput(output, "east");
  assert.deepEqual(input.getState().self.hand, [...MIXED_WAIT, 33]);
  assert.deepEqual(game.getState(1).self.hand, PURE_WAIT);
  assert.deepEqual(game.getState().players.map(p => p.handSize), [14, 13, 13, 13]);
  assert.equal(game.getState().self, null);
  assert.ok(game.getState().players.every(p => !Object.hasOwn(p, "hand")));
  input.getState().self.hand.pop();
  const before = game.getState(0);
  assert.throws(() => game.submitAction(2, { type: A.Discard, tile: 0 }));
  assert.throws(() => output.submitAction({ type: A.Discard, tile: 88 }));
  assert.deepEqual(input.getState(), before);
  output.submitAction({ type: A.Discard, tile: 33 });
  read.cancel();
  write.cancel();
  assert.throws(() => input.getState());
  assert.throws(() => output.submitAction({ type: A.Pass }));
  const invalid = new MahjongGame();
  assert.throws(() => invalid.start(Array(136).fill(0)));
  assert.equal(invalid.phase, Phase.Ready);
});

test("读取端口在已提交操作后通知绑定视角，支持取消订阅和重新注册", async () => {
  const game = new MahjongGame();
  const input = new MahjongGameInput();
  const observer = new MahjongGameInput();
  const seatStates = [];
  const publicStates = [];
  const binding = game.registerInput(input, 0);
  game.registerInput(observer);
  const mutator = input.onStateChanged(state => { state.self.hand.length = 0; });
  input.onStateChanged(state => seatStates.push(state));
  observer.onStateChanged(state => publicStates.push(state));
  game.start(arrange(createMahjongRules(), { hands: [MIXED_WAIT], draws: [33] }));
  assert.throws(() => game.submitAction(1, { type: A.Discard, tile: 33 }));
  await Promise.resolve();
  assert.equal(seatStates.length, 1);
  assert.deepEqual(seatStates[0].self.hand, [...MIXED_WAIT, 33]);
  assert.equal(seatStates[0].actionCount, game.exportReplayDataset().actions.length);
  assert.equal(publicStates[0].self, null);
  mutator.cancel();

  game.submitAction(0, { type: A.Discard, tile: 33 });
  binding.cancel();
  game.registerInput(input, 1);
  input.onStateChanged(state => seatStates.push(state));
  await Promise.resolve();
  assert.equal(seatStates.length, 1);
  assert.equal(publicStates.length, 2);
  assert.equal(input.getState().self.seat, 1);

  const replay = MahjongGame.createReplay(game.exportReplayDataset());
  const replayInput = new MahjongGameInput();
  replay.registerInput(replayInput, 0);
  const replayStates = [];
  replayInput.onStateChanged(state => replayStates.push(state));
  while (replay.advanceReplay()) { /* 同步播放的批次只通知最终状态。 */ }
  await Promise.resolve();
  assert.equal(replayStates.length, 1);
  assert.equal(replayStates[0].isReplayFinished, true);
  assert.equal(replayStates[0].actionCount, publicStates[1].actionCount);
});

test("机器人可注入输出与异步策略，重复请求、状态变化和重新绑定会丢弃旧决策", async () => {
  const game = deal("basic", { hands: [MIXED_WAIT], draws: [33] });
  const output = new MahjongGameOutput();
  let resolveDecision;
  const bot = new MahjongGameBotContainer({
    chooseAction: () => new Promise(resolve => { resolveDecision = resolve; }),
  }, output);
  const occupied = game.registerOutput(output, 0);
  assert.throws(() => bot.registerToGame(game, 0));
  assert.equal(bot.isRegistered, false);
  occupied.cancel();
  const registration = bot.registerToGame(game, 0);
  const discard = { type: A.Discard, tile: 33 };

  const staleBinding = bot.takeTurn();
  assert.equal(await bot.takeTurn(), false);
  registration.cancel();
  bot.registerToGame(game, 0);
  resolveDecision(discard);
  assert.equal(await staleBinding, false);

  const staleTurn = bot.takeTurn();
  game.submitAction(0, discard);
  resolveDecision(discard);
  assert.equal(await staleTurn, false);
  bot.unregister();
  assert.equal(output.isRegistered, false);
});

test("四个示例机器人通过端口完成两种玩法的小局，并优先选择胡牌", async () => {
  for (const variant of ["basic", "datong"]) {
    const game = deal(variant, { hands: [MIXED_WAIT], draws: [33], indicator: 25 });
    const bots = Array.from({ length: 4 }, (_, seat) => {
      const bot = new MahjongGameBotContainer(new MahjongGameBotExample());
      bot.registerToGame(game, seat);
      return bot;
    });
    for (let steps = 0; !game.getState().result; steps++) {
      assert.ok(steps < 200);
      let acted = false;
      for (const bot of bots) {
        const selectedWin = bot.getState().self.legalActions.some(action => action.type === A.Win);
        const submitted = await bot.takeTurn();
        if (submitted) {
          assert.equal(bot.getState().self.legalActions.some(action => action.type === A.Win), false);
          if (selectedWin && game.getState().result) assert.ok(game.getState().result.wins.length);
          acted = true;
        }
      }
      assert.ok(acted);
    }
    for (const bot of bots) bot.unregister();
  }
  const winning = deal("basic", { hands: [MIXED_WAIT], draws: [7] });
  const bot = new MahjongGameBotContainer(new MahjongGameBotExample());
  bot.registerToGame(winning, 0);
  assert.equal(await bot.takeTurn(), true);
  assert.equal(winning.getState().result.wins[0].seat, 0);
});

test("示例机器人依据牌效选择弃牌并在可行时优先报听", () => {
  const bot = new MahjongGameBotExample();
  const efficient = deal("basic", {
    hands: [[0, 1, 2, 9, 10, 11, 18, 19, 20, 3, 4, 6, 27]],
    draws: [33],
  });
  const efficientState = efficient.getState(0);
  const efficientDecision = bot.chooseAction(efficientState);
  assert.ok(efficientState.self.legalActions.includes(efficientDecision));
  assert.ok([6, 27, 33].includes(efficientDecision.tile));

  const ready = deal("basic", { hands: [MIXED_WAIT], draws: [33] });
  const readyState = ready.getState(0);
  const readyDecision = bot.chooseAction(readyState);
  assert.ok(readyState.self.legalActions.includes(readyDecision));
  assert.equal(readyDecision.type, A.DeclareReady);
});

test("示例机器人会用较安全的牌防守，并选择能形成听牌的吃牌", () => {
  const bot = new MahjongGameBotExample();
  const defensiveState = {
    variant: "basic",
    phase: Phase.Discard,
    remainingDraws: 20,
    wildTile: null,
    players: [
      { seat: 0, declaredReady: false, discards: [], melds: [] },
      { seat: 1, declaredReady: true, discards: [27, 27, 27], melds: [] },
      { seat: 2, declaredReady: false, discards: [], melds: [] },
      { seat: 3, declaredReady: false, discards: [], melds: [] },
    ],
    self: {
      seat: 0,
      hand: [0, 1, 2, 9, 10, 11, 18, 19, 20, 3, 4, 6, 27, 28],
      waits: null,
      waitContext: {},
      legalActions: [{ type: A.Discard, tile: 27 }, { type: A.Discard, tile: 28 }],
    },
  };
  assert.equal(bot.chooseAction(defensiveState).tile, 27);

  const responseState = {
    variant: "basic",
    phase: Phase.Response,
    remainingDraws: 20,
    wildTile: null,
    offer: { type: A.Discard, seat: 3, tile: 20 },
    players: Array.from({ length: 4 }, (_, seat) => ({
      seat, declaredReady: false, discards: [], melds: [],
    })),
    self: {
      seat: 0,
      hand: [0, 1, 2, 9, 10, 11, 18, 19, 21, 22, 23, 27, 27],
      waits: null,
      waitContext: {},
      legalActions: [{ type: A.Chi, start: 18 }, { type: A.Pass }],
    },
  };
  assert.deepEqual(bot.chooseAction(responseState), { type: A.Chi, start: 18 });
});

test("胡先于碰吃，同张多人胡按各自番型、座次或最大番裁决", () => {
  const fixture = { hands: [[7], MIXED_WAIT, PURE_WAIT, [7, 7]], draws: [33] };
  for (const [policy, expected] of [
    [MahjongWinPolicy.Multiple, [1, 2]], [MahjongWinPolicy.Nearest, [1]], [MahjongWinPolicy.HighestFan, [2]],
  ]) {
    const game = deal("basic", fixture, { winPolicy: policy, allowChi: true, baseScoreMultiplier: 5 });
    game.submitAction(0, { type: A.Discard, tile: 7 });
    assert.ok(options(game, 1, A.Chi).length);
    assert.ok(options(game, 3, A.Peng).length);
    respond(game, { 1: { type: A.Win }, 2: { type: A.Win }, 3: { type: A.Peng } });
    const result = game.getState().result;
    assert.deepEqual(result.wins.map(win => win.seat), expected);
    for (const win of result.wins) assert.equal(result.winScores[win.seat], win.fan * 5 * 2);
    assert.equal(result.winScores[0], -result.wins.reduce((total, win) => total + win.fan * 5 * 2, 0));
    assert.equal(result.winScores[3], 0);
    assert.equal(result.scores.reduce((a, b) => a + b, 0), 0);
  }
});

test("明杠压过吃并从尾部补牌，明杠与吃碰后的行牌顺序跟随叫牌者", () => {
  const game = deal("basic", { hands: [[4], [2, 3], [], [4, 4, 4]], draws: [33], tail: [31] }, { allowChi: true });
  const remaining = game.getState().remainingDraws;
  game.submitAction(0, { type: A.Discard, tile: 4 });
  respond(game, { 1: { type: A.Chi, start: 2 }, 3: { type: A.ExposedKong } });
  assert.equal(game.getState().currentSeat, 3);
  assert.deepEqual(game.getState().players[0].discards, []);
  assert.deepEqual(game.getState().players[0].discardHistory, [4]);
  assert.deepEqual(game.getState().lastDiscard, { seat: 0, index: 0 });
  assert.deepEqual(game.getState().players[3].melds[0].tiles, [4, 4, 4, 4]);
  assert.equal(game.getState(3).self.drawnTile, 31);
  assert.equal(game.getState().remainingDraws, remaining);
  discardDraw(game, 3);
  assert.equal(game.getState().currentSeat, 0);
  assert.deepEqual(game.getState().lastDiscard, { seat: 3, index: 0 });
});

test("报听锁住胡口，暗杠仅在不改口时开放，暗杠的公开牌面由配置决定", () => {
  const hand = [0, 0, 0, 9, 10, 11, 18, 19, 20, 27, 27, 5, 6];
  for (const showConcealedKong of [false, true]) {
    const game = deal("basic", { hands: [hand], draws: [33, 28, 29, 30, 0], tail: [32] }, { showConcealedKong });
    game.submitAction(0, { type: A.DeclareReady, tile: 33 });
    respond(game);
    const waits = game.getState(0).self.waits;
    assert.deepEqual(waits, [4, 7]);
    for (const seat of [1, 2, 3]) discardDraw(game, seat);
    assert.deepEqual(options(game, 0, A.Discard), [{ type: A.Discard, tile: 0 }]);
    game.submitAction(0, { type: A.ConcealedKong, tile: 0 });
    assert.deepEqual(game.getState(0).players[0].melds[0].tiles, [0, 0, 0, 0]);
    assert.deepEqual(game.getState().players[0].melds[0].tiles, Array(4).fill(showConcealedKong ? 0 : null));
    assert.deepEqual(options(game, 0, A.Discard), [{ type: A.Discard, tile: 32 }]);
  }
});

test("报听后会改口的暗杠被拒绝，不改口的明杠可用", () => {
  const changed = deal("basic", {
    hands: [[0, 0, 0, 1, 2, 3, 4, 5, 9, 10, 11, 6, 7]], draws: [33, 28, 29, 30, 0],
  });
  changed.submitAction(0, { type: A.DeclareReady, tile: 33 });
  respond(changed);
  for (const seat of [1, 2, 3]) discardDraw(changed, seat);
  assert.deepEqual(options(changed, 0, A.ConcealedKong), []);
  assert.throws(() => changed.submitAction(0, { type: A.ConcealedKong, tile: 0 }));

  const stable = deal("basic", {
    hands: [[0, 0, 0, 9, 10, 11, 18, 19, 20, 27, 27, 5, 6]], draws: [33, 0], tail: [32],
  });
  stable.submitAction(0, { type: A.DeclareReady, tile: 33 });
  respond(stable);
  stable.submitAction(1, { type: A.Discard, tile: 0 });
  assert.deepEqual(options(stable, 0, A.Peng), []);
  respond(stable, { 0: { type: A.ExposedKong } });
  assert.deepEqual(stable.getState(0).self.waits, [4, 7]);
  assert.deepEqual(options(stable, 0, A.Discard), [{ type: A.Discard, tile: 32 }]);
});

test("补杠可被抢胡，原碰保留且不收杠分；成功补杠向原碰来源收分", () => {
  for (const allowRobKong of [true, false]) {
    const game = deal("datong", {
      hands: [[7], [7, 7, 26], MIXED_WAIT], draws: [33, 28, 30, 31, 7], tail: [32],
    }, { allowRobKong, datongHonors: false, useWildTile: false });
    game.submitAction(0, { type: A.Discard, tile: 7 });
    respond(game, { 1: { type: A.Peng } });
    assert.equal(game.getState(1).self.drawnTile, null);
    game.submitAction(1, { type: A.Discard, tile: 26 });
    respond(game);
    for (const seat of [2, 3, 0]) discardDraw(game, seat);
    game.submitAction(1, { type: A.AddedKong, tile: 7 });
    if (allowRobKong) {
      const [winOption] = options(game, 2, A.Win);
      assert.equal(winOption.fan, winOption.patterns.reduce((sum, pattern) => sum + pattern.fan, 0));
      assert.ok(winOption.patterns.some(pattern => pattern.id === "baseFan"));
      respond(game, { 2: { type: A.Win } });
      const { result, players } = game.getState();
      assert.ok(result.wins[0].patterns.some(p => p.id === "robKong"));
      assert.deepEqual(result.wins[0].hand, [...MIXED_WAIT, 7]);
      assert.equal(result.wins[0].shape.tiles.length, result.wins[0].hand.length);
      assert.ok(result.wins[0].melds);
      assert.equal(result.wins[0].fromSeat, 1);
      assert.deepEqual(result.kongScores, [0, 0, 0, 0]);
      assert.equal(players[1].melds[0].type, A.Peng);
    } else {
      assert.equal(game.getState(1).self.drawnTile, 32);
      assert.equal(game.getState().players[1].melds[0].type, A.AddedKong);
      assert.deepEqual(game.getState().players.map(p => p.kongScore), [-8, 8, 0, 0]);
    }
  }
});

test("大同首次打牌前亮字按余数补牌，后续摸字连续尾补，宝牌在固定位置展示", () => {
  const game = deal("datong", {
    hands: [[0, 1, 2, 4, 6, 8, 9, 12, 14, 27, 28, 29, 30]],
    draws: [31, 7, 10, 11, 33], tail: [32, 15, 16, 13], indicator: 23,
  });
  const state = game.getState(0);
  assert.equal(state.wildTile, 23);
  assert.deepEqual(state.players[0].melds, [{ type: MahjongSpecialMeld.HonorBank, tiles: [27, 28, 29, 30, 31, 32], slots: 1 }]);
  assert.equal(state.self.hand.length, 11);
  assert.ok(state.self.hand.includes(15) && state.self.hand.includes(16));
  assert.deepEqual(state.players.map(p => p.kongScore), [0, 0, 0, 0]);
  game.submitAction(0, { type: A.Discard, tile: 16 });
  respond(game);
  for (const seat of [1, 2, 3]) {
    const discard = options(game, seat, A.Discard)[0];
    game.submitAction(seat, discard);
    respond(game);
  }
  assert.ok(!game.getState(0).self.hand.some(isHonor));
  assert.ok(game.getState(0).players[0].melds[0].tiles.includes(33));
});

test("同一副牌只有大同可用翻出的宝牌天胡，庄家胡后连庄", () => {
  const fixture = { hands: [[0, 1, 2, 9, 10, 11, 18, 19, 20, 4, 5, 14, 14]], draws: [22], indicator: 22 };
  assert.deepEqual(options(deal("basic", fixture), 0, A.Win), []);
  const game = deal("datong", fixture, { baseScoreMultiplier: 3 });
  assert.equal(game.getState().wildTile, 22);
  game.submitAction(0, { type: A.Win });
  const { wins, winScores } = game.getState().result;
  assert.ok(wins[0].patterns.some(p => p.id === "heavenlyWin"));
  const firstPayment = wins[0].fan * 3 * 2;
  assert.deepEqual(winScores, [firstPayment * 3, -firstPayment, -firstPayment, -firstPayment]);
  game.startNextRound(arrange(createMahjongRules("datong", { baseScoreMultiplier: 3 }), fixture));
  game.submitAction(0, { type: A.Win });
  const secondResult = game.getState().result;
  const secondPayment = secondResult.wins[0].fan * 3 * 3;
  assert.deepEqual(secondResult.winScores, [secondPayment * 3, -secondPayment, -secondPayment, -secondPayment]);

  const dataset = game.exportReplayDataset();
  assert.throws(() => MahjongGame.createReplay({ ...dataset, version: 2 }), /无效的麻将回放/);
  const replay = MahjongGame.createReplay(dataset);
  while (replay.advanceReplay()) { /* 重放两局并结算。 */ }
  assert.deepEqual(replay.getState().result, secondResult);
});

test("大同碰出的字不会解锁亮字补牌；手里有字时只能先打字", () => {
  const fixture = {
    hands: [[0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 27],
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 27, 27]],
    draws: [9, 9, 9, 9, 28], indicator: 26,
  };
  const game = deal("datong", fixture);
  assert.deepEqual(options(game, 0, A.Discard), [{ type: A.Discard, tile: 27 }]);
  game.submitAction(0, { type: A.Discard, tile: 27 });
  respond(game, { 1: { type: A.Peng } });
  game.submitAction(1, { type: A.Discard, tile: 12 });
  respond(game);
  for (const seat of [2, 3, 0]) {
    game.submitAction(seat, options(game, seat, A.Discard)[0]);
    respond(game);
  }
  assert.equal(game.getState(1).self.drawnTile, 28);
  assert.deepEqual(options(game, 1, A.Discard), [{ type: A.Discard, tile: 28 }]);
});

test("流局连庄；牌墙、选项和结算均可按实际操作逐步复现", async () => {
  const rules = { allowReady: false, includeHonors: false, includeFlowers: true, reserveTiles: 6 };
  const game = deal("basic", { hands: [[34]], tail: [35, 4] }, rules);
  assert.deepEqual(game.getState(0).players[0].melds.map(m => m.tiles[0]).slice(0, 2), [34, 35]);
  const bot = new MahjongGameBotContainer({ chooseAction: state => state.self.legalActions[0] });
  bot.registerToGame(game, 0);
  assert.equal(await bot.takeTurn(), true);
  bot.unregister();
  let steps = 0;
  while (!game.getState().result) {
    if (game.phase === Phase.Response) respond(game);
    else {
      const seat = game.getState().currentSeat;
      game.submitAction(seat, options(game, seat, A.Discard)[0]);
    }
    assert.ok(++steps < 200);
  }
  assert.deepEqual(game.getState().result.wins, []);
  assert.equal(game.getState().remainingDraws, 0);
  assert.ok(game.getState().players.every(player => Array.isArray(player.hand)));
  game.startNextRound(arrange(createMahjongRules("basic", rules)));
  assert.ok(game.getState().players.every(player => !Object.hasOwn(player, "hand")));
  assert.equal(game.getState().dealer, 0);
  assert.equal(game.getState().repeat, 1);
  const dataset = JSON.parse(JSON.stringify(game.exportReplayDataset()));
  const replay = MahjongGame.createReplay(dataset);
  assert.throws(() => replay.start());
  while (replay.advanceReplay()) { /* 逐条播放，过程中不可提交实时操作。 */ }
  assert.deepEqual(replay.exportReplayDataset(), dataset);
  assert.deepEqual(replay.getState(2), { ...game.getState(2), isReplay: true, isReplayFinished: true });

  const retiredVariant = "retired-mahjong";
  const historical = MahjongGame.createReplay({ ...dataset, variant: retiredVariant });
  while (historical.advanceReplay()) { /* 使用回放中的规则快照。 */ }
  assert.deepEqual(historical.getState(2), { ...replay.getState(2), variant: retiredVariant });
});

test("流局结果保留杠分并将本局分数累计到玩家状态", () => {
  const game = deal("datong", { hands: [[0, 0, 0, 0]] }, {
    allowReady: false, reserveTiles: 6, includeHonors: false, datongHonors: false,
    kongPayments: { concealedKong: { amount: 2, payer: "all", dealerDouble: false } },
  });
  assert.ok(options(game, 0, A.ConcealedKong).length);
  game.submitAction(0, { type: A.ConcealedKong, tile: 0 });

  let steps = 0;
  while (!game.getState().result) {
    if (game.phase === Phase.Response) respond(game);
    else {
      const seat = game.getState().currentSeat;
      game.submitAction(seat, options(game, seat, A.Discard)[0]);
      respond(game);
    }
    assert.ok(++steps < 200);
  }

  const { result, players } = game.getState();
  assert.deepEqual(result.wins, []);
  assert.deepEqual(result.kongScores, [6, -2, -2, -2]);
  assert.deepEqual(result.scores, [6, -2, -2, -2]);
  assert.deepEqual(result.kongRecords, [{
    seat: 0, type: A.ConcealedKong, fromSeat: null, tiles: [0, 0, 0, 0], scores: result.kongScores,
  }]);
  assert.deepEqual(players.map(player => player.score), result.scores);
});

test("庄家失胡后下家接庄，庄位走满配置圈数结束比赛", () => {
  const rules = createMahjongRules('basic', { dealerRounds: 1 });
  const game = new MahjongGame({ rules });
  const wall = arrange(rules, { hands: [[7], MIXED_WAIT], draws: [33] });
  for (let dealer = 0; dealer < 4; dealer++) {
    if (!dealer) game.start(wall);
    else game.startNextRound(wall);
    assert.equal(game.getState().dealer, dealer);
    game.submitAction(dealer, { type: A.Discard, tile: 7 });
    respond(game, { [(dealer + 1) % 4]: { type: A.Win } });
  }
  assert.equal(game.phase, Phase.GameOver);
  assert.throws(() => game.startNextRound());
});

test("末张先结算自摸与打牌响应，有人胡时不会提前流局", () => {
  for (const selfDraw of [true, false]) {
    const hands = selfDraw ? [[], [], [], MIXED_WAIT] : [[], [], MIXED_WAIT];
    const game = deal("basic", { hands, lastDraw: 7 }, { allowReady: false });
    while (game.getState().remainingDraws) discardDraw(game, game.getState().currentSeat);
    assert.equal(game.phase, Phase.Discard);
    assert.equal(game.getState(3).self.drawnTile, 7);
    if (selfDraw) game.submitAction(3, { type: A.Win });
    else {
      game.submitAction(3, { type: A.Discard, tile: 7 });
      respond(game, { 2: { type: A.Win } });
    }
    const [win] = game.getState().result.wins;
    assert.equal(win.seat, selfDraw ? 3 : 2);
    assert.equal(win.patterns.some(p => p.id === "lastTileDraw"), selfDraw);
  }
});

test("大同机器人有宝牌亮字杠时必杠，即使也能自摸", async () => {
  const game = deal("datong", {
    hands: [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 27, 28, 28]],
    draws: [9], indicator: 27,
  });
  const bot = new MahjongGameBotContainer(new MahjongGameBotExample());
  bot.registerToGame(game, 0);
  try {
    assert.ok(options(game, 0, A.Win).length);
    assert.ok(options(game, 0, A.HonorBankKong).length);
    assert.equal(await bot.takeTurn(), true);
    assert.deepEqual(game.getState(0).players[0].melds[0].tiles, [28, 28, 27]);
  } finally {
    bot.unregister();
  }
});

test("大同首次打牌前可选亮字杠，按最少字宝组成并保留手牌余宝", () => {
  const game = deal("datong", {
    hands: [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 27, 28, 29]],
    draws: [27], indicator: 27,
  });
  const state = game.getState(0);
  assert.deepEqual(options(game, 0, A.HonorBankKong), [{ type: A.HonorBankKong, tiles: [28, 29, 27] }]);
  assert.deepEqual(options(game, 0, A.Discard).map(({ tile }) => tile), [28, 29]);
  assert.deepEqual(options(game, 1, A.HonorBankKong), []);
  game.submitAction(0, { type: A.HonorBankKong });
  const after = game.getState(0);
  assert.deepEqual(after.players[0].melds[0].tiles, [28, 29, 27]);
  assert.equal(after.self.hand.filter(tile => tile === 27).length, 1);
  assert.equal(after.self.hand.length, state.self.hand.length - 3);
  assert.throws(() => game.submitAction(0, { type: A.HonorBankKong }));

  const dataset = game.exportReplayDataset();
  assert.equal(dataset.version, 3);
  const replay = MahjongGame.createReplay(dataset);
  while (replay.advanceReplay()) { /* 重放发牌及可选亮字杠。 */ }
  assert.deepEqual(replay.getState(0).self.hand, after.self.hand);
  assert.deepEqual(replay.getState(0).players[0].melds, after.players[0].melds);
});

test("大同自然字满三张时自然亮杠并保留字宝，亮字后摸到字宝不补走", () => {
  const game = deal("datong", {
    hands: [[0, 1, 2, 3, 4, 5, 6, 7, 8, 27, 28, 29, 30]],
    draws: [11, 12, 13, 14, 27], indicator: 27,
  });
  const state = game.getState(0);
  assert.deepEqual(state.players[0].melds[0].tiles, [28, 29, 30]);
  assert.ok(state.self.hand.includes(27));
  assert.equal(state.self.legalActions.some(choice => choice.type === A.HonorBankKong), false);
  for (const seat of [0, 1, 2, 3]) {
    game.submitAction(seat, options(game, seat, A.Discard)[0]);
    respond(game);
  }
  const nextTurn = game.getState(0);
  assert.equal(nextTurn.self.drawnTile, 27);
  assert.equal(nextTurn.self.hand.filter(tile => tile === 27).length, 2);
  assert.deepEqual(nextTurn.players[0].melds[0].tiles, [28, 29, 30]);
});

test("放弃首次可选亮字杠后不再提供", () => {
  const game = deal("datong", {
    hands: [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 27, 28, 29]],
    draws: [11], indicator: 27,
  });
  assert.ok(game.getState(0).self.legalActions.some(choice => choice.type === A.HonorBankKong));
  game.submitAction(0, { type: A.Discard, tile: 28 });
  respond(game);
  for (const seat of [1, 2, 3]) {
    game.submitAction(seat, options(game, seat, A.Discard)[0]);
    respond(game);
  }
  assert.equal(game.getState(0).self.legalActions.some(choice => choice.type === A.HonorBankKong), false);
});
