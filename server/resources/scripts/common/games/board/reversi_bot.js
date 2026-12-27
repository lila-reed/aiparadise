import { BITS, FULL, bitboards, captureMask, firstBit, movesMask } from "./reversi.js";
import { MATE, searchBudget, transpositions } from "./search.js";

const CORNERS = 0x8100000000000081n;
const EDGES = 0xff818181818181ffn;
const SIDES = 0x7e7e7e7e7e7e7e7en;
const LEVELS = { easy: 2, normal: 6, expert: 24 };
const CORNER_LINES = [[0, 1, 8], [7, -1, 8], [56, 1, -8], [63, -1, -8]];
const SQUARES = [
   95, -24,  9,  4,  4,  9, -24,  95,
  -24, -44, -6, -4, -4, -6, -44, -24,
    9,  -6,  5,  1,  1,  5,  -6,   9,
    4,  -4,  1,  0,  0,  1,  -4,   4,
    4,  -4,  1,  0,  0,  1,  -4,   4,
    9,  -6,  5,  1,  1,  5,  -6,   9,
  -24, -44, -6, -4, -4, -6, -44, -24,
   95, -24,  9,  4,  4,  9, -24,  95,
];

/** 计算半个位盘的棋子数。 */
function pop32(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function count(bits) {
  return pop32(Number(bits & 0xffffffffn)) + pop32(Number(bits >> 32n));
}

/** 八邻域，用于计算前沿子和潜在行动力。 */
function around(bits) {
  const horizontal = ((bits & 0x7f7f7f7f7f7f7f7fn) << 1n) | ((bits & 0xfefefefefefefefen) >> 1n);
  return horizontal | ((bits | horizontal) << 8n) | ((bits | horizontal) >> 8n);
}

/** 角部未落时惩罚 X 位和 C 位，落定后沿边计算不可翻转的连续稳定子。 */
function cornerValue(own, other) {
  let score = 0;
  for (const [i, dx, dy] of CORNER_LINES) {
    if (!((own | other) & BITS[i])) {
      const x = BITS[i + dx + dy];
      const c = BITS[i + dx] | BITS[i + dy];
      score += (count(other & c) - count(own & c)) * 45;
      score += other & x ? 145 : own & x ? -145 : 0;
      continue;
    }
    const sign = own & BITS[i] ? 1 : -1;
    const color = sign > 0 ? own : other;
    score += sign * 520;
    for (const d of [dx, dy]) {
      for (let j = 1; j < 7 && (color & BITS[i + d * j]); j++) score += sign * 44;
    }
  }
  return score;
}

/** 中盘侧重压缩对手行动空间，残局逐步增加实子和奇偶权重。 */
function evaluate(own, other, legal, empty) {
  const open = FULL ^ (own | other);
  const frontier = around(open);
  const opponent = movesMask(other, own);
  const mobility = count(legal) - count(opponent);
  const potential = count(around(other) & open) - count(around(own) & open);
  const exposed = count(frontier & other) - count(frontier & own);
  const material = count(own) - count(other);
  return cornerValue(own, other)
    + mobility * (empty > 14 ? 31 : 19)
    + potential * 7 + exposed * 9
    + (count(own & EDGES & ~CORNERS) - count(other & EDGES & ~CORNERS)) * 5
    + material * (empty > 38 ? -2 : empty > 16 ? 1 : 9)
    + (empty < 16 ? (empty % 2 ? 24 : -24) : 0);
}

/** 在残局中优先进入由空格构成的奇数连通区。 */
function oddRegions(open) {
  let odd = 0n;
  while (open) {
    let area = open & -open;
    for (;;) {
      const horizontal = ((area & (SIDES | 0x0101010101010101n)) << 1n)
        | ((area & (SIDES | 0x8080808080808080n)) >> 1n);
      const next = area | ((horizontal | (area << 8n) | (area >> 8n)) & open);
      if (next === area) break;
      area = next;
    }
    if (count(area) % 2) odd |= area;
    open ^= area;
  }
  return odd;
}

/** 置换表和空窗搜索。停着翻转估值视角但不消耗落子深度。 */
export function chooseMove(position, options = {}) {
  if (position.result) return null;
  const [mine, theirs] = bitboards(position);
  const root = movesMask(mine, theirs);
  if (!root) return null;
  const budget = searchBudget(options);
  const cache = transpositions();
  const remaining = 64 - count(mine | theirs);
  const level = LEVELS[options.level] ?? LEVELS.expert;
  const maxDepth = Math.min(remaining, level);
  let principal = firstBit(root);

  /** 子数净胜分保留在终局分里，使完全搜索优先选择胜子更多的走法。 */
  function visit(own, other, legal, empty, depth, alpha, beta, passed) {
    budget.tick();
    if (!legal) {
      if (passed || !empty) {
        const margin = count(own) - count(other);
        return Math.sign(margin) * MATE + margin;
      }
      return -visit(other, own, movesMask(other, own), empty, depth, -beta, -alpha, true);
    }
    if (!depth) return evaluate(own, other, legal, empty);
    const key = (own << 64n) | other;
    const hit = cache.probe(key, depth, alpha, beta);
    if (hit.score !== undefined) return hit.score;
    const hint = empty === remaining ? principal : hit.move;
    const odd = empty <= 14 && empty > 2 ? oddRegions(FULL ^ (own | other)) : 0n;
    const moves = [];
    for (let mask = legal; mask; mask &= mask - 1n) {
      const to = firstBit(mask);
      const bit = BITS[to];
      const flips = captureMask(own, other, bit);
      const next = other ^ flips;
      const previous = own | flips | bit;
      const replies = movesMask(next, previous);
      const rank = to === hint ? 10_000 : SQUARES[to] + (odd & bit ? 47 : 0)
        - count(replies) * 8 - (replies & CORNERS ? 170 : 0);
      moves.push({ to, rank, next, previous, replies });
    }
    moves.sort((a, b) => b.rank - a.rank);
    const initial = alpha;
    let score = -Infinity;
    let best;
    for (const { to, next, previous, replies } of moves) {
      let value = best === undefined ? Infinity
        : -visit(next, previous, replies, empty - 1, depth - 1, -alpha - 1, -alpha, false);
      if (best === undefined || (value > alpha && value < beta)) {
        value = -visit(next, previous, replies, empty - 1, depth - 1, -beta, -alpha, false);
      }
      if (value > score) { score = value; best = to; }
      alpha = Math.max(alpha, score);
      if (alpha >= beta) break;
    }
    if (empty === remaining) principal = best;
    cache.store(key, depth, score, best, initial, beta);
    return score;
  }
  const to = budget.deepen(principal, maxDepth, depth => {
    const score = visit(mine, theirs, root, remaining, depth, -Infinity, Infinity, false);
    return { score, move: principal };
  });
  return { from: -1, to };
}
