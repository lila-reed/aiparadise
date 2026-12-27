import { AXES, SIZE, forbiddenReason, legalMoves, point } from "./gomoku.js";
import { MATE, searchBudget, transpositions } from "./search.js";

const CENTER = (SIZE * SIZE - 1) / 2;
const WIN = 1_000_000;
const OPEN_FOUR = 100_000;
const FOUR = 15_000;
const OPEN_THREE = 1_400;
const THREATS = new Int32Array(3 ** 8);
const WINDOWS = [31, 62, 124, 248, 496];
const LIMITS = {
  easy: { width: 6, depth: 2, forcing: 1 },
  normal: { width: 10, depth: 5, forcing: 4 },
  expert: { width: 10, depth: 12, forcing: 8 },
};

/** 把每个交点的四条九格线预编成三进制增量。边界与敌石等价。 */
const GEOMETRY = Array.from({ length: SIZE * SIZE }, (_, i) => {
  const changes = [];
  const borders = AXES.map(([dx, dy], axis) => {
    let mask = 0;
    let digit = 1;
    for (let step = -4; step <= 4; step++) {
      if (!step) continue;
      const p = point(i % SIZE + step * dx, Math.floor(i / SIZE) + step * dy);
      if (p < 0) mask += digit * 2;
      // 从邻点 p 回看当前落子，方向与扫描边界时相反。
      else changes.push({ p, offset: p * 4 + axis, digit: 3 ** 7 / digit, reverse: digit });
      digit *= 3;
    }
    return mask;
  });
  return { borders, changes, center: 14 - Math.abs(i % SIZE - 7) - Math.abs(Math.floor(i / SIZE) - 7) };
});

/** 五格滑窗只统计不同的成五点，避免把两个共用同一空位的冲四算成双杀。 */
function pattern(code) {
  if (THREATS[code]) return THREATS[code];
  let own = 16;
  let blocked = 0;
  let n = code;
  for (let i = 0; i < 9; i++) {
    if (i === 4) continue;
    if (n % 3 === 1) own |= 1 << i;
    else if (n % 3 === 2) blocked |= 1 << i;
    n = Math.floor(n / 3);
  }
  let wins = 0;
  let threes = 0;
  let lastHoles = 0;
  let live = 0;
  let score = 1;
  for (const mask of WINDOWS) {
    if (mask & blocked) continue;
    const holes = mask & ~own;
    if (!holes) return THREATS[code] = WIN;
    const rest = holes & (holes - 1);
    if (!rest) wins |= holes;
    else if (!(rest & (rest - 1))) {
      // 形如 XX..XX 的两个窗口共用相同的两个空位，不能延展出两处不同的胜点。
      if (holes !== lastHoles) live |= threes & holes;
      lastHoles = holes;
      threes |= holes;
      score += 80;
    } else if (!(rest & (rest - 1) & ((rest & (rest - 1)) - 1))) score += 14;
  }
  return THREATS[code] = wins ? (wins & (wins - 1) ? OPEN_FOUR : FOUR)
    : live ? OPEN_THREE + score : score;
}

/** 合并四个方向的杀型，区分四三、双四和含跳三的双活三。 */
function evaluate(lines, i) {
  let score = 0;
  let open = 0;
  let fours = 0;
  for (let j = i * 4; j < i * 4 + 4; j++) {
    const value = pattern(lines[j]);
    if (value === WIN) return WIN;
    score += value;
    if (value === OPEN_FOUR) fours += 2;
    else if (value === FOUR) fours++;
    else if (value >= OPEN_THREE) open++;
  }
  if (fours > 1) return OPEN_FOUR;
  if (fours && open) score += 26_000;
  else if (open > 1) score += 8_000;
  return score;
}

/** 搜索仅修改局部副本。每次落子与撤销只更新附近四条轴上的候选点。 */
function prepare(board) {
  const lines = [0, 1].map(() => Int32Array.from(GEOMETRY.flatMap(g => g.borders)));
  const scores = [new Int32Array(board.length).fill(4), new Int32Array(board.length).fill(4)];
  const stones = new Int8Array(board.length);
  const keys = [0n, 0n];
  const bits = board.map((_, i) => 1n << BigInt(i));
  function update(i, side, delta) {
    keys[side] ^= bits[i];
    stones[i] = delta === 1 ? 1 - 2 * side : 0;
    for (const { p, offset, digit } of GEOMETRY[i].changes) {
      lines[side][offset] += digit * delta;
      lines[1 - side][offset] += digit * delta * 2;
      if (stones[p]) continue;
      scores[0][p] = evaluate(lines[0], p);
      scores[1][p] = evaluate(lines[1], p);
    }
  }
  board.forEach((value, i) => { if (value) update(i, value > 0 ? 0 : 1, 1); });
  return { scores, stones, update, keys, lines };
}

/**
 * 敌方下一手即可做出活四或双四。除以冲四抢先外，只有占掉该点或封住与之
 * 共线的胜点才能化解。用单线增量验证封堵，避免误删跳三的远端防点。
 */
function defenses(target, enemyLines, mine, stones, counters) {
  const replies = counters.filter(i => mine[i] >= FOUR);
  if (mine[target] < FOUR) replies.push(target);
  for (const { p, offset, reverse } of GEOMETRY[target].changes) {
    if (stones[p] || mine[p] >= FOUR) continue;
    const line = target * 4 + offset % 4;
    if (pattern(enemyLines[line]) < FOUR) continue;
    enemyLines[line] += 2 * reverse;
    if (evaluate(enemyLines, target) < OPEN_FOUR) replies.push(p);
    enemyLines[line] -= 2 * reverse;
  }
  return replies;
}

/** 限宽主变例搜索。常规深度结束后延展冲四、活三防守和唯一应手。 */
export function chooseMove(position, options = {}) {
  if (position.result) return null;
  const { board, turn } = position;
  if (board.every(v => !v)) return { from: -1, to: CENTER };
  const rootLegalMoves = legalMoves(position);
  const firstLegal = rootLegalMoves[0]?.to;
  if (firstLegal === undefined) return null;
  const budget = searchBudget(options);
  const cache = transpositions();
  const { width, depth, forcing } = LIMITS[options.level] ?? LIMITS.expert;
  const { scores, stones, update, keys, lines } = prepare(board);
  const forbidden = Boolean(position.forbidden);
  function forbiddenAt(i, side) {
    if (!forbidden || side !== 0) return false;
    // 双活三、双四、长连均已达到双活三的棋形下限，普通候选免做递归检查。
    return scores[0][i] >= OPEN_THREE * 2 && Boolean(forbiddenReason(stones, i));
  }
  let answer = firstLegal;

  /** 动态收窄分支，活四前若对方能成五仍必须先守。 */
  function visit(side, left, ply, alpha, beta) {
    budget.tick();
    const mine = scores[side];
    const theirs = scores[1 - side];
    let first = -1;
    let second = -1;
    let offense = -1;
    let defense = -1;
    let losses = 0;
    let balance = 0;
    let candidates = [];
    for (let i = 0; i < stones.length; i++) {
      if (stones[i]) continue;
      const blocked = forbiddenAt(i, side);
      const a = blocked ? 0 : mine[i];
      const b = forbiddenAt(i, 1 - side) ? 0 : theirs[i];
      if (a >= WIN) {
        if (!ply) answer = i;
        return MATE - ply - 1;
      }
      if (b >= WIN) losses++;
      if (!blocked && a > offense) { offense = a; first = i; }
      if (b > defense) { defense = b; second = i; }
      balance += a - b;
      if (!blocked && (left > 0 ? a + b > 8 : a >= FOUR)) candidates.push(i);
    }
    if (first < 0) return ply + position.ply >= board.length ? 0 : -MATE + ply;
    if (losses && forbiddenAt(second, side)) {
      if (!ply) answer = first;
      return -MATE + ply + 2;
    }
    if (losses > 1) {
      if (!ply) answer = second;
      return -MATE + ply + 2;
    }
    if (!losses && offense >= OPEN_FOUR) {
      if (!ply) answer = first;
      return MATE - ply - 3;
    }
    const forced = losses === 1;
    const urgent = !forced && defense >= OPEN_FOUR;
    const key = left > 0 ? (keys[side] << BigInt(board.length)) | keys[1 - side] : null;
    const hit = key === null ? null : cache.probe(key, left, alpha, beta);
    if (hit?.score !== undefined) return hit.score;
    const initial = alpha;
    let result = -Infinity;
    let best;
    if (left <= 0) {
      const estimate = Math.trunc(balance / 8 + offense * 2 - defense);
      if (left <= -forcing || (!forced && !urgent && !candidates.length)) return estimate;
      if (!forced && !urgent) {
        result = estimate;
        if (result >= beta) return result;
        alpha = Math.max(alpha, result);
      }
    }
    if (forced) candidates.splice(0, candidates.length, second);
    else {
      if (urgent) {
        candidates = defenses(second, lines[1 - side], mine, stones, candidates).filter(i => !forbiddenAt(i, side));
        if (!candidates.length) {
          if (!ply) answer = first;
          return -MATE + ply + 4;
        }
      }
      const hint = ply ? hit?.move : answer;
      const rank = i => mine[i] * 11 + (forbiddenAt(i, 1 - side) ? 0 : theirs[i] * 10) + GEOMETRY[i].center;
      candidates.sort((a, b) => a === hint ? -1 : b === hint ? 1 : rank(b) - rank(a));
      if (!urgent) candidates.length = Math.min(candidates.length, ply ? width : width + 3);
    }
    for (const i of candidates) {
      update(i, side, 1);
      let value = best === undefined ? Infinity : -visit(1 - side, left - 1, ply + 1, -alpha - 1, -alpha);
      if (best === undefined || (value > alpha && value < beta)) {
        value = -visit(1 - side, left - 1, ply + 1, -beta, -alpha);
      }
      update(i, side, -1);
      if (value > result) { result = value; best = i; }
      alpha = Math.max(alpha, result);
      if (alpha >= beta || result >= MATE - ply - 3) break;
    }
    if (best === undefined && result === -Infinity) { best = first; result = 0; }
    if (!ply) answer = best;
    if (key !== null) cache.store(key, left, result, best, initial, beta);
    return result;
  }
  // 搜索限额极小时也不能遗漏显然的成五与封五。
  let rank = -Infinity;
  for (const { to: i } of rootLegalMoves) {
    const danger = forbiddenAt(i, 1 - turn) ? 0 : scores[1 - turn][i];
    const priority = scores[turn][i] === WIN ? 3 * WIN : danger === WIN ? 2 * WIN
      : scores[turn][i] * 1.1 + danger + GEOMETRY[i].center;
    if (priority > rank) { rank = priority; answer = i; }
  }
  const to = budget.deepen(answer, depth, left => ({
    score: visit(turn, left, 0, -Infinity, Infinity), move: answer,
  }));
  return { from: -1, to: forbidden && turn === 0 && forbiddenReason(board, to) ? firstLegal : to };
}
