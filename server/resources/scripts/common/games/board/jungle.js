/** 双人斗兽棋，红先。子力按鼠、猫、狗、狼、豹、虎、狮、象递增。 */
export const ANIMALS = ["", "鼠", "猫", "狗", "狼", "豹", "虎", "狮", "象"];
export const DENS = [59, 3];
export const TRAPS = [[58, 60, 52], [2, 4, 10]];
export const RIVER = [22, 23, 25, 26, 29, 30, 32, 33, 36, 37, 39, 40];
const WIDTH = 7;
const SIZE = WIDTH * 9;
const RAT = 1;
const TIGER = 6;
const LION = 7;
const ELEPHANT = 8;
const QUIET_DRAW = 100;

/** 棋盘固定地形，预生成各格的直走目标和跳河路线。 */
const water = Array.from({ length: SIZE }, (_, i) => RIVER.includes(i));
const routes = Array.from({ length: SIZE }, (_, i) => {
  const steps = [];
  for (const step of [-WIDTH, WIDTH, -1, 1]) {
    const to = i + step;
    if (to < 0 || to >= SIZE || Math.abs(i % WIDTH - to % WIDTH) > 1) continue;
    const across = [];
    let landing = to;
    while (water[landing]) { across.push(landing); landing += step; }
    steps.push({ to, across, landing });
  }
  return steps;
});

/** 仅相同行棋方和子位才构成重复，吃子后可以清空先前记录。 */
function positionKey(board, turn) {
  return String.fromCharCode(turn, ...board);
}

/** 固定开局，底线狮虎，前排鼠豹狼象。 */
export function createPosition() {
  const board = Array(SIZE).fill(0);
  for (const [i, rank] of [[56, 7], [62, 6], [50, 3], [54, 2], [42, 1], [44, 5], [46, 4], [48, 8]]) {
    board[i] = rank;
    board[SIZE - i - 1] = -rank;
  }
  return { board, turn: 0, ply: 0, result: null, history: [positionKey(board, 0)] };
}

/** 自家陷阱中的敌子失去防御力。鼠不能隔岸吃子，陆地上可克象。 */
function canCapture(board, turn, from, to, rank) {
  const target = Math.abs(board[to]);
  if (!target) return true;
  if (Math.sign(board[from]) === Math.sign(board[to]) || water[from] !== water[to]) return false;
  if (TRAPS[turn].includes(to)) return true;
  if (rank === ELEPHANT && target === RAT) return false;
  return rank >= target || (rank === RAT && target === ELEPHANT);
}

/** 枚举合法目标，终局检测可在找到第一手后提前返回。 */
function generate(board, turn, stopAtFirst) {
  const moves = [];
  for (let from = 0; from < SIZE; from++) {
    const rank = board[from] * (turn ? -1 : 1);
    if (rank <= 0) continue;
    for (const route of routes[from]) {
      let to = route.to;
      if (to === DENS[turn]) continue;
      if (water[to] && rank !== RAT) {
        if (rank !== TIGER && rank !== LION) continue;
        if (route.across.some(i => board[i])) continue;
        to = route.landing;
      }
      if (!canCapture(board, turn, from, to, rank)) continue;
      moves.push({ from, to });
      if (stopAtFirst) return moves;
    }
  }
  return moves;
}

/** 返回当前行棋方的合法动作。 */
export function legalMoves({ board, turn, result }) {
  return result ? [] : generate(board, turn, false);
}

/** 入穴、消灭敌子或困住对手获胜，另设三次重复及无吃子和棋。 */
export function play(position, { from, to }) {
  const board = position.board.slice();
  const captured = board[to];
  board[to] = board[from];
  board[from] = 0;
  const turn = 1 - position.turn;
  const key = positionKey(board, turn);
  const history = captured ? [key] : position.history.concat(key);
  let result = null;
  if (to === DENS[turn]) result = { winner: position.turn, reason: "攻入对方兽穴" };
  else if (!generate(board, turn, true).length) {
    const any = board.some(piece => turn ? piece < 0 : piece > 0);
    result = { winner: position.turn, reason: any ? "对方无棋可走" : "吃掉全部敌子" };
  } else if (history.indexOf(key) !== history.length - 1 && history.filter(k => k === key).length >= 3) {
    result = { winner: null, reason: "同一局面出现三次" };
  } else if (history.length > QUIET_DRAW) result = { winner: null, reason: "连续 100 手无吃子" };
  return { board, turn, ply: position.ply + 1, history, result };
}
