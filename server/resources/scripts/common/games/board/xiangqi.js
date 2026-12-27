/**
 * 纯 JavaScript 中国象棋规则。棋盘按 row-major 排列，0 位于黑方左上角。
 * 棋子绝对值依次为帅/将、仕/士、相/象、马、车、炮、兵/卒。
 */
export const BOARD_WIDTH = 9;
export const BOARD_HEIGHT = 10;
export const BOARD_SIZE = BOARD_WIDTH * BOARD_HEIGHT;
export const PIECE = Object.freeze({ GENERAL: 1, ADVISOR: 2, ELEPHANT: 3, HORSE: 4, CHARIOT: 5, CANNON: 6, SOLDIER: 7 });
const INITIAL_BOARD = Object.freeze([
  -5, -4, -3, -2, -1, -2, -3, -4, -5,
   0,  0,  0,  0,  0,  0,  0,  0,  0,
   0, -6,  0,  0,  0,  0,  0, -6,  0,
  -7,  0, -7,  0, -7,  0, -7,  0, -7,
   0,  0,  0,  0,  0,  0,  0,  0,  0,
   0,  0,  0,  0,  0,  0,  0,  0,  0,
   7,  0,  7,  0,  7,  0,  7,  0,  7,
   0,  6,  0,  0,  0,  0,  0,  6,  0,
   0,  0,  0,  0,  0,  0,  0,  0,  0,
   5,  4,  3,  2,  1,  2,  3,  4,  5,
]);

function rowOf(square) { return Math.floor(square / BOARD_WIDTH); }
function colOf(square) { return square % BOARD_WIDTH; }
function inside(row, col) { return row >= 0 && row < BOARD_HEIGHT && col >= 0 && col < BOARD_WIDTH; }
function belongs(piece, seat) { return piece !== 0 && (piece > 0 ? 0 : 1) === seat; }
function signFor(seat) { return seat === 0 ? 1 : -1; }
function inPalace(seat, row, col) {
  return col >= 3 && col <= 5 && (seat === 0 ? row >= 7 && row <= 9 : row >= 0 && row <= 2);
}

/** 生成可序列化的初始局面，也支持用 options.board 创建测试或复盘局面。 */
export function createPosition(options = {}) {
  const sourceBoard = options.board ?? INITIAL_BOARD;
  if (!Array.isArray(sourceBoard) || sourceBoard.length !== BOARD_SIZE || sourceBoard.some((piece) => !Number.isInteger(piece) || Math.abs(piece) > 7)) {
    throw new TypeError('board 必须是包含 90 个 0 或 -7..7 整数的数组');
  }
  const turn = options.turn ?? 0;
  if (turn !== 0 && turn !== 1) throw new TypeError('turn 必须为 0 或 1');
  const position = {
    board: sourceBoard.slice(),
    turn,
    ply: Number.isInteger(options.ply) && options.ply >= 0 ? options.ply : 0,
    noCapturePly: Number.isInteger(options.noCapturePly) && options.noCapturePly >= 0 ? options.noCapturePly : 0,
    result: options.result ? { winner: options.result.winner ?? null, reason: String(options.result.reason ?? '') } : null,
    history: Array.isArray(options.history)
      ? options.history.map((record) => ({ ...record, move: record.move ? { from: record.move.from, to: record.move.to } : null }))
      : [],
  };
  if (position.history.length === 0) position.history.push({ key: positionKey(position.board, turn), seat: null, move: null, captured: 0, gaveCheck: false });
  return position;
}

/** 返回局面键，用于重复局面判断和搜索置换表。 */
export function positionKey(board, turn) {
  return `${turn}|${board.join(',')}`;
}

/** 查找指定一方的帅/将。 */
export function findGeneral(board, seat) {
  const general = signFor(seat) * PIECE.GENERAL;
  for (let square = 0; square < BOARD_SIZE; square += 1) if (board[square] === general) return square;
  return -1;
}

/** 判断目标点是否被 seat 方攻击，包含炮架、马腿和将帅照面。 */
export function isSquareAttacked(board, target, seat) {
  const targetRow = rowOf(target);
  const targetCol = colOf(target);
  for (let from = 0; from < BOARD_SIZE; from += 1) {
    const piece = board[from];
    if (!belongs(piece, seat)) continue;
    const kind = Math.abs(piece);
    const row = rowOf(from);
    const col = colOf(from);
    const dr = targetRow - row;
    const dc = targetCol - col;
    if (kind === PIECE.GENERAL) {
      if ((Math.abs(dr) + Math.abs(dc) === 1 && inPalace(seat, targetRow, targetCol))) return true;
      if (dc === 0) {
        let screens = 0;
        const step = dr > 0 ? 1 : -1;
        for (let scan = row + step; scan !== targetRow; scan += step) if (board[scan * BOARD_WIDTH + col] !== 0) screens += 1;
        if (screens === 0) return true;
      }
    } else if (kind === PIECE.ADVISOR) {
      if (Math.abs(dr) === 1 && Math.abs(dc) === 1 && inPalace(seat, targetRow, targetCol)) return true;
    } else if (kind === PIECE.ELEPHANT) {
      if (Math.abs(dr) === 2 && Math.abs(dc) === 2 && (seat === 0 ? targetRow >= 5 : targetRow <= 4)) {
        const eye = (row + dr / 2) * BOARD_WIDTH + col + dc / 2;
        if (board[eye] === 0) return true;
      }
    } else if (kind === PIECE.HORSE) {
      if ((Math.abs(dr) === 2 && Math.abs(dc) === 1) || (Math.abs(dr) === 1 && Math.abs(dc) === 2)) {
        const legRow = row + (Math.abs(dr) === 2 ? Math.sign(dr) : 0);
        const legCol = col + (Math.abs(dc) === 2 ? Math.sign(dc) : 0);
        if (board[legRow * BOARD_WIDTH + legCol] === 0) return true;
      }
    } else if (kind === PIECE.CHARIOT || kind === PIECE.CANNON) {
      if (dr !== 0 && dc !== 0) continue;
      if (dr === 0 && dc === 0) continue;
      let screens = 0;
      const stepRow = Math.sign(dr);
      const stepCol = Math.sign(dc);
      let scanRow = row + stepRow;
      let scanCol = col + stepCol;
      while (scanRow !== targetRow || scanCol !== targetCol) {
        if (board[scanRow * BOARD_WIDTH + scanCol] !== 0) screens += 1;
        scanRow += stepRow;
        scanCol += stepCol;
      }
      if (kind === PIECE.CHARIOT ? screens === 0 : screens === 1) return true;
    } else if (kind === PIECE.SOLDIER) {
      const forward = seat === 0 ? -1 : 1;
      if ((dr === forward && dc === 0) || ((seat === 0 ? row <= 4 : row >= 5) && dr === 0 && Math.abs(dc) === 1)) return true;
    }
  }
  return false;
}

/** 判断 seat 方是否被将军，缺少该方将帅时视为处于将军。 */
export function inCheckOnBoard(board, seat) {
  const general = findGeneral(board, seat);
  return general < 0 || isSquareAttacked(board, general, 1 - seat);
}

/** 界面使用的将军检测入口。 */
export function inCheck(position, seat = position.turn) {
  return inCheckOnBoard(position.board, seat);
}

function addTarget(board, seat, from, row, col, moves) {
  if (!inside(row, col)) return;
  const to = row * BOARD_WIDTH + col;
  const target = board[to];
  if (!belongs(target, seat) && Math.abs(target) !== PIECE.GENERAL) moves.push({ from, to });
}

/** 生成符合棋子走法、且不会使己方将帅受将的着法。 */
export function generateLegalMovesOnBoard(board, seat) {
  if (seat !== 0 && seat !== 1) return [];
  const pseudo = [];
  for (let from = 0; from < BOARD_SIZE; from += 1) {
    const piece = board[from];
    if (!belongs(piece, seat)) continue;
    const kind = Math.abs(piece);
    const row = rowOf(from);
    const col = colOf(from);
    if (kind === PIECE.GENERAL) {
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nextRow = row + dr;
        const nextCol = col + dc;
        if (inPalace(seat, nextRow, nextCol)) addTarget(board, seat, from, nextRow, nextCol, pseudo);
      }
    } else if (kind === PIECE.ADVISOR) {
      for (const [dr, dc] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const nextRow = row + dr;
        const nextCol = col + dc;
        if (inPalace(seat, nextRow, nextCol)) addTarget(board, seat, from, nextRow, nextCol, pseudo);
      }
    } else if (kind === PIECE.ELEPHANT) {
      for (const [dr, dc] of [[2, 2], [2, -2], [-2, 2], [-2, -2]]) {
        const nextRow = row + dr;
        const nextCol = col + dc;
        const eye = (row + dr / 2) * BOARD_WIDTH + col + dc / 2;
        if (inside(nextRow, nextCol) && board[eye] === 0 && (seat === 0 ? nextRow >= 5 : nextRow <= 4)) addTarget(board, seat, from, nextRow, nextCol, pseudo);
      }
    } else if (kind === PIECE.HORSE) {
      for (const [dr, dc, legDr, legDc] of [[2, 1, 1, 0], [2, -1, 1, 0], [-2, 1, -1, 0], [-2, -1, -1, 0], [1, 2, 0, 1], [-1, 2, 0, 1], [1, -2, 0, -1], [-1, -2, 0, -1]]) {
        if (board[(row + legDr) * BOARD_WIDTH + col + legDc] === 0) addTarget(board, seat, from, row + dr, col + dc, pseudo);
      }
    } else if (kind === PIECE.CHARIOT || kind === PIECE.CANNON) {
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let scanRow = row + dr;
        let scanCol = col + dc;
        let screened = false;
        while (inside(scanRow, scanCol)) {
          const to = scanRow * BOARD_WIDTH + scanCol;
          const target = board[to];
          if (kind === PIECE.CHARIOT) {
            if (target === 0) pseudo.push({ from, to });
            else {
              if (!belongs(target, seat) && Math.abs(target) !== PIECE.GENERAL) pseudo.push({ from, to });
              break;
            }
          } else if (!screened) {
            if (target === 0) pseudo.push({ from, to });
            else screened = true;
          } else if (target !== 0) {
            if (!belongs(target, seat) && Math.abs(target) !== PIECE.GENERAL) pseudo.push({ from, to });
            break;
          }
          scanRow += dr;
          scanCol += dc;
        }
      }
    } else if (kind === PIECE.SOLDIER) {
      const forward = seat === 0 ? -1 : 1;
      addTarget(board, seat, from, row + forward, col, pseudo);
      if (seat === 0 ? row <= 4 : row >= 5) {
        addTarget(board, seat, from, row, col - 1, pseudo);
        addTarget(board, seat, from, row, col + 1, pseudo);
      }
    }
  }

  const legal = [];
  const ownGeneral = findGeneral(board, seat);
  if (ownGeneral < 0) return legal;
  for (const move of pseudo) {
    const captured = board[move.to];
    board[move.to] = board[move.from];
    board[move.from] = 0;
    const safe = !inCheckOnBoard(board, seat);
    board[move.from] = board[move.to];
    board[move.to] = captured;
    if (safe) legal.push(move);
  }
  return legal;
}

/** 应用一个走法并返回被吃棋子；仅用于内部可变搜索和合法着法筛选。 */
export function makeMoveOnBoard(board, move) {
  const captured = board[move.to];
  board[move.to] = board[move.from];
  board[move.from] = 0;
  return captured;
}

/** 撤销 makeMoveOnBoard。 */
export function unmakeMoveOnBoard(board, move, movingPiece, captured) {
  board[move.from] = movingPiece;
  board[move.to] = captured;
}

/** 取得当前局面的合法走法。 */
export function legalMoves(position) {
  if (!position || position.result) return [];
  return generateLegalMovesOnBoard(position.board, position.turn);
}

function repetitionResult(history) {
  const key = history[history.length - 1]?.key;
  const repeated = [];
  for (let index = 0; index < history.length; index += 1) if (history[index].key === key) repeated.push(index);
  if (repeated.length < 3) return null;
  const indexes = repeated.slice(-3);
  const alwaysChecks = [true, true];
  const hasMove = [false, false];
  for (let index = indexes[0] + 1; index <= indexes[2]; index += 1) {
    const record = history[index];
    if (record.seat !== 0 && record.seat !== 1) continue;
    hasMove[record.seat] = true;
    if (!record.gaveCheck) alwaysChecks[record.seat] = false;
  }
  const redPerpetual = hasMove[0] && alwaysChecks[0];
  const blackPerpetual = hasMove[1] && alwaysChecks[1];
  if (redPerpetual && blackPerpetual) return { winner: null, reason: '双方连续长将，判和' };
  if (redPerpetual) return { winner: 1, reason: '红方长将判负' };
  if (blackPerpetual) return { winner: 0, reason: '黑方长将判负' };
  return { winner: null, reason: '三次重复局面，判和' };
}

/**
 * 执行已选合法着法。输入局面不变，返回值可直接 JSON 序列化。
 * 将死与困毙均判负，先于重复和自然限着判定。
 */
export function play(position, move) {
  if (!position || position.result) throw new TypeError('当前局面已结束或无效');
  if (!move || !Number.isInteger(move.from) || !Number.isInteger(move.to)) throw new TypeError('move 必须包含整数 from 和 to');
  const selected = legalMoves(position).find((candidate) => candidate.from === move.from && candidate.to === move.to);
  if (!selected) throw new RangeError('所选动作不合法');
  const board = position.board.slice();
  const seat = position.turn;
  const captured = makeMoveOnBoard(board, selected);
  const turn = 1 - seat;
  const gaveCheck = inCheckOnBoard(board, turn);
  const history = (position.history ?? [{ key: positionKey(position.board, seat), seat: null, gaveCheck: false }]).map((record) => ({ ...record, move: record.move ? { from: record.move.from, to: record.move.to } : null }));
  const next = {
    board,
    turn,
    ply: (Number.isInteger(position.ply) ? position.ply : 0) + 1,
    noCapturePly: captured === 0 ? (Number.isInteger(position.noCapturePly) ? position.noCapturePly : 0) + 1 : 0,
    result: null,
    history,
  };
  history.push({ key: positionKey(board, turn), seat, move: { from: selected.from, to: selected.to }, captured, gaveCheck });
  const replies = generateLegalMovesOnBoard(board, turn);
  if (replies.length === 0) {
    next.result = { winner: seat, reason: gaveCheck ? '将死' : '困毙' };
  } else {
    next.result = repetitionResult(history);
    if (!next.result && next.noCapturePly >= 120) next.result = { winner: null, reason: '六十回合无吃子，判和' };
  }
  return next;
}
