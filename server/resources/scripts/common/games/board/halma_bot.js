import { CAMPS, HOLES, NEIGHBORS, WIDTH, legalMoves, play, pieceForSeat, oppositeCamp } from "./halma.js";
import { searchBudget, searchTurns } from "./search.js";

const LIMITS = { easy: [1, 6], normal: [3, 9], expert: [8, 13] };
const N = 10;
const ROW = Array.from({ length: WIDTH * 17 }, (_, i) => Math.floor(i / WIDTH));
const LATERAL = ROW.map((_, i) => Math.abs(i % WIDTH - 12));

/** 在六角网格中，直行和斜行都只占一步。对远落后于队伍的棋子施加额外代价。 */
function cost(i, target) {
  const from = axial(i);
  const to = axial(target);
  const dq = from.q - to.q;
  const dr = from.r - to.r;
  const d = Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
  return 36 * d + 2 * d * d;
}
function axial(index) {
  const q = (index % WIDTH - 12 - (ROW[index] - 8)) / 2;
  return { q, r: ROW[index] - 8 };
}
const COSTS = CAMPS.map((_, camp) => ROW.map((_, i) => CAMPS[oppositeCamp(camp)].map(goal => cost(i, goal))));
const NEAREST = COSTS.map(rows => rows.map(row => Math.min(...row)));

/**
 * 匈牙利算法求十子到十个不同目标的最小总代价。
 * 不把已入营的棋子钉死在原位，能发现腾出营口、再由后子补上的走法。
 */
function matching(pieces, costs) {
  const u = new Int32Array(N + 1);
  const v = new Int32Array(N + 1);
  const p = new Uint8Array(N + 1);
  const prev = new Uint8Array(N + 1);
  const min = new Int32Array(N + 1);
  for (let i = 1; i <= N; i++) {
    p[0] = i;
    let j = 0;
    let used = 0;
    min.fill(1_000_000);
    do {
      used |= 1 << j;
      const row = p[j];
      const scores = costs[pieces[row - 1]];
      let delta = Infinity;
      let next;
      for (let k = 1; k <= N; k++) {
        if (used & (1 << k)) continue;
        const value = scores[k - 1] - u[row] - v[k];
        if (value < min[k]) { min[k] = value; prev[k] = j; }
        if (min[k] < delta) { delta = min[k]; next = k; }
      }
      for (let k = 0; k <= N; k++) {
        if (used & (1 << k)) { u[p[k]] += delta; v[k] -= delta; }
        else min[k] -= delta;
      }
      j = next;
    } while (p[j]);
    do {
      const k = prev[j];
      p[j] = p[k];
      j = k;
    } while (j);
  }
  return -v[0];
}

/** 单方位置价值可以跨不同对手局面复用，跳板条件则要看全盘。 */
function evaluate(state, cache) {
  const { board, turn } = state;
  const pieces = [[], []];
  for (const i of HOLES) {
    if (board[i]) pieces[board[i] > 0 ? 0 : 1].push(i);
  }
  let score = 0;
  for (const side of [0, 1]) {
    const id = String.fromCharCode(side, ...pieces[side]);
    let value = cache.get(id);
    if (value === undefined) {
      value = -matching(pieces[side], COSTS[side]);
      for (const i of pieces[side]) {
        const y = side ? 16 - ROW[i] : ROW[i];
        if (y < 4) value += 40 + (3 - y) * 23;
        else value -= LATERAL[i] * 5;
        if (y > 12) value -= 20;
      }
      if (cache.size > 50_000) cache.clear();
      cache.set(id, value);
    }
    const sign = side === turn ? 1 : -1;
    score += sign * value;
    // 检查有价值的前进跳板，避免为了单子冲刺拆散整条接力线。
    for (const i of pieces[side]) {
      for (const via of NEIGHBORS[i]) {
        if (!board[via] || (side ? ROW[via] <= ROW[i] : ROW[via] >= ROW[i])) continue;
        const landing = via * 2 - i;
        if (NEIGHBORS[via].includes(landing) && !board[landing]) score += sign * 12;
      }
    }
  }
  return score;
}

/** 按推进距离、后排脱困、入营与让路排序，收官时保留更多营内调位。 */
function order(state, width) {
  const { turn, board } = state;
  const moves = legalMoves(state);
  const goal = CAMPS[1 - turn];
  const left = goal.filter(i => board[i] !== (turn ? -1 : 1)).length;
  if (left === 1) {
    const win = moves.find(m => !goal.includes(m.from) && goal.includes(m.to));
    if (win) return [win];
  }
  const rank = ({ from, to }) => {
    const advance = (ROW[from] - ROW[to]) * (turn ? -1 : 1);
    const rear = turn ? 16 - ROW[from] : ROW[from];
    return advance * (48 + rear * 2) + (LATERAL[from] - LATERAL[to]) * 9
      + (goal.includes(to) ? goal.includes(from) ? 28 : 96 : 0);
  };
  return moves.sort((a, b) => rank(b) - rank(a)).slice(0, left < 4 ? width * 2 : width);
}

/** 迭代加深选择性搜索，双方都按各自十个目标估价。 */
export function chooseMove(position, options = {}) {
  if ((position.playerCount ?? 2) > 2) return chooseMultiplayerMove(position, options);
  const [depth, width] = LIMITS[options.level] ?? LIMITS.expert;
  const cache = new Map();
  return searchTurns(position, options, {
    depth, play, key: state => state.history.at(-1),
    evaluate: state => evaluate(state, cache),
    moves: (state, ply) => order(state, ply ? width : width * 2),
  });
}

/** 多人局使用各方到自己目标营的匹配距离，优先推进自己并压低领先对手的机会。 */
function chooseMultiplayerMove(position, options) {
  const moves = legalMoves(position);
  if (!moves.length) return null;
  const seat = position.turn;
  const ownWinning = moves.find(move => isWinningMove(position, move, seat));
  if (ownWinning) return ownWinning;
  const level = options.level ?? "expert";
  const maxDepth = level === "easy" ? 1 : level === "normal" ? 2 : 3;
  const branchLimit = level === "easy" ? 6 : level === "normal" ? 8 : 10;
  const budget = searchBudget(options);
  // 不同分支往往只挪动一个玩家的棋子。各方分别缓存十子到目标孔的最优匹配。
  const cache = new Map();
  const rootMoves = orderMultiplayerMoves(position, moves, branchLimit * 2);
  const seats = position.camps.map((_, index) => index);
  const active = seats.filter(index => !position.resigned.includes(index));

  function evaluate(state) {
    if (state.result) {
      return seats.map(index => state.result.winner === null ? 0 : state.result.winner === index ? 1_000_000 : -1_000_000);
    }
    const values = seats.map(index => multiplayerPotential(state, index, cache));
    // Maxⁿ 各自最大化自己的分量。兼顾领先对手的进度，避免给下一家搭出入营捷径。
    return seats.map(index => values[index] - .35 * Math.max(...active.filter(i => i !== index).map(i => values[i])));
  }

  function search(state, depth) {
    budget.tick();
    if (depth <= 0 || state.result) return evaluate(state);
    const choices = orderMultiplayerMoves(state, legalMoves(state), branchLimit);
    let selected;
    for (const move of choices) {
      const vector = search(play(state, move), depth - 1);
      if (!selected || vector[state.turn] > selected[state.turn]) selected = vector;
    }
    return selected ?? evaluate(state);
  }

  return budget.deepen(rootMoves[0], maxDepth, depth => {
    let best;
    let score = -Infinity;
    for (const move of rootMoves) {
      const value = search(play(position, move), depth - 1)[seat];
      if (value > score) { best = move; score = value; }
    }
    return { move: best, score };
  });
}

function isWinningMove(position, move, seat) {
  const color = pieceForSeat(seat);
  const goal = CAMPS[oppositeCamp(position.camps[seat])];
  return goal.every(hole => (hole === move.to ? color : hole === move.from ? position.board[move.to] : position.board[hole]) === color);
}

/** 优先生成能直接获胜、推进距离长、或能补上营口的着法。 */
function orderMultiplayerMoves(position, moves, limit) {
  const camp = position.camps[position.turn];
  const targets = CAMPS[oppositeCamp(camp)];
  const nearest = NEAREST[camp];
  const rank = ({ from, to, path }) => nearest[from] - nearest[to]
    + (targets.includes(to) && !targets.includes(from) ? 45 : 0) + (path.length - 2) * 3;
  return moves.sort((a, b) => rank(b) - rank(a)).slice(0, limit);
}

function multiplayerPotential(position, seat, cache) {
  const color = pieceForSeat(seat);
  const pieces = HOLES.filter(hole => position.board[hole] === color);
  if (!pieces.length) return -100_000;
  const key = String.fromCharCode(seat, ...pieces);
  if (cache.has(key)) return cache.get(key);
  const camp = position.camps[seat];
  const target = CAMPS[oppositeCamp(camp)];
  const inTarget = pieces.filter(hole => target.includes(hole)).length;
  const value = inTarget * 37 - matching(pieces, COSTS[camp]);
  cache.set(key, value);
  return value;
}
