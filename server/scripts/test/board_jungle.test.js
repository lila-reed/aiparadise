import assert from 'node:assert/strict';
import test from 'node:test';
import { ANIMALS, DENS, RIVER, TRAPS, createPosition, legalMoves, play } from '../../resources/scripts/common/games/board/jungle.js';
import { chooseMove } from '../../resources/scripts/common/games/board/jungle_bot.js';

function position(board, turn = 0, extra = {}) {
  return { board, turn, ply: 0, result: null, history: ['custom-start'], ...extra };
}

function hasMove(state, from, to) {
  return legalMoves(state).some(move => move.from === from && move.to === to);
}

test('opening setup has both armies and fixed river, traps, and dens', () => {
  const state = createPosition();
  assert.equal(state.board.length, 63);
  assert.equal(RIVER.length, 12);
  assert.deepEqual(DENS, [59, 3]);
  assert.deepEqual(TRAPS, [[58, 60, 52], [2, 4, 10]]);
  assert.equal(state.board.filter(Boolean).length, 16);
  assert.equal(state.board[56], 7);
  assert.equal(state.board[62], 6);
  assert.equal(state.board[42], 1);
  assert.equal(state.board[6], -7);
  assert.ok(ANIMALS[8]);
});

test('rats may enter water, land and water cannot capture each other, and either rat blocks a tiger leap', () => {
  const riverRat = Array(63).fill(0);
  riverRat[15] = 1;
  assert.equal(hasMove(position(riverRat), 15, 22), true);

  const shore = Array(63).fill(0);
  shore[22] = 1;
  shore[15] = -1;
  assert.equal(hasMove(position(shore), 22, 15), false);

  for (const rat of [1, -1]) {
    const board = Array(63).fill(0);
    board[15] = 6;
    board[29] = rat;
    assert.equal(hasMove(position(board), 15, 43), false, `rat ${rat} must stop the lion/tiger jump`);
  }
  const openRiver = Array(63).fill(0);
  openRiver[15] = 6;
  assert.equal(hasMove(position(openRiver), 15, 43), true);
  const openLionRiver = Array(63).fill(0);
  openLionRiver[16] = 7;
  assert.equal(hasMove(position(openLionRiver), 16, 44), true);
  const blockedBlueJump = Array(63).fill(0);
  blockedBlueJump[43] = -6;
  blockedBlueJump[29] = 1;
  assert.equal(hasMove(position(blockedBlueJump, 1), 43, 15), false);
});

test('rat and elephant have the land exception, and traps remove rank defense', () => {
  const ratCanEatElephant = Array(63).fill(0);
  ratCanEatElephant[49] = 1;
  ratCanEatElephant[56] = -8;
  assert.equal(hasMove(position(ratCanEatElephant), 49, 56), true);
  assert.equal(hasMove(position(ratCanEatElephant, 1), 56, 49), false);

  const trap = Array(63).fill(0);
  trap[51] = 2;
  trap[52] = -7;
  assert.equal(hasMove(position(trap), 51, 52), true, 'cat can take a lion trapped in its own trap');

  const blueTrap = Array(63).fill(0);
  blueTrap[17] = -1;
  blueTrap[10] = 7;
  assert.equal(hasMove(position(blueTrap, 1), 17, 10), true, 'blue rat can take a trapped red lion');
});

test('own den is forbidden, entering the enemy den wins, and removing the final enemy wins', () => {
  const ownDen = Array(63).fill(0);
  ownDen[58] = 2;
  assert.equal(hasMove(position(ownDen), 58, DENS[0]), false);

  const raiderBoard = Array(63).fill(0);
  raiderBoard[10] = 2;
  raiderBoard[56] = -1;
  const raider = position(raiderBoard);
  assert.equal(hasMove(raider, 10, DENS[1]), true);
  const beforeRaid = JSON.stringify(raider);
  const entered = play(raider, { from: 10, to: DENS[1] });
  assert.deepEqual(entered.result, { winner: 0, reason: '攻入对方兽穴' });
  assert.equal(JSON.stringify(raider), beforeRaid);

  const lastEnemyBoard = Array(63).fill(0);
  lastEnemyBoard[51] = 2;
  lastEnemyBoard[52] = -7;
  assert.deepEqual(play(position(lastEnemyBoard), { from: 51, to: 52 }).result,
    { winner: 0, reason: '吃掉全部敌子' });

  const cageBoard = Array(63).fill(0);
  cageBoard[2] = 6;
  cageBoard[7] = 6;
  cageBoard[0] = -1;
  const caged = play(position(cageBoard), { from: 2, to: 1 });
  assert.deepEqual(caged.result, { winner: 0, reason: '对方无棋可走' });
});

test('threefold repetition and one hundred quiet moves draw', () => {
  const board = Array(63).fill(0);
  board[28] = 1;
  board[34] = -1;
  let state = position(board);
  const cycle = [[28, 21], [34, 27], [21, 28], [27, 34]];
  for (let round = 0; round < 3; round += 1) {
    for (const [from, to] of cycle) state = play(state, { from, to });
  }
  assert.deepEqual(state.result, { winner: null, reason: '同一局面出现三次' });

  const quietBoard = Array(63).fill(0);
  quietBoard[28] = 1;
  quietBoard[34] = -1;
  const quiet = position(quietBoard, 0, { history: Array.from({ length: 100 }, (_, index) => `prior-${index}`) });
  assert.deepEqual(play(quiet, { from: 28, to: 21 }).result,
    { winner: null, reason: '连续 100 手无吃子' });
});

test('bot chooses an immediate den win and rescues a rat threatened in the enemy trap', () => {
  const denBoard = Array(63).fill(0);
  denBoard[10] = 2;
  denBoard[56] = -1;
  const denPosition = position(denBoard);
  const denSnapshot = JSON.stringify(denPosition);
  const denMove = chooseMove(denPosition, { level: 'expert', nodeLimit: 40 });
  assert.deepEqual(denMove, { from: 10, to: DENS[1] });
  assert.equal(JSON.stringify(denPosition), denSnapshot);

  const rescueBoard = Array(63).fill(0);
  rescueBoard[10] = 1;
  rescueBoard[11] = -2;
  rescueBoard[3] = -3;
  const rescuePosition = position(rescueBoard);
  const rescueMove = chooseMove(rescuePosition, { level: 'normal', nodeLimit: 100 });
  assert.equal(rescueMove?.from, 10);
  assert.ok([9, 17].includes(rescueMove?.to), 'rat should leave the enemy trap before the adjacent cat takes it');
  assert.equal(hasMove(rescuePosition, rescueMove.from, rescueMove.to), true);
});
