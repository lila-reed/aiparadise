import assert from "node:assert/strict";
import test from "node:test";
import {
  CAMPS,
  HEADQUARTERS,
  PIECE_COUNTS,
  RAILS,
  ROADS,
  createPosition,
  legalMoves,
  play,
  playRecorded,
  publicPosition,
} from "../../resources/scripts/common/games/board/junqi.js";
import { chooseMove } from "../../resources/scripts/common/games/board/junqi_bot.js";

function emptyPosition(turn = 0) {
  return {
    board: Array(60).fill(0),
    turn,
    ply: 0,
    result: null,
    closed: Array(60).fill(0),
    revealedCounts: [Array(13).fill(0), Array(13).fill(0)],
    casualties: [Array(13).fill(0), Array(13).fill(0)],
    quietPly: 0,
    lastAction: null,
    lastBattle: null,
  };
}

function revealDeckAsKnown(position) {
  position.revealedCounts = [PIECE_COUNTS.slice(), PIECE_COUNTS.slice()];
  return position;
}

function place(position, index, side, type) {
  position.board[index] = (side === 0 ? 1 : -1) * type;
  position.revealedCounts[side][type] += 1;
  return position;
}

function moveExists(position, from, to) {
  return legalMoves(position).some((move) => move.from === from && move.to === to);
}

test("标准布局为 12×5，行营全空，红蓝各 25 枚且真实牌只在 closed", () => {
  const position = createPosition({ random: () => 0.37 });
  assert.equal(position.board.length, 60);
  assert.equal(CAMPS.length, 10);
  assert.deepEqual(HEADQUARTERS, [1, 3, 56, 58]);
  assert.equal(new Set(CAMPS).size, 10);
  assert.equal(position.board.filter((piece) => piece === 99).length, 50);
  assert.equal(position.closed.filter((piece) => piece > 0).length, 25);
  assert.equal(position.closed.filter((piece) => piece < 0).length, 25);
  for (const camp of CAMPS) {
    assert.equal(position.board[camp], 0);
    assert.equal(position.closed[camp], 0);
  }
  for (const side of [0, 1]) {
    for (let type = 1; type <= 12; type += 1) {
      assert.equal(position.closed.filter((piece) => Math.sign(piece) === (side === 0 ? 1 : -1) && Math.abs(piece) === type).length,
        PIECE_COUNTS[type]);
    }
  }
  assert.equal(JSON.parse(JSON.stringify(position)).board.length, 60);
});

test("公路与铁路边表对应棋盘，跨中线只通第 1、3、5 列", () => {
  const roadKeys = new Set(ROADS.map(([from, to]) => `${Math.min(from, to)}:${Math.max(from, to)}`));
  const railKeys = new Set(RAILS.map(([from, to]) => `${Math.min(from, to)}:${Math.max(from, to)}`));
  assert.ok(roadKeys.has("25:30"));
  assert.ok(roadKeys.has("27:32"));
  assert.ok(roadKeys.has("29:34"));
  assert.ok(!roadKeys.has("26:31"));
  assert.ok(!roadKeys.has("28:33"));
  assert.ok(railKeys.has("25:30"));
  assert.ok(!railKeys.has("26:31"));
  assert.ok(roadKeys.has("5:11"));
  assert.ok(railKeys.has("5:6"));
});

test("红方先翻、蓝方接手，翻棋不改变颜色分配且动作推进不修改输入", () => {
  const position = createPosition({ random: () => 0.19 });
  const firstMove = legalMoves(position)[0];
  const secret = position.closed[firstMove.to];
  const next = play(position, firstMove);
  assert.equal(position.turn, 0);
  assert.equal(position.board[firstMove.to], 99);
  assert.equal(position.closed[firstMove.to], secret);
  assert.equal(next.turn, 1);
  assert.equal(next.ply, 1);
  assert.equal(next.board[firstMove.to], secret);
  assert.equal(next.closed[firstMove.to], 0);
  assert.equal(next.revealedCounts[secret > 0 ? 0 : 1][Math.abs(secret)], 1);
  assert.equal(next.lastAction.kind, "flip");
  assert.deepEqual(legalMoves(publicPosition(position)), legalMoves(position));
});

test("脱敏快照可按已公开翻子记录回放，且未公开牌数无从泄漏", () => {
  const position = createPosition({ random: () => 0.63 });
  const flip = legalMoves(position).find((move) => move.from === -1);
  const actual = position.closed[flip.to];
  const view = publicPosition(position);
  assert.equal(Object.hasOwn(view, "closed"), false);
  assert.equal(JSON.stringify(view).includes(String(actual)), false);
  const replayed = playRecorded(view, flip, actual);
  assert.equal(Object.hasOwn(replayed, "closed"), false);
  assert.deepEqual(replayed, publicPosition(play(position, flip)));
  assert.throws(() => playRecorded(view, flip), /必须提供/);
  assert.throws(() => playRecorded(view, flip, 13), /有符号棋子/);

  const overLimit = publicPosition(position);
  overLimit.revealedCounts[0][1] = 1;
  assert.throws(() => playRecorded(overLimit, flip, 1), /达到标准总数/);
  assert.throws(() => playRecorded(position, { from: -1, to: flip.to }, -actual), /私有棋子不一致/);

  const movement = revealDeckAsKnown(emptyPosition());
  place(movement, 30, 0, 6);
  const legalMove = legalMoves(movement).find((candidate) => candidate.from === 30);
  const movementView = publicPosition(movement);
  assert.deepEqual(publicPosition(playRecorded(movementView, legalMove, undefined)), publicPosition(play(movement, legalMove)));
  assert.throws(() => playRecorded(movementView, legalMove, 1), /不能附带翻子结果/);
});

test("普通棋子铁路直行，工兵可沿铁路转弯，暗子和占位阻断路线", () => {
  const position = revealDeckAsKnown(emptyPosition());
  place(position, 25, 0, 10);
  assert.ok(moveExists(position, 25, 27));
  assert.ok(!moveExists(position, 25, 32));

  const engineer = revealDeckAsKnown(emptyPosition());
  place(engineer, 25, 0, 4);
  assert.ok(moveExists(engineer, 25, 32));

  const blocked = revealDeckAsKnown(emptyPosition());
  place(blocked, 5, 0, 10);
  place(blocked, 15, 1, 6);
  assert.ok(moveExists(blocked, 5, 10));
  assert.ok(moveExists(blocked, 5, 15));
  assert.ok(!moveExists(blocked, 5, 20));
});

test("军衔、炸弹、地雷、行营安全与三雷清除后夺旗判定正确", () => {
  const stronger = revealDeckAsKnown(emptyPosition());
  place(stronger, 30, 0, 12);
  place(stronger, 31, 1, 4);
  const strongerNext = play(stronger, { from: 30, to: 31 });
  assert.equal(strongerNext.board[31], 12);
  assert.equal(strongerNext.casualties[1][4], 1);
  assert.match(strongerNext.lastBattle.text, /擊敗|击败/);

  const sameRank = revealDeckAsKnown(emptyPosition());
  place(sameRank, 30, 0, 7);
  place(sameRank, 31, 1, 7);
  const sameRankNext = play(sameRank, { from: 30, to: 31 });
  assert.equal(sameRankNext.board[30], 0);
  assert.equal(sameRankNext.board[31], 0);
  assert.equal(sameRankNext.casualties[0][7], 1);
  assert.equal(sameRankNext.casualties[1][7], 1);

  const bomb = revealDeckAsKnown(emptyPosition());
  place(bomb, 30, 0, 3);
  place(bomb, 31, 1, 12);
  const bombNext = play(bomb, { from: 30, to: 31 });
  assert.equal(bombNext.board[30], 0);
  assert.equal(bombNext.board[31], 0);
  assert.match(bombNext.lastBattle.text, /同归于尽/);

  const engineer = revealDeckAsKnown(emptyPosition());
  place(engineer, 30, 0, 4);
  place(engineer, 31, 1, 2);
  const clearedMine = play(engineer, { from: 30, to: 31 });
  assert.equal(clearedMine.board[31], 4);
  assert.equal(clearedMine.casualties[1][2], 1);

  const camp = revealDeckAsKnown(emptyPosition());
  place(camp, 30, 0, 12);
  place(camp, 36, 1, 5);
  assert.ok(!moveExists(camp, 30, 36));

  const flag = revealDeckAsKnown(emptyPosition());
  place(flag, 30, 0, 4);
  place(flag, 31, 1, 1);
  flag.casualties[1][2] = 2;
  assert.ok(!moveExists(flag, 30, 31));
  flag.casualties[1][2] = 3;
  assert.ok(moveExists(flag, 30, 31));
  const flagNext = play(flag, { from: 30, to: 31 });
  assert.deepEqual(flagNext.result, { winner: 0, reason: "红方夺取军旗获胜。" });
  assert.match(flagNext.lastBattle.text, /夺取蓝方军旗/);
});

test("无合法行动判负，连续 30 个完整回合无翻子或交战判和", () => {
  const stuck = revealDeckAsKnown(emptyPosition());
  place(stuck, 30, 0, 6);
  place(stuck, 0, 1, 2);
  place(stuck, 1, 1, 1);
  stuck.turn = 0;
  const blocked = play(stuck, { from: 30, to: 31 });
  assert.equal(blocked.turn, 1);
  assert.equal(blocked.result.winner, 0);
  assert.match(blocked.result.reason, /无合法行动/);

  const quiet = revealDeckAsKnown(emptyPosition());
  place(quiet, 50, 0, 5);
  place(quiet, 4, 1, 6);
  quiet.quietPly = 59;
  const drawn = play(quiet, { from: 50, to: 55 });
  assert.deepEqual(drawn.result, { winner: null, reason: "连续 30 个完整回合未翻子或交战，判和。" });
});

test("Bot 选择可吃子战术，避免高价值司令撞炸弹", () => {
  const capture = revealDeckAsKnown(emptyPosition());
  place(capture, 30, 0, 11);
  place(capture, 31, 1, 4);
  place(capture, 50, 0, 6);
  place(capture, 4, 1, 6);
  const winningMove = chooseMove(publicPosition(capture), { level: "expert", timeMs: 500, nodeLimit: 4000 });
  assert.deepEqual(winningMove, { from: 30, to: 31 });

  const danger = revealDeckAsKnown(emptyPosition());
  place(danger, 30, 0, 12);
  place(danger, 31, 1, 3);
  place(danger, 50, 0, 6);
  place(danger, 4, 1, 6);
  const safeMove = chooseMove(publicPosition(danger), { level: "expert", timeMs: 500, nodeLimit: 4000 });
  assert.ok(safeMove);
  assert.notDeepEqual(safeMove, { from: 30, to: 31 });
  assert.ok(legalMoves(danger).some((move) => move.from === safeMove.from && move.to === safeMove.to));
});

test("Bot 仅按脱敏局面决策，并遵守紧时限与节点上限", () => {
  const position = createPosition({ random: () => 0.29 });
  const visible = publicPosition(position);
  const original = JSON.stringify(visible);
  Object.defineProperty(visible, "closed", {
    enumerable: true,
    get() { throw new Error("Bot 读取了暗棋"); },
  });
  const start = Date.now();
  const move = chooseMove(visible, { level: "normal", timeMs: 0, nodeLimit: 1 });
  assert.ok(Date.now() - start < 100);
  assert.ok(legalMoves(visible).some((candidate) => candidate.from === move.from && candidate.to === move.to));
  assert.equal(JSON.stringify(publicPosition(visible)), original);

  const sampledMove = chooseMove(publicPosition(position), { level: "normal", timeMs: 150, nodeLimit: 2000 });
  assert.ok(legalMoves(visible).some((candidate) => candidate.from === sampledMove.from && candidate.to === sampledMove.to));
  const finished = publicPosition(position);
  finished.result = { winner: 1, reason: "测试终局" };
  assert.equal(chooseMove(finished), null);
});

test("公路与铁路相接时，工兵和普通军官的起终点组合都唯一", () => {
  for (const type of [4, 6]) {
    const state = place(emptyPosition(), 30, 0, type);
    const moves = legalMoves(state);
    const pairs = moves.map(m => [m.from, m.to].join("/"));
    assert.equal(new Set(pairs).size, moves.length);
    assert.ok(moveExists(state, 30, 31));
    assert.ok(moveExists(state, 30, 34));
    assert.ok(moveExists(state, 30, 25));
    assert.ok(moveExists(state, 30, 35));
  }
});

test("高手在仍有暗子时也能立即夺旗、排雷或保护已暴露的己方军旗", () => {
  const win = place(place(emptyPosition(), 30, 0, 6), 31, 1, 1);
  win.board[7] = 99;
  win.casualties[1][2] = 3;
  assert.deepEqual(chooseMove(win, { nodeLimit: 1 }), { from: 30, to: 31 });
  const mine = place(place(emptyPosition(), 30, 0, 4), 31, 1, 2);
  mine.board[7] = 99;
  place(mine, 58, 1, 6);
  assert.deepEqual(chooseMove(mine, { nodeLimit: 3000 }), { from: 30, to: 31 });
  const defense = place(place(place(emptyPosition(), 30, 0, 12), 31, 1, 6), 32, 0, 1);
  defense.casualties[0][2] = 3;
  defense.board[7] = 99;
  assert.deepEqual(chooseMove(defense, { nodeLimit: 3500 }), { from: 30, to: 31 });
});

test("在同一公开盘面上置换暗盘不影响决策，有翻子机会时跳出无战斗循环", () => {
  const one = createPosition({ random: () => .51 });
  const two = createPosition({ random: () => .19 });
  assert.notDeepEqual(one.closed, two.closed);
  assert.deepEqual(chooseMove(one, { nodeLimit: 1500 }), chooseMove(two, { nodeLimit: 1500 }));
  const stalled = place(place(emptyPosition(), 5, 0, 5), 58, 1, 6);
  stalled.quietPly = 36;
  stalled.board[14] = 99;
  stalled.board[34] = 99;
  assert.equal(chooseMove(stalled, { nodeLimit: 3000 }).from, -1);
});
