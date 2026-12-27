import test from "node:test";
import assert from "node:assert/strict";
import {
  BoardGame, BoardGameInput, BoardGameOutput, BoardGameBotContainer, BoardBot,
  BOARD_VARIANTS, BOARD_LEVELS, getBoardRules, getBoardVariant, getBoardLevel, chooseBoardMove,
} from "../../resources/scripts/common/games/board/index.js";

/** 同一棋谱通过 JSON 传输和逐手播放后，公开局面与着法文字完全一致。 */
test("七个棋种都有可独立驱动的裁判、三档 Bot 和可回退的棋谱", async () => {
  assert.deepEqual(BOARD_VARIANTS.map(v => v.id), ["gomoku", "reversi", "jungle", "halma", "chess", "xiangqi", "junqi"]);
  assert.deepEqual(BOARD_LEVELS.map(v => v.id), ["easy", "normal", "expert"]);
  assert.throws(() => getBoardVariant("toString"));
  assert.throws(() => getBoardLevel("constructor"));
  for (const { id, width, height, sides } of BOARD_VARIANTS) {
    const game = new BoardGame({ variant: id, random: () => .334 });
    const start = game.getState();
    assert.equal(start.position.board.length, width * height);
    assert.equal(sides.length, 2);
    for (const { id: level } of BOARD_LEVELS) {
      const state = game.getState(game.turn);
      const before = structuredClone(state);
      const actor = new BoardGameBotContainer(new BoardBot(level, { nodeLimit: 1200 }));
      const registration = actor.registerToGame(game, game.turn);
      assert.equal(await actor.takeTurn(), true);
      registration.cancel();
      assert.equal(actor.isRegistered, false);
      assert.deepEqual(state, before);
    }
    const third = game.getState();
    game.resign(0);
    assert.equal(chooseBoardMove(id, game.getState().position), null);
    assert.deepEqual(getBoardRules(id).legalMoves(game.getState().position), []);
    const dataset = JSON.parse(JSON.stringify(game.exportReplay()));
    const replay = BoardGame.fromReplay(dataset);
    assert.throws(() => replay.submitAction(0, dataset.actions[0].move), /回放/);
    assert.throws(() => replay.resign(0), /回放/);
    assert.throws(() => replay.seekReplay(5));
    assert.equal(replay.isReplay, true);
    assert.deepEqual(replay.getState().position, start.position);
    replay.seekReplay(4);
    assert.deepEqual(replay.getState().position, game.getState().position);
    assert.equal(replay.advanceReplay(), false);
    replay.seekReplay(2);
    assert.equal(replay.advanceReplay(), true);
    assert.deepEqual(replay.getState().position, third.position);
    assert.deepEqual(replay.getState().records, third.records);
    assert.equal(replay.getState(replay.turn).self.legalActions.length, 0);
    assert.equal(replay.advanceReplay(), true);
    assert.deepEqual(replay.exportReplay(), dataset);
    assert.equal(game.actionCount, 4);
  }
});

test("座位端口互相隔离，伪造棋步不能写入状态、棋谱或版本", () => {
  const game = new BoardGame({ playerIds: ["红茶", "青茶"] });
  const spectator = new BoardGameInput();
  const first = new BoardGameInput();
  const second = new BoardGameOutput();
  const registrations = [game.registerInput(spectator), game.registerInput(first, "红茶"), game.registerOutput(second, "青茶")];
  assert.equal(spectator.getState().self, null);
  assert.equal(first.getState().self.legalActions.length, 225);
  assert.equal(game.getState("青茶").self.legalActions.length, 0);
  const state = first.getState();
  state.position.board[0] = 1;
  state.self.legalActions[0].to = 999;
  assert.equal(first.getState().position.board[0], 0);
  assert.equal(first.getState().self.legalActions[0].to, 0);
  const center = { from: -1, to: 112 };
  assert.throws(() => second.submitAction(center), /轮到/);
  assert.throws(() => game.submitAction("红茶", { ...center, promotion: 2 }), /合法/);
  assert.throws(() => game.submitAction("红茶", { ...center, to: "112" }));
  assert.throws(() => game.submitAction(null, center));
  assert.throws(() => game.registerOutput(new BoardGameOutput(), "游客"));
  assert.equal(game.revision, 0);
  game.submitAction(0, { ...center, path: [13], result: { winner: 1 } });
  assert.deepEqual(game.exportReplay().actions[0].move, center);
  assert.throws(() => second.submitAction(center));
  assert.equal(game.actionCount, 1);
  const dataset = game.exportReplay();
  dataset.actions[0].move.to = 224;
  assert.equal(game.exportReplay().actions[0].move.to, 112);
  second.resign();
  assert.equal(game.getState().position.result.winner, 0);
  assert.throws(() => game.resign(1));
  for (const handle of registrations) { handle.cancel(); handle.cancel(); }
  assert.throws(() => second.resign(), /注册/);
  assert.throws(() => first.getState(), /注册/);
});

test("局中悔棋退到本人上次行动，重新落在同一手数也不接收早先 Bot 的动作", async () => {
  const game = new BoardGame();
  let done;
  const actor = new BoardGameBotContainer({ chooseAction: () => new Promise(resolve => { done = resolve; }) });
  actor.registerToGame(game, 1);
  assert.equal(await actor.takeTurn(), false);
  game.submitAction(0, { from: -1, to: 107 });
  const old = actor.takeTurn();
  assert.equal(await actor.takeTurn(), false);
  assert.equal(game.undo(0), true);
  game.submitAction(0, { from: -1, to: 108 });
  done({ from: -1, to: 110 });
  assert.equal(await old, false);
  assert.equal(game.actionCount, 1);
  const other = actor.takeTurn();
  actor.unregister();
  done({ from: -1, to: 110 });
  assert.equal(await other, false);
  game.submitAction(1, { from: -1, to: 112 });
  assert.equal(game.undo(0), true);
  assert.equal(game.actionCount, 0);
  assert.equal(game.undo(), false);
});

test("军棋只记录已翻结果，不能通过悔棋、提交、快照或棋谱掌握暗盘", () => {
  const game = new BoardGame({ variant: "junqi", random: () => .333 });
  const initial = game.getState();
  for (let turn = 0; turn < 7; turn++) {
    const seat = game.turn;
    const move = game.getState(seat).self.legalActions.find(m => m.from === -1);
    game.submitAction(seat, { ...move, reveal: 100 });
    assert.ok(Math.abs(game.getState().position.board[move.to]) <= 12);
    for (const view of [null, 0, 1]) assert.ok(!Object.hasOwn(game.getState(view).position, "closed"));
  }
  const data = game.exportReplay();
  assert.equal(data.actions.length, 7);
  assert.ok(!JSON.stringify(data).match(/closed|seed|layout/));
  assert.throws(() => game.undo(), /翻棋/);
  const replay = BoardGame.fromReplay(data);
  assert.deepEqual(replay.getState().position, initial.position);
  // 进度为零时下载也得到经过裁判校验的全谱，不透传文件附加的暗盘或客户端标记。
  const extra = structuredClone(data);
  extra.closed = [1, 2];
  extra.actions[0].move.secret = true;
  const imported = BoardGame.fromReplay(extra);
  assert.deepEqual(imported.exportReplay(), data);
  imported.exportReplay().actions[0].reveal = 0;
  assert.deepEqual(imported.exportReplay(), data);
  replay.seekReplay(7);
  assert.deepEqual(replay.getState().position, game.getState().position);
  delete data.actions[1].reveal;
  assert.throws(() => BoardGame.fromReplay(data));
  data.actions[1].reveal = data.actions[0].reveal = -12;
  assert.throws(() => BoardGame.fromReplay(data), /数量|总数/);
});

test("回放拒绝错误版本、不合法走法、重复占位、越权和终局后动作", () => {
  const game = new BoardGame();
  game.submitAction(0, { from: -1, to: 112 });
  game.resign(1);
  const data = game.exportReplay();
  const [first, end] = data.actions;
  for (const bad of [
    { version: 4 }, { game: "chess" }, { variant: "__proto__" }, { actions: [null] },
    { actions: [{ ...first, reveal: 12 }] }, { actions: [{ ...first, seat: 1 }] },
    { actions: [first, { ...first, seat: 1 }] }, { actions: [end, first] }, { actions: [first, end, end] },
    { playerIds: ["first", "first"] }, { actions: Array(100_000) },
  ]) assert.throws(() => BoardGame.fromReplay({ ...data, ...bad }));
});

test("双方连子提醒可在局中单独调整，回放保留桌规并兼容旧的自由五子棋棋谱", () => {
  const game = new BoardGame({ forbidden: true });
  for (const to of [0, 110, 2, 111, 4, 112]) game.submitAction(game.turn, { from: -1, to });
  const before = game.getState();
  assert.deepEqual(before.position.warnings, [{ length: 3, line: [110, 111, 112] }]);
  game.setWarnings(false, true);
  assert.deepEqual(game.getState().position.warnings, []);
  assert.deepEqual(game.getState().records, before.records);
  assert.equal(game.actionCount, 6);
  for (const to of [6, 113]) game.submitAction(game.turn, { from: -1, to });
  assert.equal(game.getState().position.warnings[0].length, 4);
  const data = game.exportReplay();
  const replay = BoardGame.fromReplay(data);
  replay.seekReplay(8);
  assert.deepEqual(replay.getState().position, game.getState().position);
  assert.throws(() => replay.setWarnings(true, true));
  for (const options of [false, [], null, { forbidden: "true" }, { warnFour: 0 }, { playerCount: 3 }]) {
    assert.throws(() => BoardGame.fromReplay({ ...data, options }));
  }
  delete data.options;
  const legacy = BoardGame.fromReplay(data);
  assert.equal(legacy.options.forbidden, false);
  legacy.seekReplay(6);
  assert.deepEqual(legacy.getState().position, { ...before.position, forbidden: false });
});

test("跳棋 2 至 6 席隔离操作，认输与撤销、多人记谱、回放校验使用实际人数", () => {
  for (const playerCount of [1, 7, 3.5, "3"]) assert.throws(() => new BoardGame({ variant: "halma", playerCount }));
  for (let playerCount = 2; playerCount <= 6; playerCount++) {
    const game = new BoardGame({ variant: "halma", playerCount });
    assert.equal(game.getState().playerIds.length, playerCount);
    for (let seat = 0; seat < playerCount; seat++) {
      assert.equal(game.turn, seat);
      assert.deepEqual(game.getState((seat + 1) % playerCount).self.legalActions, []);
      game.submitAction(seat, game.getState(seat).self.legalActions[0]);
    }
    const before = game.getState();
    assert.equal(before.records.length, playerCount);
    game.resign(playerCount - 1);
    assert.throws(() => game.resign(playerCount - 1));
    const data = game.exportReplay();
    const replay = BoardGame.fromReplay(data);
    replay.seekReplay(data.actions.length);
    assert.deepEqual(replay.getState().position, game.getState().position);
    replay.seekReplay(playerCount);
    assert.deepEqual(replay.getState().records, before.records);
    assert.ok(game.undo(playerCount - 1));
    assert.deepEqual(game.getState().position, before.position);
    data.actions.at(-1).seat = playerCount;
    assert.throws(() => BoardGame.fromReplay(data));
  }
});
