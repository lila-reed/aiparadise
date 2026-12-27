/** 五子棋规则。坐标为从左上角开始按行编号的交叉点。 */
export const SIZE = 15;
export const AXES = [[1, 0], [0, 1], [1, 1], [1, -1]];
const WIN_LENGTH = 5;

/** 创建空盘。黑先，禁手与提示开关随棋局保存。 */
export function createPosition({ forbidden = false, warnThree = true, warnFour = true } = {}) {
  return {
    board: Array(SIZE * SIZE).fill(0), turn: 0, ply: 0, result: null, line: [],
    forbidden: Boolean(forbidden), warnThree: Boolean(warnThree), warnFour: Boolean(warnFour), warnings: [],
  };
}

/** 返回棋盘内的交点编号。 */
export function point(x, y) {
  return x < 0 || y < 0 || x >= SIZE || y >= SIZE ? -1 : y * SIZE + x;
}

function run(board, to, axis, color = board[to]) {
  const [dx, dy] = axis;
  const x = to % SIZE;
  const y = Math.floor(to / SIZE);
  const line = [to];
  for (const sign of [-1, 1]) {
    let step = sign;
    while (true) {
      const p = point(x + step * dx, y + step * dy);
      if (p < 0 || board[p] !== color) break;
      if (sign < 0) line.unshift(p); else line.push(p);
      step += sign;
    }
  }
  return line;
}

/** 返回落点形成的最长连续线，恰好五或以上都可触发胜利。 */
function winningLine(board, to, exact) {
  let longest = [];
  for (const axis of AXES) {
    const line = run(board, to, axis);
    if ((exact ? line.length === WIN_LENGTH : line.length >= WIN_LENGTH) && line.length > longest.length) longest = line;
  }
  return longest;
}

function hypothetical(board, to, color) {
  const next = board.slice();
  next[to] = color;
  return next;
}

/** 每轴围绕待下点缓存前后各五格。边界 -1 既不是空格也不是黑子。 */
const RAYS = Array.from({ length: SIZE * SIZE }, (_, i) => AXES.map(([dx, dy]) =>
  Array.from({ length: 11 }, (_, j) => point(i % SIZE + dx * (j - 5), Math.floor(i / SIZE) + dy * (j - 5)))));

/**
 * 在已经放上黑子的局面判禁。递归只验证能延伸成直四的候选，每层至少多一颗子。
 * 延伸点若本身成五，不能作为活三的证明。
 */
function inspect(board, to) {
  let overline = false;
  const rays = RAYS[to];
  for (const ray of rays) {
    let left = 5;
    let right = 5;
    while (left > 0 && board[ray[left - 1]] === 1) left--;
    while (right < 10 && board[ray[right + 1]] === 1) right++;
    if (right - left === 4) return "成五";
    if (right - left >= 5) overline = true;
  }
  if (overline) return "长连";

  let fours = 0;
  const threes = [];
  for (const ray of rays) {
    // 同一组连续四子会出现在两个五格窗口里，只算一个四。跳四按子位去重。
    let prior = -1;
    for (let start = 1; start <= 5; start++) {
      if (board[ray[start - 1]] === 1 || board[ray[start + 5]] === 1) continue;
      let mask = 0, count = 0;
      for (let k = start; k < start + 5; k++) {
        const value = board[ray[k]];
        if (value === 1) { mask |= 1 << k; count++; }
        else if (value !== 0) { count = -1; break; }
      }
      if (count === 4 && mask !== prior) {
        prior = mask;
        if (++fours >= 2) return "双四";
      }
    }
    // 直四两端都须能恰好成五，故还要检查端点外的黑子。
    let last;
    for (let start = 2; start <= 5; start++) {
      if (board[ray[start - 1]] !== 0 || board[ray[start + 4]] !== 0
        || board[ray[start - 2]] === 1 || board[ray[start + 5]] === 1) continue;
      let mask = 0, hole = -1;
      for (let k = start; k < start + 4; k++) {
        if (board[ray[k]] === 1) mask |= 1 << k;
        else if (board[ray[k]] === 0 && hole < 0) hole = ray[k];
        else { hole = -1; break; }
      }
      if (hole < 0) continue;
      if (last?.mask !== mask) {
        last = { mask, extensions: [] };
        threes.push(last);
      }
      last.extensions.push(hole);
    }
  }
  if (threes.length < 2) return "";
  let live = 0;
  for (const { extensions } of threes) {
    for (const hole of extensions) {
      board[hole] = 1;
      const blocked = inspect(board, hole);
      board[hole] = 0;
      if (!blocked) {
        if (++live === 2) return "双三";
        break;
      }
    }
  }
  return "";
}

/** 黑方有禁手模式，恰好五连优先于其他方向的禁形。 */
export function forbiddenReason(board, to) {
  if (board[to] !== 0) return "";
  const reason = inspect(hypothetical(board, to, 1), to);
  return reason === "成五" ? "" : reason;
}

/** 当前局面的合法落点。黑方禁手点会被排除。 */
export function legalMoves({ board, result, turn = 0, forbidden = false }) {
  const moves = [];
  if (!result) board.forEach((stone, to) => {
    if (!stone && !(forbidden && turn === 0 && forbiddenReason(board, to))) moves.push({ from: -1, to });
  });
  return moves;
}

function moveWarnings(board, to, color, position) {
  const warnings = [];
  for (const axis of AXES) {
    const line = run(board, to, axis, color);
    if (line.length === 3 && position.warnThree) warnings.push({ length: 3, line });
    if (line.length === 4 && position.warnFour) warnings.push({ length: 4, line });
  }
  return warnings;
}

/** 落下一枚合法棋子。禁手或无效落点不改变局面。 */
export function play(position, { to }) {
  const { board, turn, ply } = position;
  if (position.result || !Number.isInteger(to) || to < 0 || to >= board.length || board[to]) return position;
  const color = turn ? -1 : 1;
  if (position.forbidden && turn === 0 && forbiddenReason(board, to)) return position;
  const nextBoard = hypothetical(board, to, color);
  const line = winningLine(nextBoard, to, position.forbidden && turn === 0);
  const result = line.length ? { winner: turn, reason: "连成五子" }
    : ply + 1 === board.length ? { winner: null, reason: "棋盘已满" }
    : position.forbidden && turn === 1 && !nextBoard.some((v, i) => !v && !forbiddenReason(nextBoard, i))
      ? { winner: 1, reason: "黑方无合法落点" } : null;
  return {
    ...position, board: nextBoard, line, result, turn: 1 - turn, ply: ply + 1,
    warnings: result ? [] : moveWarnings(nextBoard, to, color, position),
  };
}
