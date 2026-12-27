import { DENS, RIVER, TRAPS, legalMoves, play } from "./jungle.js";
import { searchTurns } from "./search.js";

const VALUES = [0, 410, 240, 285, 335, 390, 620, 720, 705];
const DISTANCE_VALUE = [3000, 1200, 220, 115, 74, 50, 34, 23, 14, 8, 4, 2, 0, 0, 0];
const LEVELS = { easy: [2, 0], normal: [4, 2], expert: [10, 4] };

/** 通过实际地形和规则反向求各类动物到敌穴的最小步数，狮虎可走跳河捷径。 */
function distances(turn, rank) {
  const dist = Array(63).fill(99);
  const target = DENS[1 - turn];
  const queue = [target];
  dist[target] = 0;
  const board = Array(63).fill(0);
  for (let i = 0; i < queue.length; i++) {
    const from = queue[i];
    board[from] = turn ? -rank : rank;
    for (const { to } of legalMoves({ board, turn })) {
      if (dist[to] !== 99) continue;
      dist[to] = dist[from] + 1;
      queue.push(to);
    }
    board[from] = 0;
  }
  return dist;
}

const APPROACH = [0, 1].map(turn => {
  const swim = distances(turn, 1);
  const walk = distances(turn, 2);
  const leap = distances(turn, 6);
  return [null, swim, walk, walk, walk, walk, leap, leap, walk];
});

/** 评估子力、最快入穴路线、河道控制和后方留守。 */
function evaluate({ board, turn }) {
  let score = 0;
  const nearest = [99, 99];
  const guards = [0, 0];
  for (let i = 0; i < board.length; i++) {
    if (!board[i]) continue;
    const side = board[i] > 0 ? 0 : 1;
    const rank = Math.abs(board[i]);
    const d = APPROACH[side][rank][i];
    const sign = side === turn ? 1 : -1;
    nearest[side] = Math.min(nearest[side], d);
    const home = Math.abs(Math.floor(i / 7) - (side ? 0 : 8)) + Math.abs(i % 7 - 3);
    if (home <= 2) guards[side]++;
    let value = VALUES[rank] + (DISTANCE_VALUE[d] ?? 0);
    if (d === 1 && side === turn) value += 12000;
    if (rank === 1) {
      if (!board.includes(side ? 8 : -8)) value -= 145;
      if (RIVER.includes(i)) value += 22;
    }
    if (rank === 8 && !board.includes(side ? 1 : -1)) value += 105;
    if (home === 2) value += 28;
    if (i % 7 === 3) value += 12;
    score += sign * value;
  }
  for (const side of [0, 1]) {
    const sign = side === turn ? 1 : -1;
    if (nearest[side] <= 3) score += sign * (4 - nearest[side]) * (guards[1 - side] ? 32 : 135);
    if (guards[side]) score += sign * 35;
  }
  return score;
}

/** 入穴和救穴最先搜索，然后是吃高价值子、占领通道和快速推进。 */
function ordered(state, tactical = false) {
  const { board, turn } = state;
  const goal = DENS[1 - turn];
  const route = APPROACH[turn];
  const moves = legalMoves(state);
  const wins = moves.filter(m => m.to === goal);
  if (wins.length) return wins;
  const threats = TRAPS[turn].filter(i => board[i] * (turn ? 1 : -1) > 0);
  if (threats.length) {
    const defend = moves.filter(m => threats.includes(m.to));
    if (defend.length) return defend;
  }
  const choices = tactical ? moves.filter(m => board[m.to] || TRAPS[1 - turn].includes(m.to)) : moves;
  const order = ({ from, to }) => {
    const rank = Math.abs(board[from]);
    const dist = route[rank];
    return (board[to] ? 3000 + VALUES[Math.abs(board[to])] - VALUES[rank] / 8 : 0)
      + (dist[from] - dist[to]) * 40 + (DISTANCE_VALUE[dist[to]] ?? 0);
  };
  return choices.sort((a, b) => order(b) - order(a));
}

/** 深度迭代，吃子或攻穴时在常规深度后继续检查战术应手。 */
export function chooseMove(position, options = {}) {
  const [depth, extension] = LEVELS[options.level] ?? LEVELS.expert;
  return searchTurns(position, options, {
    depth, extension, play, evaluate,
    key: state => state.history.at(-1) + ":" + state.history.length,
    moves: state => ordered(state),
    noisy: state => ordered(state, true),
  });
}
