/** 黑白棋。位 i 与棋盘位置 i 一致，位棋盘只在计算期间存在。 */
export const FULL = (1n << 64n) - 1n;
export const BITS = Array.from({ length: 64 }, (_, i) => 1n << BigInt(i));
const INTERIOR = 0x7e7e7e7e7e7e7e7en;
const DIRECTIONS = [1n, -1n, 7n, -7n, 8n, -8n, 9n, -9n];

/** 开局四枚棋子，左上与右下为白，黑先。 */
export function createPosition() {
  const board = Array(64).fill(0);
  board[27] = board[36] = -1;
  board[28] = board[35] = 1;
  return { board, turn: 0, ply: 0, passed: null, result: null };
}

/** 将对局转换为相对行棋方的两张位图。 */
export function bitboards({ board, turn }) {
  const masks = [0n, 0n];
  board.forEach((v, i) => { if (v) masks[v > 0 ? 0 : 1] |= BITS[i]; });
  return [masks[turn], masks[1 - turn]];
}

/** 从本方棋子沿八个方向延伸敌子链，截去跨列回绕。 */
export function movesMask(own, other) {
  let moves = 0n;
  const middle = other & INTERIOR;
  for (const d of DIRECTIONS) {
    const valid = d === 8n || d === -8n ? other : middle;
    let run = (own << d) & valid;
    run |= (run << d) & valid;
    const pair = valid & (valid << d);
    run |= (run << (2n * d)) & pair;
    run |= (run << (2n * d)) & pair;
    moves |= run << d;
  }
  return moves & (FULL ^ (own | other));
}

/** 返回一手要翻转的所有敌子，方向之间互不影响。 */
export function captureMask(own, other, bit) {
  let flips = 0n;
  const middle = other & INTERIOR;
  for (const d of DIRECTIONS) {
    const valid = d === 8n || d === -8n ? other : middle;
    let next = bit << d;
    let run = 0n;
    while (next & valid) { run |= next; next <<= d; }
    if (next & own) flips |= run;
  }
  return flips;
}

/** 读取最低位编号，低半部为空时读取高半部。 */
export function firstBit(mask) {
  const low = Number(mask & 0xffffffffn);
  return low ? 31 - Math.clz32(low & -low) : 63 - Math.clz32(Number((mask & -mask) >> 32n));
}

/** 将位图还原成可序列化的棋盘位置。 */
function indices(mask) {
  const cells = [];
  for (; mask; mask &= mask - 1n) cells.push(firstBit(mask));
  return cells;
}

/** 只允许至少能夹住一个敌子的落点。 */
export function legalMoves(position) {
  if (position.result) return [];
  return indices(movesMask(...bitboards(position))).map(to => ({ from: -1, to }));
}

/** 对手无路时自动让行，双方都无路才按盘上子数结算。 */
export function play(position, { to }) {
  const board = position.board.slice();
  const [own, other] = bitboards(position);
  const flips = captureMask(own, other, BITS[to]);
  const ours = own | flips | BITS[to];
  const theirs = other ^ flips;
  const flipped = indices(flips);
  const color = position.turn ? -1 : 1;
  board[to] = color;
  for (const cell of flipped) board[cell] = color;
  let turn = 1 - position.turn;
  let passed = null;
  let result = null;
  if (!movesMask(theirs, ours)) {
    if (movesMask(ours, theirs)) { passed = turn; turn = position.turn; }
    else {
      const difference = board.reduce((sum, v) => sum + v, 0);
      result = { winner: difference > 0 ? 0 : difference < 0 ? 1 : null, reason: "双方均无合法落点，按子数结算" };
    }
  }
  return { board, turn, ply: position.ply + 1, result, passed, flipped };
}
