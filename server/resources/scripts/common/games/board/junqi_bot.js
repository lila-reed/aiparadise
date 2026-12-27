import {
  CAMPS, PIECE_COUNTS, JUNQI_RULES, legalMoves, playGenerated, publicPosition, positionKey, resolveBattle,
} from "./junqi.js";
import { MATE, searchBudget, transpositions } from "./search.js";

const { unknown: COVERED, columns: WIDTH, rows: HEIGHT } = JUNQI_RULES;
const VALUES = [0, 20_000, 156, 198, 165, 50, 73, 91, 121, 155, 215, 296, 397, 610];
const CAMP = new Set(CAMPS);
const FLAG = 1;
const MINE = 2;
const BOMB = 3;
const ENGINEER = 4;
const PROFILES = {
  easy: { depth: 1, flips: 1, width: 6 },
  normal: { depth: 3, flips: 2, width: 11 },
  expert: { depth: 9, flips: 4, width: 19 },
};

/** 空路上到目标需要几步。工兵可拐弯，实际占道情况仍由每层合法走法判断。 */
function distances(type) {
  const board = Array(WIDTH * HEIGHT).fill(0);
  const nodes = board.map((_, i) => {
    board[i] = type;
    const adjacent = legalMoves({ board, turn: 0 }, false).map(m => m.to);
    board[i] = 0;
    return adjacent;
  });
  return nodes.map((_, from) => {
    const steps = new Uint8Array(board.length).fill(99);
    const queue = [from];
    steps[from] = 0;
    for (let i = 0; i < queue.length; i++) {
      for (const to of nodes[queue[i]]) {
        if (steps[to] !== 99) continue;
        steps[to] = steps[queue[i]] + 1;
        queue.push(to);
      }
    }
    return steps;
  });
}

const ORDINARY = distances(BOMB);
const RAILWAY = distances(ENGINEER);

/** 不了解暗子的排列。按已翻出的种类和标准数量还原每个未知格的边缘分布。 */
function remainingOutcomes(position) {
  const outcomes = [];
  let total = 0;
  for (let side = 0; side < 2; side++) {
    for (let type = 1; type < PIECE_COUNTS.length; type++) {
      const count = PIECE_COUNTS[type] - position.revealedCounts[side][type];
      if (count <= 0) continue;
      outcomes.push({ piece: side ? -type : type, count });
      total += count;
    }
  }
  return { outcomes, total };
}

/** 同归于尽时要看交换价值，排掉最后一雷会直接打开夺旗路线。 */
function gain(state, { from, to }) {
  const a = Math.abs(state.board[from]);
  const d = Math.abs(state.board[to]);
  if (!d) return 0;
  if (d === FLAG) return MATE;
  const battle = resolveBattle(a, d);
  const bonus = d === MINE && !battle.defenderSurvives && state.casualties[1 - state.turn][MINE] === 2 ? 175 : 0;
  return (battle.defenderSurvives ? 0 : VALUES[d]) - (battle.attackerSurvives ? 0 : VALUES[a]) + bonus;
}

/** 估算最急迫的威胁，防止多个攻击者重复计算同一目标。 */
function threat(state, moves) {
  let first = 0, second = 0, bestTarget = -1;
  for (const move of moves) {
    if (!state.board[move.to]) continue;
    const profit = gain(state, move);
    if (profit > first) {
      if (move.to !== bestTarget) second = first;
      first = profit;
      bestTarget = move.to;
    } else if (move.to !== bestTarget) second = Math.max(profit, second);
  }
  return first >= MATE ? MATE / 3 : first + .16 * second;
}

/** 只以战损衡量兵力差，翻开己方大子不会凭空增加总兵力。 */
function standing(state, side) {
  const casualties = state.casualties[side];
  const enemy = state.casualties[1 - side];
  let score = 0;
  for (let type = 1; type < PIECE_COUNTS.length; type++) score -= casualties[type] * VALUES[type];
  const blocked = enemy[MINE] < PIECE_COUNTS[MINE];
  const tools = PIECE_COUNTS[ENGINEER] - casualties[ENGINEER] + PIECE_COUNTS[BOMB] - casualties[BOMB];
  if (blocked && tools === 0) score -= 285;
  if (!blocked) score += 380;
  const targets = [];
  const color = side ? -1 : 1;
  for (let i = 0; i < state.board.length; i++) {
    if (state.board[i] === -color * (blocked ? MINE : FLAG)) targets.push(i);
  }
  let closest = 99;
  for (let i = 0; i < state.board.length; i++) {
    const type = state.board[i] * color;
    if (type < BOMB || type === COVERED) continue;
    const dismantle = type === ENGINEER || type === BOMB;
    if (CAMP.has(i)) score += 4 + Math.min(9, VALUES[type] * .02);
    score += 2 - Math.abs(2 - i % WIDTH);
    if (blocked && !dismantle) continue;
    for (const target of targets) {
      const d = (type === ENGINEER ? RAILWAY : ORDINARY)[i][target];
      closest = Math.min(closest, d);
      score += 9 / d;
    }
  }
  if (closest < 99) score += (blocked ? 21 : 195) / closest;
  return score;
}

function evaluate(state) {
  const side = state.turn;
  const own = legalMoves(state, false);
  const opponent = legalMoves({ ...state, turn: 1 - side }, false);
  const attack = threat(state, own);
  const danger = threat(state, opponent);
  return Math.round(standing(state, side) - standing(state, 1 - side)
    + (own.length - opponent.length) * .7 + attack * .74 - danger * .17);
}

/** 赢棋优先于兑子，避免在没有新信息时往返踏步。 */
function ordered(state, moves, hint, limit) {
  const key = move => {
    if (hint && hint.from === move.from && hint.to === move.to) return Infinity;
    if (state.board[move.to]) {
      const profit = gain(state, move);
      return profit >= 0 ? 400 + profit : profit;
    }
    return (CAMP.has(move.to) ? 6 : 0) - Math.abs(2 - move.to % WIDTH);
  };
  const sorted = moves.map(move => ({ move, order: key(move) })).sort((a, b) => b.order - a.order);
  return sorted.slice(0, limit).map(o => o.move);
}

/**
 * 根节点对翻子做完整概率加权，后续深度细查最有希望的几个翻点。
 * 未揭明时在应手层保留继续翻子的静态估值，全明后直接搜索到预算或终局。
 */
export function chooseMove(position, options = {}) {
  const { level = "expert" } = options;
  if (!Object.hasOwn(PROFILES, level)) throw new RangeError("无效的军棋 Bot 棋力。");
  const root = publicPosition(position);
  const legal = legalMoves(root);
  if (!legal.length) return null;
  const finish = legal.find(m => m.from >= 0 && Math.abs(root.board[m.to]) === FLAG);
  if (finish) return finish;
  const { depth, flips, width } = PROFILES[level];
  const budget = searchBudget(options);
  const cache = transpositions();
  const { outcomes, total } = remainingOutcomes(root);
  const hidden = legal.filter(m => m.from === -1);
  const walking = ordered(root, legal.filter(m => m.from !== -1), null, Infinity);
  const first = walking.find(m => root.board[m.to] && gain(root, m) > 0) ?? hidden[0] ?? walking[0];
  if (options.timeMs === 0) return first;

  /** 可见战术序列的负极大搜索。重复局面只降权，不改写实际裁判的判和规则。 */
  function visit(state, left, ply, alpha, beta) {
    budget.tick();
    if (state.result) {
      if (state.result.winner === null) return 0;
      return (state.turn === state.result.winner ? 1 : -1) * (MATE - ply);
    }
    if (!left) return evaluate(state);
    const boardKey = positionKey(state);
    const key = boardKey + String.fromCharCode(state.quietPly, state.casualties[0][MINE], state.casualties[1][MINE]);
    const hit = cache.probe(key, left, alpha, beta);
    if (hit.score !== undefined) return hit.score;
    const initial = alpha;
    const uncertain = state.board.includes(COVERED);
    let best = uncertain ? -evaluate({ ...state, turn: 1 - state.turn }) : -Infinity;
    if (best >= beta) return best;
    alpha = Math.max(alpha, best);
    let choice;
    const moves = ordered(state, legalMoves(state, false), hit.move, uncertain ? width : Infinity);
    for (const move of moves) {
      const after = playGenerated(state, move);
      const repeats = after.quietPly && after.quietHistory.includes(positionKey(after));
      const penalty = repeats ? 22 : 0;
      const score = -visit(after, left - 1, ply + 1, -beta - penalty, -alpha - penalty) - penalty;
      if (score > best) { choice = move; best = score; }
      alpha = Math.max(alpha, best);
      if (alpha >= beta || best >= MATE - ply - 1) break;
    }
    cache.store(key, left, best, choice, initial, beta);
    return best;
  }

  let shortlist = [...walking, ...hidden];
  // 翻子既提供新信息也放弃本手调动。局面停滞时提高探索价值，战术危险仍优先处理。
  const exploration = 7 + Math.min(root.quietPly * 3, 95);
  const maxDepth = walking.length ? depth : 1;
  return budget.deepen(first, maxDepth, d => {
    const ranked = [];
    let score = -Infinity;
    let answer = first;
    for (const move of shortlist) {
      let value;
      if (move.from < 0) {
        if (!total) continue;
        let weighted = 0;
        for (const { piece, count } of outcomes) {
          const after = playGenerated(root, move, piece);
          weighted -= count * visit(after, d - 1, 1, -Infinity, Infinity);
        }
        value = weighted / total + exploration;
      } else {
        const after = playGenerated(root, move);
        const key = positionKey(after);
        const visits = after.quietHistory.reduce((n, k) => n + Number(k === key), 0);
        const penalty = visits * 55;
        value = -visit(after, d - 1, 1, -Infinity, -score - penalty) - penalty;
        if (after.result?.winner === root.turn) return { score: MATE, move, solved: true };
      }
      ranked.push({ move, value });
      if (value > score) { answer = move; score = value; }
    }
    let limit = flips;
    shortlist = ranked.sort((a, b) => b.value - a.value).map(o => o.move)
      .filter(move => move.from >= 0 || limit-- > 0);
    return { score, move: answer };
  });
}
