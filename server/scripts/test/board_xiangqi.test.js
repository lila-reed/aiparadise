import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PIECE,
  createPosition,
  generateLegalMovesOnBoard,
  inCheck,
  legalMoves,
  makeMoveOnBoard,
  play,
  positionKey,
  unmakeMoveOnBoard,
} from '../../resources/scripts/common/games/board/xiangqi.js';
import { chooseMove } from '../../resources/scripts/common/games/board/xiangqi_bot.js';

const FEN_PIECES = Object.freeze({ r: -5, h: -4, n: -4, e: -3, b: -3, a: -2, k: -1, c: -6, p: -7, R: 5, H: 4, N: 4, E: 3, B: 3, A: 2, K: 1, C: 6, P: 7 });

function boardFromFen(fen) {
  const rows = fen.split(' ')[0].split('/');
  assert.equal(rows.length, 10);
  const board = Array(90).fill(0);
  rows.forEach((row, y) => {
    let x = 0;
    for (const token of row) {
      if (/^[1-9]$/.test(token)) x += Number(token);
      else {
        assert.ok(Object.hasOwn(FEN_PIECES, token), `unknown FEN piece ${token}`);
        board[y * 9 + x] = FEN_PIECES[token];
        x += 1;
      }
    }
    assert.equal(x, 9, `bad FEN row ${row}`);
  });
  return board;
}

function positionFromFen(fen, options = {}) {
  return createPosition({ board: boardFromFen(fen), turn: fen.split(' ')[1] === 'b' ? 1 : 0, ...options });
}

function perft(board, seat, depth) {
  if (depth === 0) return 1;
  const moves = generateLegalMovesOnBoard(board, seat);
  let nodes = 0;
  for (const move of moves) {
    const movingPiece = board[move.from];
    const captured = makeMoveOnBoard(board, move);
    nodes += perft(board, 1 - seat, depth - 1);
    unmakeMoveOnBoard(board, move, movingPiece, captured);
  }
  return nodes;
}

function moveExists(position, from, to) {
  return legalMoves(position).some((move) => move.from === from && move.to === to);
}

test('starting position matches established Xiangqi perft counts', () => {
  const position = createPosition();
  assert.equal(perft(position.board, position.turn, 1), 44);
  assert.equal(perft(position.board, position.turn, 2), 1920);
  assert.equal(perft(position.board, position.turn, 3), 79666);
  assert.equal(perft(position.board, position.turn, 4), 3290240);
});

test('complex middle-game position matches perft counts', () => {
  const position = positionFromFen('5a3/3k5/3aR4/9/5r3/5h3/9/3A1A3/5K3/2EC2E2 w - - 0 1');
  assert.equal(perft(position.board, position.turn, 1), 25);
  assert.equal(perft(position.board, position.turn, 2), 424);
  assert.equal(perft(position.board, position.turn, 3), 9850);
  assert.equal(perft(position.board, position.turn, 4), 202884);
});

test('horse leg, elephant eye, river, cannon screen, and soldier crossing are enforced', () => {
  const horseBoard = Array(90).fill(0);
  horseBoard[9 * 9 + 3] = PIECE.GENERAL;
  horseBoard[4] = -PIECE.GENERAL;
  horseBoard[5 * 9 + 4] = PIECE.HORSE;
  horseBoard[4 * 9 + 4] = PIECE.SOLDIER;
  assert.equal(moveExists(createPosition({ board: horseBoard }), 49, 30), false, 'blocked horse leg');

  const elephantBoard = Array(90).fill(0);
  elephantBoard[9 * 9 + 3] = PIECE.GENERAL;
  elephantBoard[4] = -PIECE.GENERAL;
  elephantBoard[7 * 9 + 2] = PIECE.ELEPHANT;
  elephantBoard[6 * 9 + 3] = PIECE.SOLDIER;
  const elephants = createPosition({ board: elephantBoard });
  assert.equal(moveExists(elephants, 65, 5 * 9 + 4), false, 'blocked elephant eye');
  elephantBoard[6 * 9 + 3] = 0;
  assert.equal(moveExists(createPosition({ board: elephantBoard }), 65, 4 * 9 + 4), false, 'elephant cannot cross river');

  const cannonBoard = Array(90).fill(0);
  cannonBoard[9 * 9 + 3] = PIECE.GENERAL;
  cannonBoard[4] = -PIECE.GENERAL;
  cannonBoard[5 * 9] = PIECE.CANNON;
  cannonBoard[5 * 9 + 2] = PIECE.SOLDIER;
  cannonBoard[5 * 9 + 4] = -PIECE.HORSE;
  const cannons = createPosition({ board: cannonBoard });
  assert.equal(moveExists(cannons, 45, 49), true, 'cannon captures across one screen');
  assert.equal(moveExists(cannons, 45, 48), false, 'cannon cannot move past a screen');

  const soldierBoard = Array(90).fill(0);
  soldierBoard[9 * 9 + 3] = PIECE.GENERAL;
  soldierBoard[4] = -PIECE.GENERAL;
  soldierBoard[4 * 9 + 4] = PIECE.SOLDIER;
  const soldiers = createPosition({ board: soldierBoard });
  assert.equal(moveExists(soldiers, 40, 31), true);
  assert.equal(moveExists(soldiers, 40, 39), true);
  assert.equal(moveExists(soldiers, 40, 41), true);
});

test('generals may not face and a pinned blocker cannot expose its general', () => {
  const faceBoard = Array(90).fill(0);
  faceBoard[9 * 9 + 4] = PIECE.GENERAL;
  faceBoard[4] = -PIECE.GENERAL;
  faceBoard[4 * 9 + 4] = PIECE.SOLDIER;
  const facePosition = createPosition({ board: faceBoard });
  assert.equal(inCheck(facePosition, 0), false);
  assert.equal(moveExists(facePosition, 40, 39), false, 'crossing sideways would expose the generals');
  faceBoard[4 * 9 + 4] = 0;
  assert.equal(inCheck(createPosition({ board: faceBoard }), 0), true);

  const pinBoard = Array(90).fill(0);
  pinBoard[9 * 9 + 3] = PIECE.GENERAL;
  pinBoard[4] = -PIECE.GENERAL;
  pinBoard[3] = -PIECE.CHARIOT;
  pinBoard[5 * 9 + 3] = PIECE.CHARIOT;
  assert.equal(moveExists(createPosition({ board: pinBoard }), 48, 49), false, 'moving the blocker exposes the general');
});

test('checkmate and stalemate both award the win to the side that just moved', () => {
  const mateBoard = Array(90).fill(0);
  mateBoard[3] = -PIECE.GENERAL;
  mateBoard[9 * 9 + 4] = PIECE.GENERAL;
  mateBoard[2 * 9 + 4] = PIECE.CHARIOT;
  mateBoard[1 * 9 + 4] = PIECE.CHARIOT;
  const matePosition = createPosition({ board: mateBoard });
  const mate = play(matePosition, { from: 22, to: 21 });
  assert.deepEqual(mate.result, { winner: 0, reason: '将死' });
  assert.equal(matePosition.result, null);

  const stalemateBoard = Array(90).fill(0);
  stalemateBoard[3] = -PIECE.GENERAL;
  stalemateBoard[9 * 9 + 4] = PIECE.GENERAL;
  stalemateBoard[2 * 9 + 4] = PIECE.CHARIOT;
  const stalemate = play(createPosition({ board: stalemateBoard }), { from: 22, to: 13 });
  assert.deepEqual(stalemate.result, { winner: 0, reason: '困毙' });
});

test('threefold quiet repetition draws and a one-sided perpetual check loses', () => {
  const board = Array(90).fill(0);
  board[9 * 9 + 3] = PIECE.GENERAL;
  board[4] = -PIECE.GENERAL;
  board[8 * 9] = PIECE.CHARIOT;
  board[1 * 9 + 8] = -PIECE.CHARIOT;
  let position = createPosition({ board });
  const cycle = [[72, 73], [17, 16], [73, 72], [16, 17]];
  for (let repetition = 0; repetition < 2; repetition += 1) {
    for (const [from, to] of cycle) position = play(position, { from, to });
  }
  assert.deepEqual(position.result, { winner: null, reason: '三次重复局面，判和' });

  const checkingBoard = Array(90).fill(0);
  checkingBoard[9 * 9 + 3] = PIECE.GENERAL;
  checkingBoard[4] = -PIECE.GENERAL;
  checkingBoard[0] = PIECE.CHARIOT;
  const checkingPosition = createPosition({ board: checkingBoard });
  const checkingMove = { from: 0, to: 1 };
  assert.equal(moveExists(checkingPosition, checkingMove.from, checkingMove.to), true);
  const checkingResult = play(checkingPosition, checkingMove);
  const repeatedKey = positionKey(checkingResult.board, checkingResult.turn);
  const currentKey = positionKey(checkingPosition.board, checkingPosition.turn);
  const history = [
    { key: repeatedKey, seat: null, gaveCheck: false },
    { key: 'quiet-a', seat: 1, gaveCheck: false },
    { key: 'quiet-b', seat: 0, gaveCheck: true },
    { key: 'quiet-c', seat: 1, gaveCheck: false },
    { key: repeatedKey, seat: 0, gaveCheck: true },
    { key: 'quiet-d', seat: 1, gaveCheck: false },
    { key: 'quiet-e', seat: 0, gaveCheck: true },
    { key: currentKey, seat: 1, gaveCheck: false },
  ];
  const syntheticHistory = createPosition({ board: checkingBoard, history });
  assert.deepEqual(play(syntheticHistory, checkingMove).result, { winner: 1, reason: '红方长将判负' });
});

test('bot reads repeated historical boards and refuses a third perpetual-check loss', () => {
  const board = Array(90).fill(0);
  board[4] = -PIECE.GENERAL;
  board[84] = PIECE.GENERAL;
  board[9] = PIECE.CHARIOT;
  const checkMove = { from: 9, to: 0 };
  const ordinary = createPosition({ board });
  assert.equal(moveExists(ordinary, checkMove.from, checkMove.to), true);
  const repeated = play(ordinary, checkMove);
  assert.equal(repeated.history.at(-1).gaveCheck, true);
  const repeatedKey = positionKey(repeated.board, repeated.turn);
  const currentKey = positionKey(board, 0);
  function uniqueKey(serial, turn) {
    const altered = board.slice();
    altered[20 + serial] = serial % 2 ? PIECE.ADVISOR : -PIECE.ADVISOR;
    return positionKey(altered, turn);
  }
  const history = [
    { key: repeatedKey, seat: null, gaveCheck: false },
    { key: uniqueKey(1, 0), seat: 1, gaveCheck: false },
    { key: uniqueKey(2, 1), seat: 0, gaveCheck: true },
    { key: uniqueKey(3, 0), seat: 1, gaveCheck: false },
    { key: repeatedKey, seat: 0, gaveCheck: true },
    { key: uniqueKey(4, 0), seat: 1, gaveCheck: false },
    { key: uniqueKey(5, 1), seat: 0, gaveCheck: true },
    { key: currentKey, seat: 1, gaveCheck: false },
  ];
  const position = createPosition({ board, history });
  assert.deepEqual(play(position, checkMove).result, { winner: 1, reason: '红方长将判负' });
  const chosen = chooseMove(position, { level: 'expert', nodeLimit: 4000 });
  assert.ok(chosen);
  assert.notDeepEqual(chosen, checkMove);
  assert.notEqual(play(position, chosen).result?.winner, 1, 'search must not return the known losing perpetual-check move');
});

test('bot answers a real check without leaving its own general exposed', () => {
  const board = Array(90).fill(0);
  board[3] = -PIECE.GENERAL;
  board[84] = PIECE.GENERAL;
  board[21] = PIECE.CHARIOT;
  board[11] = -PIECE.CANNON;
  const position = createPosition({ board, turn: 1 });
  assert.equal(inCheck(position, 1), true);
  const snapshot = JSON.stringify(position);
  const move = chooseMove(position, { level: 'expert', nodeLimit: 4000 });
  assert.ok(moveExists(position, move.from, move.to));
  const next = play(position, move);
  assert.equal(inCheck(next, 1), false);
  assert.equal(JSON.stringify(position), snapshot);
});

test('when ahead, bot declines a quiet threefold draw if a winning move is available', () => {
  const board = Array(90).fill(0);
  board[4] = -PIECE.GENERAL;
  board[84] = PIECE.GENERAL;
  board[9] = PIECE.CHARIOT;
  const position = createPosition({ board });
  const drawingMove = { from: 9, to: 10 };
  const drawingPosition = play(position, drawingMove);
  assert.equal(drawingPosition.history.at(-1).gaveCheck, false);
  const repeatedKey = positionKey(drawingPosition.board, drawingPosition.turn);
  const currentKey = positionKey(board, 0);
  function uniqueKey(serial, turn) {
    const altered = board.slice();
    altered[20 + serial] = serial % 2 ? PIECE.ADVISOR : -PIECE.ADVISOR;
    return positionKey(altered, turn);
  }
  const history = [
    { key: repeatedKey, seat: null, gaveCheck: false },
    { key: uniqueKey(1, 0), seat: 1, gaveCheck: false },
    { key: uniqueKey(2, 1), seat: 0, gaveCheck: false },
    { key: uniqueKey(3, 0), seat: 1, gaveCheck: false },
    { key: repeatedKey, seat: 0, gaveCheck: false },
    { key: uniqueKey(4, 0), seat: 1, gaveCheck: false },
    { key: uniqueKey(5, 1), seat: 0, gaveCheck: false },
    { key: currentKey, seat: 1, gaveCheck: false },
  ];
  const repeated = createPosition({ board, history });
  assert.deepEqual(play(repeated, drawingMove).result, { winner: null, reason: '三次重复局面，判和' });
  const chosen = chooseMove(repeated, { level: 'expert', nodeLimit: 4000 });
  assert.notDeepEqual(chosen, drawingMove);
  assert.equal(play(repeated, chosen).result?.winner, 0);
});

test('120 consecutive non-captures draw, and JSON round-trip retains state', () => {
  const position = createPosition({ noCapturePly: 119 });
  const move = legalMoves(position)[0];
  const next = play(position, move);
  assert.deepEqual(next.result, { winner: null, reason: '六十回合无吃子，判和' });
  assert.equal(position.noCapturePly, 119);
  assert.deepEqual(JSON.parse(JSON.stringify(next)), next);
});

test('expert bot finds mate instead of taking a free soldier and respects a small budget', () => {
  const board = Array(90).fill(0);
  board[3] = -PIECE.GENERAL;
  board[9 * 9 + 4] = PIECE.GENERAL;
  board[2 * 9 + 4] = PIECE.CHARIOT;
  board[1 * 9 + 4] = PIECE.CHARIOT;
  board[2 * 9 + 5] = PIECE.HORSE;
  board[2 * 9] = -PIECE.SOLDIER;
  const position = createPosition({ board });
  const snapshot = JSON.stringify(position);
  const move = chooseMove(position, { level: 'expert', timeMs: 400, nodeLimit: 20000 });
  assert.equal(play(position, move).result?.reason, '将死', 'bot should prefer an immediate mate to the loose soldier');
  assert.notDeepEqual(move, { from: 22, to: 18 }, 'the loose soldier is deliberately left uncaptured');
  assert.equal(moveExists(position, move.from, move.to), true);
  assert.equal(JSON.stringify(position), snapshot, 'search must leave the position untouched');

  const fast = chooseMove(position, { level: 'normal', timeMs: 5, nodeLimit: 20 });
  assert.ok(fast);
  assert.equal(moveExists(position, fast.from, fast.to), true);
});

test('4000-node self-play avoids the former 53-ply repetition draw', () => {
  let position = createPosition();
  for (let ply = 0; ply < 53 && !position.result; ply += 1) {
    const move = chooseMove(position, { level: 'expert', nodeLimit: 4000, timeMs: 1450 });
    assert.ok(move, `bot returned a move at ply ${ply}`);
    assert.equal(moveExists(position, move.from, move.to), true);
    position = play(position, move);
  }
  assert.equal(position.ply, 53);
  assert.equal(position.result, null);
});

test('clock-limited opening search returns a legal move within its soft budget', () => {
  const position = createPosition();
  const started = Date.now();
  const move = chooseMove(position, { level: 'expert', timeMs: 50 });
  const elapsed = Date.now() - started;
  assert.ok(moveExists(position, move.from, move.to));
  assert.ok(elapsed < 500, `50ms budget took ${elapsed}ms`);
});

test('fixed-depth opening prefers developing a horse toward the center', () => {
  const position = createPosition();
  const move = chooseMove(position, { level: 'expert', nodeLimit: 4000 });
  assert.deepEqual(move, { from: 82, to: 65 });
  assert.equal(moveExists(position, move.from, move.to), true);
});
