/** 双人棋 Bot 共用的预算和迭代加深。搜索状态仅在单次决策期间存在。 */
export const MATE = 10_000_000;
const STOP = Symbol("search budget");
const CACHE_LIMIT = 90_000;

/** 测试传入 nodeLimit 时只按节点计数，线上则按实际耗时中断。 */
export function searchBudget({ timeMs = 1200, nodeLimit } = {}) {
  const fixed = Number.isFinite(nodeLimit);
  const deadline = Date.now() + Math.max(1, timeMs);
  let count = 0;
  return {
    tick() {
      if (fixed ? ++count > nodeLimit : (++count & 63) === 0 && Date.now() >= deadline) throw STOP;
    },
    /** 第一层被打断时仍有合法的静态排序首选。 */
    deepen(first, maxDepth, visit) {
      let best = first;
      try {
        for (let depth = 1; depth <= maxDepth; depth++) {
          const { score, move, solved } = visit(depth);
          best = move ?? best;
          if (solved || Math.abs(score) > MATE / 2 || (!fixed && Date.now() >= deadline)) break;
        }
      } catch (error) {
        if (error !== STOP) throw error;
      }
      return best;
    },
  };
}

/**
 * 在可重复局面中复用有上下界的搜索结果。优先保留已搜索得更深的节点。
 * @returns {{ probe: Function, store: Function }} 查询和记录置换表。
 */
export function transpositions() {
  const table = new Map();
  return {
    probe(key, depth, alpha, beta) {
      const item = table.get(key);
      if (!item || item.depth < depth) return { move: item?.move };
      if (!item.bound || (item.bound < 0 ? item.score <= alpha : item.score >= beta)) return item;
      return { move: item.move };
    },
    store(key, depth, score, move, alpha, beta) {
      if (table.get(key)?.depth > depth || Math.abs(score) > MATE / 2) return;
      if (table.size >= CACHE_LIMIT) table.clear();
      table.set(key, { depth, score, move, bound: score <= alpha ? -1 : score >= beta ? 1 : 0 });
    },
  };
}

/**
 * 轮流走子的主变例搜索，走法排序、选择性扩展及局面估值由具体玩法提供。
 * @param {object} root 当前局面，不修改调用方数据。
 * @param {object} options 时间或节点预算。
 * @param {object} policy 玩法回调，估值相对当前行棋方。
 */
export function searchTurns(root, options, policy) {
  if (root.result) return null;
  const budget = searchBudget(options);
  const cache = transpositions();
  const first = policy.moves(root, 0)[0];
  if (!first) return null;
  let principal = first;
  /** 返回当前行棋方的分数，安静搜索只展开吃子等强制走法。 */
  function visit(state, depth, ply, alpha, beta) {
    budget.tick();
    if (state.result) {
      if (state.result.winner === null) return 0;
      return (state.result.winner === state.turn ? 1 : -1) * (MATE - ply);
    }
    const quiet = depth <= 0;
    const initial = alpha;
    let score = -Infinity;
    if (quiet) {
      score = policy.evaluate(state);
      if (!policy.noisy || depth <= -policy.extension || score >= beta) return score;
      alpha = Math.max(alpha, score);
    }
    const key = quiet ? null : policy.key(state);
    const hit = quiet ? null : cache.probe(key, depth, alpha, beta);
    if (hit?.score !== undefined) return hit.score;
    const moves = quiet ? policy.noisy(state) : policy.moves(state, ply);
    const hint = ply ? hit?.move : principal;
    if (hint) {
      const index = moves.findIndex(m => m.from === hint.from && m.to === hint.to);
      if (index > 0) moves.unshift(moves.splice(index, 1)[0]);
    }
    let best;
    for (const move of moves) {
      const child = policy.play(state, move);
      // 无着跳过时可能由同一方继续走，此时沿用原来的估值方向和窗口。
      let value;
      if (child.turn === state.turn) {
        value = visit(child, depth - 1, ply + 1, alpha, beta);
      } else {
        value = best ? -visit(child, depth - 1, ply + 1, -alpha - 1, -alpha) : Infinity;
        if (!best || (value > alpha && value < beta)) value = -visit(child, depth - 1, ply + 1, -beta, -alpha);
      }
      if (value > score) { score = value; best = move; }
      alpha = Math.max(alpha, score);
      if (alpha >= beta) break;
    }
    if (!quiet) cache.store(key, depth, score, best, initial, beta);
    if (!ply && best) principal = best;
    return score;
  }
  return budget.deepen(first, policy.depth, depth => ({
    score: visit(root, depth, 0, -Infinity, Infinity), move: principal,
  }));
}
