import assert from 'node:assert/strict';
import test from 'node:test';
import { SIZE, createPosition, forbiddenReason, legalMoves, play, point } from '../../resources/scripts/common/games/board/gomoku.js';
import { chooseMove } from '../../resources/scripts/common/games/board/gomoku_bot.js';

function positionWith(stones, turn = 0, ply = stones.length) {
  const position = createPosition();
  for (const [x, y, seat] of stones) position.board[point(x, y)] = seat === 0 ? 1 : -1;
  position.turn = turn;
  position.ply = ply;
  return position;
}

function moveTo(move) { return [move.to % SIZE, Math.floor(move.to / SIZE)]; }

test('空盘开局、行边界坐标和唯一合法落点表示', () => {
  const position = createPosition();
  assert.equal(position.board.length, 225);
  assert.equal(position.turn, 0);
  assert.equal(position.ply, 0);
  assert.equal(position.result, null);
  assert.equal(point(0, 0), 0);
  assert.equal(point(14, 14), 224);
  assert.equal(point(-1, 0), -1);
  assert.equal(point(15, 14), -1);
  assert.equal(point(0, -1), -1);
  assert.equal(point(0, 15), -1);
  const moves = legalMoves(position);
  assert.equal(moves.length, 225);
  assert.deepEqual(moves[0], { from: -1, to: 0 });
  assert.deepEqual(moves.at(-1), { from: -1, to: 224 });
});

test('横、竖、正斜线和反斜线连五都判胜，越界不会回绕', () => {
  const cases = [
    { name: '横线', stones: [[2, 7], [3, 7], [4, 7], [5, 7]], last: [6, 7] },
    { name: '竖线', stones: [[8, 2], [8, 3], [8, 4], [8, 5]], last: [8, 6] },
    { name: '正斜线', stones: [[2, 2], [3, 3], [4, 4], [5, 5]], last: [6, 6] },
    { name: '反斜线', stones: [[2, 8], [3, 7], [4, 6], [5, 5]], last: [6, 4] },
    { name: '左边界横线', stones: [[0, 0], [1, 0], [2, 0], [3, 0]], last: [4, 0] },
  ];
  for (const { name, stones, last } of cases) {
    const position = positionWith(stones.map(([x, y]) => [x, y, 0]));
    const before = JSON.stringify(position);
    const next = play(position, { from: -1, to: point(...last) });
    assert.deepEqual(next.result, { winner: 0, reason: '连成五子' }, name);
    assert.equal(next.line.length, 5, name);
    assert.equal(next.board[point(...last)], 1, name);
    assert.equal(JSON.stringify(position), before, `${name} 不得改写输入`);
  }
});

test('长连照常获胜并返回完整连线，最后一格填满棋盘则判和', () => {
  const overline = positionWith([[2, 7, 0], [3, 7, 0], [4, 7, 0], [5, 7, 0], [6, 7, 0]]);
  const won = play(overline, { from: -1, to: point(7, 7) });
  assert.deepEqual(won.result, { winner: 0, reason: '连成五子' });
  assert.equal(won.line.length, 6);
  assert.deepEqual(won.line, [point(2, 7), point(3, 7), point(4, 7), point(5, 7), point(6, 7), point(7, 7)]);

  const fullBoard = createPosition();
  for (let y = 0; y < SIZE; y++) {
    // 模 5 的条纹在横、竖及两条斜线上每五格都经过全部余数。
    for (let x = 0; x < SIZE; x++) fullBoard.board[point(x, y)] = (x + 2 * y) % 5 < 2 ? 1 : -1;
  }
  fullBoard.board[point(7, 7)] = 0;
  fullBoard.turn = 0;
  fullBoard.ply = SIZE * SIZE - 1;
  assert.equal(legalMoves(fullBoard).length, 1);
  const draw = play(fullBoard, { from: -1, to: point(7, 7) });
  assert.deepEqual(draw.result, { winner: null, reason: '棋盘已满' });
  assert.equal(legalMoves(draw).length, 0);
  assert.equal(JSON.parse(JSON.stringify(draw)).board.length, 225);
});

test('Bot 开局取中心，能成五、封对手成五、补跳四并抢双活三', () => {
  const opening = chooseMove(createPosition(), { level: 'expert', nodeLimit: 1 });
  assert.deepEqual(opening, { from: -1, to: point(7, 7) });

  const winning = positionWith([[3, 7, 0], [4, 7, 0], [5, 7, 0], [6, 7, 0]]);
  const winMove = chooseMove(winning, { level: 'expert', nodeLimit: 1 });
  assert.deepEqual(moveTo(winMove), [2, 7], '稳定选择左端立即成五');

  const blocking = positionWith([[3, 7, 1], [4, 7, 1], [5, 7, 1], [6, 7, 1]]);
  const blockMove = chooseMove(blocking, { level: 'expert', nodeLimit: 1 });
  assert.deepEqual(moveTo(blockMove), [2, 7], '应先封住对手的直接胜点');

  const jumpFour = positionWith([[3, 7, 0], [4, 7, 0], [6, 7, 0]]);
  assert.deepEqual(moveTo(chooseMove(jumpFour, { level: 'expert', nodeLimit: 2000 })), [5, 7]);

  const doubleThreat = positionWith([[6, 7, 0], [8, 7, 0], [7, 6, 0], [7, 8, 0]]);
  assert.deepEqual(moveTo(chooseMove(doubleThreat, { level: 'expert', nodeLimit: 2000 })), [7, 7]);
});

test('遇到双向跳三要封住交点，有连续冲四胜法则先抢攻', () => {
  const cross = positionWith([
    [3, 2, 0], [3, 4, 0], [2, 3, 0], [4, 3, 0], [11, 12, 0], [9, 3, 0],
    [5, 7, 1], [6, 7, 1], [8, 7, 1], [7, 5, 1], [7, 6, 1], [7, 8, 1],
  ]);
  const options = { level: 'expert', nodeLimit: 3000 };
  assert.deepEqual(moveTo(chooseMove(cross, options)), [7, 7]);
  const counter = positionWith([
    [3, 7, 0], [4, 7, 0], [5, 7, 0], [6, 5, 0], [6, 6, 0], [8, 11, 0],
    [2, 7, 1], [9, 7, 1], [10, 7, 1], [12, 7, 1], [11, 6, 1], [11, 8, 1],
  ]);
  const attack = chooseMove(counter, options);
  assert.deepEqual(moveTo(attack), [6, 7]);
  const defended = play(play(counter, attack), { from: -1, to: point(7, 7) });
  const fork = play(defended, chooseMove(defended, options));
  const victories = legalMoves(fork).filter(m => play({ ...fork, turn: 0 }, m).result?.winner === 0);
  assert.equal(victories.length, 2);
});

test('靠边成五与小预算 Bot 调用返回合法动作且不污染状态', () => {
  const nearEdge = positionWith([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]]);
  const edgeBefore = JSON.stringify(nearEdge);
  assert.deepEqual(chooseMove(nearEdge, { level: 'normal', nodeLimit: 1 }), { from: -1, to: point(4, 0) });
  assert.equal(JSON.stringify(nearEdge), edgeBefore);

  const tactical = positionWith([[4, 5, 0], [5, 5, 1], [6, 5, 0]]);
  const before = JSON.stringify(tactical);
  const started = performance.now();
  const move = chooseMove(tactical, { level: 'expert', timeMs: 5, nodeLimit: 10 });
  const elapsed = performance.now() - started;
  assert.ok(legalMoves(tactical).some(candidate => candidate.to === move.to));
  assert.ok(elapsed < 700, `Bot 预算调用耗时 ${elapsed.toFixed(1)} ms`);
  assert.equal(JSON.stringify(tactical), before);

  const terminal = play(positionWith([[3, 7, 0], [4, 7, 0], [5, 7, 0], [6, 7, 0]]), { from: -1, to: point(7, 7) });
  assert.equal(chooseMove(terminal), null);
});

test('禁手配置、长连、双四、双三、真三递归与恰好五优先', () => {
  const defaults = createPosition();
  assert.deepEqual([defaults.forbidden, defaults.warnThree, defaults.warnFour], [false, true, true]);
  assert.deepEqual(defaults.warnings, []);

  const longline = positionWith([[5, 7, 0], [6, 7, 0], [8, 7, 0], [9, 7, 0], [10, 7, 0]]);
  assert.equal(forbiddenReason(longline.board, point(7, 7)), '长连');
  const doubleFour = positionWith([[5, 7, 0], [6, 7, 0], [8, 7, 0], [7, 5, 0], [7, 6, 0], [7, 8, 0]]);
  assert.equal(forbiddenReason(doubleFour.board, point(7, 7)), '双四');
  const doubleThree = positionWith([[6, 7, 0], [8, 7, 0], [7, 6, 0], [7, 8, 0]]);
  assert.equal(forbiddenReason(doubleThree.board, point(7, 7)), '双三');

  const exactFiveWins = positionWith([
    [3, 7, 0], [4, 7, 0], [5, 7, 0], [6, 7, 0],
    [6, 6, 0], [8, 6, 0], [7, 5, 0], [7, 6, 0], [7, 8, 0],
  ]);
  assert.equal(forbiddenReason(exactFiveWins.board, point(7, 7)), '');
  const rules = createPosition({ forbidden: true });
  Object.assign(rules, doubleThree);
  rules.forbidden = true;
  assert.equal(legalMoves(rules).some(move => move.to === point(7, 7)), false);
  assert.equal(play(rules, { to: point(7, 7) }), rules, '禁手不能落子');
  const tactical = { ...rules, turn: 0, result: null };
  const botMove = chooseMove(tactical, { level: 'expert', nodeLimit: 1 });
  assert.notEqual(botMove.to, point(7, 7), 'Bot 不应选择禁手点');
});

test('三连和四连提示独立开关，成胜后不再报告提示', () => {
  const position = positionWith([[5, 7, 0], [6, 7, 0]]);
  position.warnThree = true;
  position.warnFour = false;
  const three = play(position, { to: point(7, 7) });
  assert.deepEqual(three.warnings, [{ length: 3, line: [point(5, 7), point(6, 7), point(7, 7)] }]);

  const fourPosition = positionWith([[4, 7, 0], [5, 7, 0], [6, 7, 0]]);
  fourPosition.warnThree = false;
  fourPosition.warnFour = true;
  const four = play(fourPosition, { to: point(7, 7) });
  assert.deepEqual(four.warnings, [{ length: 4, line: [point(4, 7), point(5, 7), point(6, 7), point(7, 7)] }]);
  const win = play(positionWith([[3, 7, 0], [4, 7, 0], [5, 7, 0], [6, 7, 0]]), { to: point(7, 7) });
  assert.deepEqual(win.warnings, []);
});

test('封口或两端延伸均属禁手的三不计入双三，白方可成双三和长连', () => {
  const cross = [[6, 7, 0], [8, 7, 0], [7, 6, 0], [7, 8, 0]];
  const center = point(7, 7);
  assert.equal(forbiddenReason(positionWith([...cross, [7, 5, 1]]).board, center), '');
  const fake = positionWith([...cross, ...[5, 9].flatMap(y => [4, 5, 6, 8, 9].map(x => [x, y, 0]))]);
  const original = fake.board.slice();
  assert.equal(forbiddenReason(fake.board, center), '');
  assert.deepEqual(fake.board, original);
  const white = positionWith(cross.map(([x, y]) => [x, y, 1]), 1);
  white.forbidden = true;
  assert.equal(play(white, { to: center }).warnings.length, 2);
  const long = positionWith([4, 5, 6, 8, 9].map(x => [x, 7, 1]), 1);
  long.forbidden = true;
  assert.equal(play(long, { to: center }).result.winner, 1);
});

test('同一直线的两个冲四分别计数，活四的两个端点只算一个四', () => {
  const line = xs => positionWith(xs.map(x => [x, 7, 0])).board;
  assert.equal(forbiddenReason(line([3, 5, 6, 9]), point(7, 7)), '双四');
  assert.equal(forbiddenReason(line([5, 6, 8]), point(7, 7)), '');
});
