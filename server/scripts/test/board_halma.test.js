import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CAMPS,
  HEIGHT,
  HOLES,
  NEIGHBORS,
  WIDTH,
  campsForCount,
  createPosition,
  legalMoves,
  oppositeCamp,
  pieceForSeat,
  seatForPiece,
  play,
  resign,
} from '../../resources/scripts/common/games/board/halma.js';
import { chooseMove } from '../../resources/scripts/common/games/board/halma_bot.js';

function position(board, turn = 0, extra = {}) {
  return { board, turn, ply: 0, result: null, history: ['custom-start'], ...extra };
}

function moveFrom(state, from, to) {
  return legalMoves(state).find(move => move.from === from && move.to === to);
}

test('121-hole geometry and ten-hole camps are consistent', () => {
  assert.equal(WIDTH, 25);
  assert.equal(HEIGHT, 17);
  assert.equal(HOLES.length, 121);
  assert.equal(new Set(HOLES).size, 121);
  assert.deepEqual(CAMPS.map(camp => camp.length), [10, 10, 10, 10, 10, 10]);
  assert.equal(new Set(CAMPS.flat()).size, 60);
  for (const from of HOLES) {
    for (const to of NEIGHBORS[from]) {
      assert.ok(HOLES.includes(to));
      assert.ok(Math.abs(Math.floor(from / WIDTH) - Math.floor(to / WIDTH)) <= 1);
      assert.ok(Math.abs(from % WIDTH - to % WIDTH) <= 2);
    }
  }
  const start = createPosition();
  assert.equal(start.board.filter(piece => piece === 1).length, 10);
  assert.equal(start.board.filter(piece => piece === -1).length, 10);
  assert.ok(legalMoves(start).length > 0);
});

test('adjacent steps and same-turn jumps can continue after a turn', () => {
  const board = Array(WIDTH * HEIGHT).fill(0);
  board[12] = 1;
  board[38] = -1;
  board[62] = -1;
  const state = position(board);
  const turnedJump = moveFrom(state, 12, 60);
  assert.ok(turnedJump);
  assert.deepEqual(turnedJump.path, [12, 64, 60]);
  assert.equal(turnedJump.swap, false);

  const start = createPosition();
  const step = legalMoves(start).find(move => move.path.length === 2);
  assert.ok(step, 'opening contains legal adjacent steps');
  assert.equal(Math.abs(start.board[step.from]), 1);
  assert.equal(start.board[step.to], 0);
});

test('target-camp pieces cannot leave, and full target camp permits a winning swap', () => {
  const target = CAMPS[1];
  const lockedBoard = Array(WIDTH * HEIGHT).fill(0);
  lockedBoard[12] = 1;
  const locked = legalMoves(position(lockedBoard));
  assert.ok(locked.length > 0);
  assert.ok(locked.filter(move => move.from === 12).every(move => target.includes(move.to)));

  const fullBoard = Array(WIDTH * HEIGHT).fill(0);
  for (const hole of target) fullBoard[hole] = 1;
  fullBoard[84] = -1;
  fullBoard[108] = 1;
  fullBoard[126] = -1;
  for (const hole of [...CAMPS[2], ...CAMPS[3], ...CAMPS[4], ...CAMPS[5]]) {
    if (fullBoard[hole] === 0 && fullBoard.filter(piece => piece === -1).length < 10) fullBoard[hole] = -1;
  }
  const full = position(fullBoard);
  const swap = moveFrom(full, 108, 84);
  assert.ok(swap);
  assert.equal(swap.swap, true);
  const snapshot = JSON.stringify(full);
  const won = play(full, swap);
  assert.deepEqual(won.result, { winner: 0, reason: '十子全部入营' });
  assert.equal(JSON.stringify(full), snapshot, 'play must leave its input untouched');
  assert.deepEqual(legalMoves(won), []);
});

test('threefold repetition and the per-player turn cap end the game as draws', () => {
  const board = Array(WIDTH * HEIGHT).fill(0);
  board[100] = 1;
  board[126] = -1;
  let state = position(board);
  const cycle = [[100, 102], [126, 128], [102, 100], [128, 126]];
  for (let round = 0; round < 3; round += 1) {
    for (const [from, to] of cycle) state = play(state, { from, to });
  }
  assert.deepEqual(state.result, { winner: null, reason: '同一局面出现三次' });
  assert.deepEqual(legalMoves(state), []);

  const nearLimit = { ...createPosition(), ply: 399 };
  const move = legalMoves(nearLimit)[0];
  const limited = play(nearLimit, move);
  assert.equal(limited.ply, 400);
  assert.deepEqual(limited.result, { winner: null, reason: '达到每人 200 手上限（400 手）' });
  const threePlayerLimit = { ...createPosition({ playerCount: 3 }), ply: 599 };
  const threePlayerDraw = play(threePlayerLimit, legalMoves(threePlayerLimit)[0]);
  assert.equal(threePlayerDraw.ply, 600);
  assert.deepEqual(threePlayerDraw.result, { winner: null, reason: '达到每人 200 手上限（600 手）' });
});

test('bot sends its final piece into camp and leaves the input position unchanged', () => {
  const goal = CAMPS[1];
  const board = Array(WIDTH * HEIGHT).fill(0);
  for (const hole of goal) board[hole] = 1;
  board[84] = 0;
  board[108] = 1;
  let bluePlaced = 0;
  for (const hole of [...CAMPS[2], ...CAMPS[3], ...CAMPS[4], ...CAMPS[5]]) {
    if (bluePlaced >= 10) break;
    board[hole] = -1;
    bluePlaced += 1;
  }
  const state = position(board);
  const snapshot = JSON.stringify(state);
  const move = chooseMove(state, { level: 'expert', nodeLimit: 30 });
  assert.deepEqual({ from: move?.from, to: move?.to }, { from: 108, to: 84 });
  assert.ok(moveFrom(state, move.from, move.to));
  assert.equal(JSON.stringify(state), snapshot);
  assert.deepEqual(play(state, move).result, { winner: 0, reason: '十子全部入营' });
});

test('small-budget self-play makes only legal moves without mutating prior states', () => {
  let state = createPosition();
  for (let ply = 0; ply < 8 && !state.result; ply += 1) {
    const before = JSON.stringify(state);
    const move = chooseMove(state, { level: 'easy', nodeLimit: 30 });
    assert.ok(move);
    assert.ok(moveFrom(state, move.from, move.to));
    const next = play(state, move);
    assert.equal(JSON.stringify(state), before);
    state = next;
  }
  assert.equal(state.ply, 8);
});

test('multi-seat openings use symmetric camps and unique piece values', () => {
  assert.deepEqual(campsForCount(2), [0, 1]);
  assert.deepEqual(campsForCount(3), [0, 4, 2]);
  assert.deepEqual(campsForCount(4), [0, 4, 1, 3]);
  assert.deepEqual(campsForCount(5), [0, 4, 1, 2, 3]);
  assert.deepEqual(campsForCount(6), [0, 5, 4, 1, 2, 3]);
  assert.equal(oppositeCamp(5), 2);
  assert.throws(() => campsForCount(2.5), RangeError);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(pieceForSeat), [1, -1, 2, 3, 4, 5]);
  assert.deepEqual([1, -1, 2, 3, 4, 5, 0].map(seatForPiece), [0, 1, 2, 3, 4, 5, -1]);
  for (let playerCount = 2; playerCount <= 6; playerCount += 1) {
    const start = createPosition({ playerCount });
    assert.equal(start.playerCount, playerCount);
    assert.deepEqual(start.camps, campsForCount(playerCount));
    assert.deepEqual(start.resigned, []);
    for (let seat = 0; seat < playerCount; seat += 1) {
      assert.equal(start.board.filter(piece => piece === pieceForSeat(seat)).length, 10);
      assert.ok(legalMoves({ ...start, turn: seat }).length > 0);
    }
  }
});

test('resigning removes pieces, skips the seat, and awards the last player', () => {
  let state = createPosition({ playerCount: 4 });
  state = resign(state, 0);
  assert.throws(() => resign(state, 0), /已经认输/);
  assert.deepEqual(state.resigned, [0]);
  assert.equal(state.turn, 1);
  assert.equal(state.board.includes(pieceForSeat(0)), false);
  assert.equal(play(state, legalMoves(state)[0]).turn, 2);
  state = resign(state, 2);
  state = resign(state, 3);
  assert.deepEqual(state.result, { winner: 1, reason: '其他玩家均已认输' });
  assert.deepEqual(legalMoves(state), []);
});

test('multi-player bots choose legal moves in every seat count', () => {
  for (let playerCount = 3; playerCount <= 6; playerCount += 1) {
    let state = createPosition({ playerCount });
    for (let ply = 0; ply < playerCount * 2 && !state.result; ply += 1) {
      const move = chooseMove(state, { level: 'easy', nodeLimit: 2 });
      assert.ok(move, `bot should move for ${playerCount} players at ply ${ply}`);
      assert.ok(moveFrom(state, move.from, move.to));
      state = play(state, move);
    }
    assert.equal(state.ply, playerCount * 2);
  }
});

test('multiplayer bot is deterministic and searches within its node budget', () => {
  const state = createPosition({ playerCount: 4 });
  const first = chooseMove(state, { level: 'expert', nodeLimit: 50 });
  const second = chooseMove(state, { level: 'expert', nodeLimit: 50 });
  assert.deepEqual(first, second);
  assert.ok(moveFrom(state, first.from, first.to));
  const fallback = chooseMove(state, { level: 'expert', nodeLimit: 1 });
  assert.ok(moveFrom(state, fallback.from, fallback.to));
});

test('multiplayer bots advance toward each seat’s rotated target camp', () => {
  const axial = hole => ({
    q: (hole % WIDTH - 12 - (Math.floor(hole / WIDTH) - 8)) / 2,
    r: Math.floor(hole / WIDTH) - 8,
  });
  const hexDistance = (a, b) => {
    const from = axial(a);
    const to = axial(b);
    const q = from.q - to.q;
    const r = from.r - to.r;
    return Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
  };
  for (let playerCount = 3; playerCount <= 6; playerCount += 1) {
    const state = createPosition({ playerCount });
    for (let seat = 0; seat < playerCount; seat += 1) {
      const targets = CAMPS[oppositeCamp(state.camps[seat])];
      const distance = current => HOLES
        .filter(hole => current.board[hole] === pieceForSeat(seat))
        .reduce((sum, hole) => sum + Math.min(...targets.map(goal => hexDistance(hole, goal))), 0);
      const before = distance(state);
      const move = chooseMove({ ...state, turn: seat }, { level: 'normal', nodeLimit: 24, timeMs: 20 });
      assert.ok(move);
      assert.ok(distance(play({ ...state, turn: seat }, move)) < before,
        `seat ${seat} of ${playerCount} should move toward its rotated goal`);
    }
  }
});

test('multiplayer bot verifies the resulting board before calling a swap a win', () => {
  const state = createPosition({ playerCount: 3 });
  const goal = CAMPS[oppositeCamp(state.camps[0])];
  const [occupied, outside] = goal.map(hole => [hole, NEIGHBORS[hole].find(next => !goal.includes(next))])
    .find(([, next]) => next !== undefined);
  assert.ok(outside !== undefined);
  const ownGoalSource = NEIGHBORS[occupied].find(hole => goal.includes(hole) && hole !== occupied);
  state.board.fill(0);
  for (const hole of goal) state.board[hole] = pieceForSeat(0);
  state.board[occupied] = pieceForSeat(2);
  state.board[outside] = pieceForSeat(0);
  state.board[ownGoalSource] = pieceForSeat(0);
  const falseWinningSwap = moveFrom(state, ownGoalSource, occupied);
  assert.ok(falseWinningSwap);
  assert.equal(play(state, falseWinningSwap).result?.winner, undefined);
  const move = chooseMove(state, { level: 'expert', nodeLimit: 20 });
  assert.ok(move);
  assert.equal(play(state, move).result?.winner, 0);
});

test('play skips an immobilized seat and draw is declared when no seat can move', () => {
  const state = createPosition({ playerCount: 3 });
  for (const hole of HOLES) if (state.board[hole] === pieceForSeat(1)) state.board[hole] = 0;
  const move = legalMoves(state)[0];
  assert.ok(move);
  const next = play(state, move);
  assert.equal(next.turn, 2);

  const blocked = createPosition({ playerCount: 3 });
  blocked.board.fill(0);
  assert.deepEqual(resign(blocked, 0).result, { winner: null, reason: '其余玩家均无合法着法' });
  const blockedLast = createPosition();
  blockedLast.board.fill(0);
  assert.deepEqual(resign(blockedLast, 0).result, { winner: null, reason: '其余玩家均无合法着法' });
});
