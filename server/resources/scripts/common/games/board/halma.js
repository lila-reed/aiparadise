/** 六角星跳棋，横向一个步长占两列，斜向占一行一列。 */
export const WIDTH = 25;
export const HEIGHT = 17;
const LENGTHS = [1, 2, 3, 4, 13, 12, 11, 10, 9, 10, 11, 12, 13, 4, 3, 2, 1];
export const HOLES = LENGTHS.flatMap((length, y) =>
  Array.from({ length }, (_, n) => y * WIDTH + 13 - length + 2 * n));
/** 营的编号依次为下、上、左上、左下、右上、右下。 */
export const CAMPS = Array.from({ length: 6 }, () => []);
for (const i of HOLES) {
  const x = i % WIDTH;
  const y = Math.floor(i / WIDTH);
  const edge = Math.abs(y - 8) + 4;
  if (y > 12) CAMPS[0].push(i);
  else if (y < 4) CAMPS[1].push(i);
  else if (x < edge) CAMPS[y < 8 ? 2 : 3].push(i);
  else if (x > 24 - edge) CAMPS[y < 8 ? 4 : 5].push(i);
}

/** 座位沿棋盘外圈顺时针排列，首位从下方开始。 */
const CAMP_RING = [0, 5, 4, 1, 2, 3];
const COUNT_CAMP_INDICES = {
  2: [0, 3],       // 对面
  3: [0, 2, 4],    // 隔营
  4: [0, 2, 3, 5], // 两组相对营
  5: [0, 2, 3, 4, 5], // 留一营空置
  6: [0, 1, 2, 3, 4, 5],
};
/** 返回指定人数下按座位排列的起始营编号。 */
export function campsForCount(playerCount) {
  if (!Number.isInteger(playerCount)) throw new RangeError("跳棋人数必须是整数");
  const indices = COUNT_CAMP_INDICES[playerCount];
  if (!indices) throw new RangeError("跳棋人数必须为 2 到 6 人");
  return indices.map(index => CAMP_RING[index]);
}

/** 每个座位对应唯一棋子值，保留原双人局的 1 与 -1 编码。 */
export function pieceForSeat(seat) {
  if (!Number.isInteger(seat) || seat < 0 || seat > 5) throw new RangeError("无效座位");
  return seat === 0 ? 1 : seat === 1 ? -1 : seat;
}
/** 返回棋子对应的座位，空格返回 -1。 */
export function seatForPiece(piece) {
  if (piece === 0) return -1;
  if (piece === 1) return 0;
  if (piece === -1) return 1;
  if (Number.isInteger(piece) && piece >= 2 && piece <= 5) return piece;
  return -1;
}
/** 对面营的编号。 */
export function oppositeCamp(camp) {
  const opposite = [1, 0, 5, 4, 3, 2][camp];
  if (opposite === undefined) throw new RangeError("无效营编号");
  return opposite;
}

/** 预先排除越界和跨行的伪邻点。 */
const STEPS = [2, -2, WIDTH + 1, WIDTH - 1, -WIDTH + 1, -WIDTH - 1];
export const NEIGHBORS = Array.from({ length: WIDTH * HEIGHT }, () => []);
const ROUTES = Array.from({ length: WIDTH * HEIGHT }, () => []);
for (const i of HOLES) {
  for (const d of STEPS) {
    const via = i + d;
    const to = via + d;
    if (!HOLES.includes(via) || Math.abs(i % WIDTH - via % WIDTH) > 2) continue;
    NEIGHBORS[i].push(via);
    if (HOLES.includes(to) && Math.abs(via % WIDTH - to % WIDTH) <= 2) ROUTES[i].push({ via, to });
  }
}

function activeSeats(position) {
  return Array.from({ length: position.playerCount ?? 2 }, (_, seat) => seat)
    .filter(seat => !(position.resigned ?? []).includes(seat));
}
function key(board, turn, resigned = []) {
  return String.fromCharCode(turn, ...resigned.slice().sort((a, b) => a - b), 255,
    ...HOLES.map(i => board[i] + 8));
}
function nextSeat(position, from = position.turn) {
  const active = activeSeats(position);
  if (!active.length) return from;
  for (let offset = 1; offset <= (position.playerCount ?? 2); offset += 1) {
    const seat = (from + offset) % (position.playerCount ?? 2);
    if (active.includes(seat)) return seat;
  }
  return active[0];
}
function nextMovableSeat(position, board, from) {
  const count = position.playerCount ?? 2;
  for (let offset = 1; offset <= count; offset += 1) {
    const seat = (from + offset) % count;
    if ((position.resigned ?? []).includes(seat)) continue;
    if (legalMoves({ ...position, board, turn: seat, result: null }).length) return seat;
  }
  return -1;
}
function targetFor(position, seat) {
  return CAMPS[oppositeCamp(position.camps?.[seat] ?? (seat ? 1 : 0))];
}

/** 建立指定人数的标准开局。 */
export function createPosition({ playerCount = 2 } = {}) {
  const camps = campsForCount(playerCount);
  const board = Array(WIDTH * HEIGHT).fill(0);
  camps.forEach((camp, seat) => {
    for (const i of CAMPS[camp]) board[i] = pieceForSeat(seat);
  });
  return { board, turn: 0, ply: 0, result: null, playerCount, camps, resigned: [], history: [key(board, 0)] };
}

/** 每个终点仅生成一次，目标营中的棋子不能退出。 */
export function legalMoves(position) {
  const { board, turn, result } = position;
  if (result || (position.resigned ?? []).includes(turn)) return [];
  const color = pieceForSeat(turn);
  const goal = targetFor(position, turn);
  const full = goal.every(i => board[i] !== 0);
  const moves = [];
  const seen = new Uint16Array(board.length);
  for (const from of HOLES) {
    if (board[from] !== color) continue;
    const queue = [{ to: from, path: [from] }];
    seen[from] = from + 1;
    function add(origin, to, jump) {
      if (seen[to] === from + 1 || (goal.includes(origin.to) && !goal.includes(to))) return;
      const swap = board[to] !== 0;
      if (swap) {
        if (!(full && goal.includes(to) && board[to] !== color)) return;
        const blockerSeat = seatForPiece(board[to]);
        const blockerGoal = targetFor(position, blockerSeat);
        if (blockerGoal.includes(to)) return;
      }
      const move = { from, to, path: origin.path.concat(to), swap };
      moves.push(move);
      seen[to] = from + 1;
      if (jump && !swap) queue.push(move);
    }
    for (const to of NEIGHBORS[from]) add(queue[0], to, false);
    for (let i = 0; i < queue.length; i += 1) {
      for (const { via, to } of ROUTES[queue[i].to]) {
        if (via !== from && board[via]) add(queue[i], to, true);
      }
    }
  }
  return moves;
}

/** 执行一步。不同目标营分别保持锁定，回合跳过已认输座位。 */
export function play(position, { from, to }) {
  const board = position.board.slice();
  const seat = position.turn;
  const color = pieceForSeat(seat);
  const goal = targetFor(position, seat);
  [board[to], board[from]] = [board[from], board[to]];
  const movableSeat = nextMovableSeat(position, board, seat);
  const turn = movableSeat < 0 ? nextSeat(position) : movableSeat;
  const id = key(board, turn, position.resigned ?? []);
  const history = goal.includes(to) && !goal.includes(from) ? [id] : (position.history ?? []).concat(id);
  let result = null;
  if (goal.every(i => board[i] === color)) result = { winner: seat, reason: "十子全部入营" };
  else if (history.slice(0, -1).includes(id) && history.filter(k => k === id).length >= 3) {
    result = { winner: null, reason: "同一局面出现三次" };
  } else if (movableSeat < 0) result = { winner: null, reason: "其余玩家均无合法着法" };
  else if ((position.ply ?? 0) + 1 >= 200 * (position.playerCount ?? 2)) {
    result = { winner: null, reason: `达到每人 200 手上限（${200 * (position.playerCount ?? 2)} 手）` };
  }
  return { ...position, board, turn, ply: (position.ply ?? 0) + 1, history, result };
}

/** 玩家认输后移除棋子。只剩一名活跃玩家时立即判胜。 */
export function resign(position, seat) {
  if (!Number.isInteger(seat) || seat < 0 || seat >= (position.playerCount ?? 2)) throw new RangeError("无效座位");
  if ((position.resigned ?? []).includes(seat)) throw new Error("该座位已经认输");
  if (position.result) return position;
  const resigned = [...(position.resigned ?? []), seat].sort((a, b) => a - b);
  const board = position.board.slice();
  const color = pieceForSeat(seat);
  for (const hole of HOLES) if (board[hole] === color) board[hole] = 0;
  const active = activeSeats({ ...position, resigned });
  const start = seat === position.turn ? seat : position.turn - 1;
  const movableSeat = nextMovableSeat({ ...position, resigned }, board, start);
  const turn = active.length === 1 ? active[0] : movableSeat < 0 ? nextSeat({ ...position, resigned }, seat) : movableSeat;
  const result = movableSeat < 0 ? { winner: null, reason: "其余玩家均无合法着法" }
    : active.length === 1 ? { winner: active[0], reason: "其他玩家均已认输" } : null;
  const id = key(board, turn, resigned);
  return { ...position, board, turn, resigned, result, history: result ? (position.history ?? []).concat(id) : [id] };
}
