import assert from 'node:assert/strict';
import test from 'node:test';
import { createPosition, legalMoves, play } from '../../resources/scripts/common/games/board/reversi.js';
import { chooseMove } from '../../resources/scripts/common/games/board/reversi_bot.js';

const DIRECTIONS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

function positionWith(board, turn = 0, extras = {}) {
  return { board: board.slice(), turn, ply: 0, passed: null, result: null, ...extras };
}

function coordFlips(board, turn, to) {
  const side = turn === 0 ? 1 : -1;
  const enemy = -side;
  const x = to & 7;
  const y = to >> 3;
  const flips = [];
  for (const [dx, dy] of DIRECTIONS) {
    let cx = x + dx;
    let cy = y + dy;
    const ray = [];
    while (cx >= 0 && cx < 8 && cy >= 0 && cy < 8 && board[cy * 8 + cx] === enemy) {
      ray.push(cy * 8 + cx);
      cx += dx;
      cy += dy;
    }
    if (ray.length && cx >= 0 && cx < 8 && cy >= 0 && cy < 8 && board[cy * 8 + cx] === side) flips.push(...ray);
  }
  return flips;
}

/** 独立的逐坐标走法生成，不调用位棋盘实现。 */
function coordMoves(position) {
  const moves = [];
  for (let to = 0; to < 64; to++) {
    if (!position.board[to] && coordFlips(position.board, position.turn, to).length) moves.push(to);
  }
  return moves;
}

/** 独立按坐标翻子并处理自动停着。 */
function coordPlay(position, to) {
  const board = position.board.slice();
  const side = position.turn === 0 ? 1 : -1;
  const flipped = coordFlips(board, position.turn, to);
  board[to] = side;
  for (const index of flipped) board[index] = side;
  let turn = 1 - position.turn;
  let passed = null;
  let result = null;
  if (!coordMoves({ board, turn }).length) {
    if (coordMoves({ board, turn: position.turn }).length) {
      passed = turn;
      turn = position.turn;
    } else {
      const difference = board.reduce((sum, value) => sum + value, 0);
      result = {
        winner: difference > 0 ? 0 : difference < 0 ? 1 : null,
        reason: '双方均无合法落点，按子数结算',
      };
    }
  }
  return { board, turn, ply: position.ply + 1, passed, result, flipped };
}

function perft(position, depth) {
  if (depth === 0) return 1;
  let nodes = 0;
  for (const move of legalMoves(position)) nodes += perft(play(position, move), depth - 1);
  return nodes;
}

function solveReference(position, rootTurn, passed = false) {
  const moves = coordMoves(position);
  if (!moves.length) {
    if (passed) return (position.board.reduce((sum, value) => sum + value, 0)) * (rootTurn === 0 ? 1 : -1);
    return solveReference({ ...position, turn: 1 - position.turn }, rootTurn, true);
  }
  let best = position.turn === rootTurn ? -Infinity : Infinity;
  for (const to of moves) {
    const score = solveReference(coordPlay(position, to), rootTurn, false);
    best = position.turn === rootTurn ? Math.max(best, score) : Math.min(best, score);
  }
  return best;
}

test('初始盘、黑先和前六层标准 perft 数正确', () => {
  const start = createPosition();
  assert.equal(start.board.length, 64);
  assert.equal(start.turn, 0);
  assert.equal(start.ply, 0);
  assert.equal(start.result, null);
  assert.deepEqual(start.board.flatMap((value, index) => value ? [[index, value]] : []), [[27, -1], [28, 1], [35, 1], [36, -1]]);
  assert.deepEqual(legalMoves(start), [19, 26, 37, 44].map(to => ({ from: -1, to })));
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(depth => perft(start, depth)), [4, 12, 56, 244, 1396, 8200]);
});

test('逐坐标交叉检查多线翻子、边界和确定性随机对局', () => {
  const board = Array(64).fill(0);
  board[28] = board[35] = board[36] = -1;
  board[29] = board[43] = board[45] = 1;
  const multiLine = positionWith(board);
  assert.ok(legalMoves(multiLine).some(move => move.to === 27));
  const multiBefore = JSON.stringify(multiLine);
  const multiNext = play(multiLine, { from: -1, to: 27 });
  assert.deepEqual(multiNext.flipped, [28, 35, 36]);
  assert.deepEqual(multiNext.flipped, coordFlips(board, 0, 27));
  assert.equal(JSON.stringify(multiLine), multiBefore);

  let state = 0x39a34f;
  function randomIndex(length) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % length;
  }
  for (let game = 0; game < 8; game++) {
    let position = createPosition();
    for (let step = 0; step < 64 && !position.result; step++) {
      const actualMoves = legalMoves(position).map(move => move.to);
      const expectedMoves = coordMoves(position);
      assert.deepEqual(actualMoves, expectedMoves, `game ${game}, step ${step} legal destinations`);
      if (!actualMoves.length) break;
      const to = actualMoves[randomIndex(actualMoves.length)];
      const before = JSON.stringify(position);
      const expected = coordPlay(position, to);
      const actual = play(position, { from: -1, to });
      assert.deepEqual([...actual.flipped].sort((a, b) => a - b), [...expected.flipped].sort((a, b) => a - b), `game ${game}, step ${step} flipped set`);
      assert.deepEqual(actual.board, expected.board, `game ${game}, step ${step} board`);
      assert.equal(actual.turn, expected.turn, `game ${game}, step ${step} turn`);
      assert.equal(actual.passed, expected.passed, `game ${game}, step ${step} passed seat`);
      assert.deepEqual(actual.result, expected.result, `game ${game}, step ${step} result`);
      assert.equal(JSON.stringify(position), before, `game ${game}, step ${step} input immutability`);
      position = actual;
    }
  }
});

test('自动停着保留当前行棋方，未满盘双方无路仍按子数终局', () => {
  const board = Array(64).fill(1);
  board[0] = 0;
  board[1] = -1;
  board[63] = 0;
  board[62] = -1;
  const before = positionWith(board);
  assert.deepEqual(legalMoves(before).map(move => move.to), [0, 63]);
  const passed = play(before, { from: -1, to: 0 });
  assert.equal(passed.turn, 0);
  assert.equal(passed.passed, 1);
  assert.equal(passed.result, null);
  assert.ok(legalMoves(passed).some(move => move.to === 63));
  assert.deepEqual(JSON.parse(JSON.stringify(passed)), passed);

  const terminalBoard = Array(64).fill(1);
  terminalBoard[0] = 0;
  terminalBoard[1] = -1;
  terminalBoard[63] = 0;
  const terminal = play(positionWith(terminalBoard), { from: -1, to: 0 });
  assert.equal(terminal.board.filter(value => value === 0).length, 1);
  assert.deepEqual(terminal.result, { winner: 0, reason: '双方均无合法落点，按子数结算' });
  assert.deepEqual(legalMoves(terminal), []);
  assert.equal(chooseMove(terminal), null);
});

test('Bot 取角、残局完全搜索与独立坐标穷举一致，预算调用不改局面', () => {
  const cornerBoard = Array(64).fill(1);
  cornerBoard[0] = cornerBoard[10] = 0;
  cornerBoard[1] = cornerBoard[11] = -1;
  const cornerPosition = positionWith(cornerBoard);
  assert.deepEqual(coordMoves(cornerPosition), [0, 10]);
  assert.deepEqual(chooseMove(cornerPosition, { level: 'expert', nodeLimit: 1000 }), { from: -1, to: 0 });

  const endgameBoard = [
    -1, -1, -1, -1, -1, -1, -1, 0,
    -1, -1, -1, -1, 1, 1, 1, 0,
    -1, -1, -1, 1, -1, 1, 1, -1,
    -1, -1, 1, 1, 1, 1, 1, -1,
    -1, -1, 1, -1, -1, 1, 1, -1,
    1, -1, 1, 1, 0, -1, 1, -1,
    1, 1, 1, -1, -1, -1, -1, -1,
    0, 1, 1, -1, -1, 0, 1, -1,
  ];
  const endgame = positionWith(endgameBoard, 1, { ply: 53 });
  const before = JSON.stringify(endgame);
  const rootMoves = coordMoves(endgame);
  assert.equal(rootMoves.length, 5);
  const values = rootMoves.map(to => [to, solveReference(coordPlay(endgame, to), endgame.turn, false)]);
  const bestScore = Math.max(...values.map(([, score]) => score));
  assert.deepEqual(values, [[7, 28], [15, 27], [44, 32], [56, 32], [61, 28]]);
  const started = performance.now();
  const best = chooseMove(endgame, { level: 'expert', nodeLimit: 1000000 });
  const elapsed = performance.now() - started;
  assert.ok(values.some(([to, score]) => to === best.to && score === bestScore), `Bot chose non-optimal move ${best.to}`);
  assert.ok(elapsed < 1200, `残局 Bot 用时 ${elapsed.toFixed(1)} ms`);
  assert.equal(JSON.stringify(endgame), before);

  const start = createPosition();
  const startBefore = JSON.stringify(start);
  const quick = chooseMove(start, { level: 'expert', timeMs: 2, nodeLimit: 1 });
  assert.ok(legalMoves(start).some(move => move.to === quick.to));
  assert.equal(JSON.stringify(start), startBefore);
});
