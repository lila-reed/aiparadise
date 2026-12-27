/**
 * 纯 JavaScript 国际象棋规则。棋盘按 a8 到 h1 排列，白方为 0，黑方为 1。
 * 状态只包含可 JSON 序列化的数据，所有公开推进操作都会返回新对象。
 */

export const CHESS_PIECE = Object.freeze({ EMPTY: 0, PAWN: 1, KNIGHT: 2, BISHOP: 3, ROOK: 4, QUEEN: 5, KING: 6 });
export const CHESS_CASTLING = Object.freeze({ WHITE_KING: 1, WHITE_QUEEN: 2, BLACK_KING: 4, BLACK_QUEEN: 8 });

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const PROMOTIONS = [CHESS_PIECE.QUEEN, CHESS_PIECE.ROOK, CHESS_PIECE.BISHOP, CHESS_PIECE.KNIGHT];
const KNIGHT_DELTAS = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING_DELTAS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const DIAGONALS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ORTHOGONALS = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const PIECE_FROM_FEN = Object.freeze({ p: 1, n: 2, b: 3, r: 4, q: 5, k: 6 });
const PIECE_TO_FEN = ["", "p", "n", "b", "r", "q", "k"];

function seatOf(piece) { return piece > 0 ? 0 : 1; }
function rowOf(square) { return square >> 3; }
function colOf(square) { return square & 7; }
function inside(row, col) { return row >= 0 && row < 8 && col >= 0 && col < 8; }
function moveKey(move) { return move.from + ":" + move.to + ":" + (move.promotion || 0); }

/** 从 FEN 或标准起始局面创建新状态。 */
export function createPosition(options = {}) {
  if (typeof options === "string") options = { fen: options };
  if (options && options.fen) return positionFromFen(options.fen);
  return positionFromFen(START_FEN);
}

/** 解析标准六字段 FEN，供测试、对局载入和局面调试使用。 */
export function positionFromFen(fen) {
  if (typeof fen !== "string") throw new TypeError("FEN 必须是字符串");
  const fields = fen.trim().split(/\s+/);
  if (fields.length < 4) throw new Error("FEN 至少需要前四个字段");
  const ranks = fields[0].split("/");
  if (ranks.length !== 8) throw new Error("FEN 必须包含八行棋子");
  const board = Array(64).fill(0);
  for (let row = 0; row < 8; row++) {
    let col = 0;
    for (const symbol of ranks[row]) {
      if (symbol >= "1" && symbol <= "8") col += Number(symbol);
      else {
        const lower = symbol.toLowerCase();
        const piece = PIECE_FROM_FEN[lower];
        if (!piece || col >= 8) throw new Error("FEN 包含无效棋子或行宽");
        board[row * 8 + col] = symbol === lower ? -piece : piece;
        col++;
      }
    }
    if (col !== 8) throw new Error("FEN 每一行必须恰有八格");
  }
  if (fields[1] !== "w" && fields[1] !== "b") throw new Error("FEN 行棋方无效");
  let castling = 0;
  if (fields[2] !== "-") {
    for (const symbol of fields[2]) {
      const bit = { K: 1, Q: 2, k: 4, q: 8 }[symbol];
      if (!bit) throw new Error("FEN 易位权无效");
      castling |= bit;
    }
  }
  let epSquare = -1;
  if (fields[3] !== "-") {
    if (!/^[a-h][36]$/.test(fields[3])) throw new Error("FEN 过路兵格无效");
    epSquare = (8 - Number(fields[3][1])) * 8 + fields[3].charCodeAt(0) - 97;
  }
  const halfmove = fields[4] === undefined ? 0 : Number(fields[4]);
  const fullmove = fields[5] === undefined ? 1 : Number(fields[5]);
  if (!Number.isInteger(halfmove) || halfmove < 0 || !Number.isInteger(fullmove) || fullmove < 1) throw new Error("FEN 回合计数无效");
  const turn = fields[1] === "w" ? 0 : 1;
  const position = {
    board,
    turn,
    ply: (fullmove - 1) * 2 + turn,
    result: null,
    castling,
    epSquare,
    halfmove,
    history: [],
  };
  position.history = [positionKey(position)];
  return position;
}

/** 将局面导出为标准 FEN。 */
export function positionToFen(position) {
  const ranks = [];
  for (let row = 0; row < 8; row++) {
    let line = "";
    let empty = 0;
    for (let col = 0; col < 8; col++) {
      const piece = position.board[row * 8 + col];
      if (!piece) empty++;
      else {
        if (empty) { line += String(empty); empty = 0; }
        const letter = PIECE_TO_FEN[Math.abs(piece)];
        line += piece > 0 ? letter.toUpperCase() : letter;
      }
    }
    if (empty) line += String(empty);
    ranks.push(line);
  }
  let rights = "";
  if (position.castling & 1) rights += "K";
  if (position.castling & 2) rights += "Q";
  if (position.castling & 4) rights += "k";
  if (position.castling & 8) rights += "q";
  const ep = position.epSquare < 0 ? "-" : String.fromCharCode(97 + colOf(position.epSquare)) + String(8 - rowOf(position.epSquare));
  return ranks.join("/") + " " + (position.turn === 0 ? "w" : "b") + " " + (rights || "-") + " " + ep + " " + position.halfmove + " " + (Math.floor(position.ply / 2) + 1);
}

function findKing(board, seat) {
  const king = seat === 0 ? CHESS_PIECE.KING : -CHESS_PIECE.KING;
  return board.indexOf(king);
}

/** 判断目标格是否被指定方攻击。该检查不考虑攻击方王是否会因此暴露。 */
export function isSquareAttacked(board, square, bySeat) {
  const row = rowOf(square);
  const col = colOf(square);
  const pawn = bySeat === 0 ? CHESS_PIECE.PAWN : -CHESS_PIECE.PAWN;
  const pawnSourceRow = row + (bySeat === 0 ? 1 : -1);
  for (const dc of [-1, 1]) {
    const sourceCol = col + dc;
    if (inside(pawnSourceRow, sourceCol) && board[pawnSourceRow * 8 + sourceCol] === pawn) return true;
  }
  const knight = bySeat === 0 ? CHESS_PIECE.KNIGHT : -CHESS_PIECE.KNIGHT;
  for (const [dr, dc] of KNIGHT_DELTAS) {
    const r = row + dr, c = col + dc;
    if (inside(r, c) && board[r * 8 + c] === knight) return true;
  }
  const king = bySeat === 0 ? CHESS_PIECE.KING : -CHESS_PIECE.KING;
  for (const [dr, dc] of KING_DELTAS) {
    const r = row + dr, c = col + dc;
    if (inside(r, c) && board[r * 8 + c] === king) return true;
  }
  const bishop = bySeat === 0 ? CHESS_PIECE.BISHOP : -CHESS_PIECE.BISHOP;
  const rook = bySeat === 0 ? CHESS_PIECE.ROOK : -CHESS_PIECE.ROOK;
  const queen = bySeat === 0 ? CHESS_PIECE.QUEEN : -CHESS_PIECE.QUEEN;
  for (const [directions, first, second] of [[DIAGONALS, bishop, queen], [ORTHOGONALS, rook, queen]]) {
    for (const [dr, dc] of directions) {
      let r = row + dr, c = col + dc;
      while (inside(r, c)) {
        const piece = board[r * 8 + c];
        if (piece) {
          if (piece === first || piece === second) return true;
          break;
        }
        r += dr; c += dc;
      }
    }
  }
  return false;
}

/** 查询指定一方是否正在被将军。 */
export function inCheck(position, seat = position.turn) {
  const kingSquare = findKing(position.board, seat);
  return kingSquare >= 0 && isSquareAttacked(position.board, kingSquare, 1 - seat);
}

function addPawnMove(moves, from, to, promotionRow) {
  if (rowOf(to) === promotionRow) {
    for (const promotion of PROMOTIONS) moves.push({ from, to, promotion });
  } else moves.push({ from, to });
}

function pseudoMoves(position) {
  const { board, turn, castling, epSquare } = position;
  const moves = [];
  const direction = turn === 0 ? -1 : 1;
  const startRow = turn === 0 ? 6 : 1;
  const promotionRow = turn === 0 ? 0 : 7;
  for (let from = 0; from < 64; from++) {
    const piece = board[from];
    if (!piece || seatOf(piece) !== turn) continue;
    const type = Math.abs(piece);
    const row = rowOf(from), col = colOf(from);
    if (type === CHESS_PIECE.PAWN) {
      const nextRow = row + direction;
      if (inside(nextRow, col) && !board[nextRow * 8 + col]) {
        const one = nextRow * 8 + col;
        addPawnMove(moves, from, one, promotionRow);
        const doubleRow = row + direction * 2;
        if (row === startRow && !board[doubleRow * 8 + col]) moves.push({ from, to: doubleRow * 8 + col });
      }
      for (const dc of [-1, 1]) {
        const captureCol = col + dc;
        if (!inside(nextRow, captureCol)) continue;
        const to = nextRow * 8 + captureCol;
        if ((board[to] && seatOf(board[to]) !== turn) || to === epSquare) addPawnMove(moves, from, to, promotionRow);
      }
      continue;
    }
    if (type === CHESS_PIECE.KNIGHT || type === CHESS_PIECE.KING) {
      const deltas = type === CHESS_PIECE.KNIGHT ? KNIGHT_DELTAS : KING_DELTAS;
      for (const [dr, dc] of deltas) {
        const r = row + dr, c = col + dc;
        if (!inside(r, c)) continue;
        const target = r * 8 + c;
        if (!board[target] || seatOf(board[target]) !== turn) moves.push({ from, to: target });
      }
      if (type === CHESS_PIECE.KING && col === 4 && row === (turn === 0 ? 7 : 0)) {
        const home = turn === 0 ? 60 : 4;
        const kingRight = turn === 0 ? CHESS_CASTLING.WHITE_KING : CHESS_CASTLING.BLACK_KING;
        const queenRight = turn === 0 ? CHESS_CASTLING.WHITE_QUEEN : CHESS_CASTLING.BLACK_QUEEN;
        const rook = turn === 0 ? 4 : -4;
        const enemy = 1 - turn;
        if ((castling & kingRight) && board[home] === piece && board[home + 3] === rook && !board[home + 1] && !board[home + 2]
          && !isSquareAttacked(board, home, enemy) && !isSquareAttacked(board, home + 1, enemy) && !isSquareAttacked(board, home + 2, enemy)) {
          moves.push({ from: home, to: home + 2 });
        }
        if ((castling & queenRight) && board[home] === piece && board[home - 4] === rook && !board[home - 1] && !board[home - 2] && !board[home - 3]
          && !isSquareAttacked(board, home, enemy) && !isSquareAttacked(board, home - 1, enemy) && !isSquareAttacked(board, home - 2, enemy)) {
          moves.push({ from: home, to: home - 2 });
        }
      }
      continue;
    }
    const directions = type === CHESS_PIECE.BISHOP ? DIAGONALS
      : type === CHESS_PIECE.ROOK ? ORTHOGONALS : [...DIAGONALS, ...ORTHOGONALS];
    for (const [dr, dc] of directions) {
      let r = row + dr, c = col + dc;
      while (inside(r, c)) {
        const to = r * 8 + c;
        if (!board[to]) moves.push({ from, to });
        else {
          if (seatOf(board[to]) !== turn) moves.push({ from, to });
          break;
        }
        r += dr; c += dc;
      }
    }
  }
  return moves;
}

function clearCornerRight(castling, square) {
  if (square === 63) return castling & ~CHESS_CASTLING.WHITE_KING;
  if (square === 56) return castling & ~CHESS_CASTLING.WHITE_QUEEN;
  if (square === 7) return castling & ~CHESS_CASTLING.BLACK_KING;
  if (square === 0) return castling & ~CHESS_CASTLING.BLACK_QUEEN;
  return castling;
}

/**
 * 推进已知合法动作而不计算将死、重复等终局。供同步搜索在热路径调用。
 * 该方法不会改动输入，history 数组只读共享给搜索节点。
 */
export function applyMoveUnchecked(position, move) {
  const board = position.board.slice();
  const moving = board[move.from];
  const captured = board[move.to];
  const movingType = Math.abs(moving);
  const turn = position.turn;
  let castling = position.castling;
  let epSquare = -1;
  let capture = captured !== 0;
  board[move.from] = 0;
  if (movingType === CHESS_PIECE.PAWN && move.to === position.epSquare && move.from % 8 !== move.to % 8 && !captured) {
    const capturedSquare = move.to + (turn === 0 ? 8 : -8);
    board[capturedSquare] = 0;
    capture = true;
  }
  board[move.to] = move.promotion ? (turn === 0 ? move.promotion : -move.promotion) : moving;
  if (movingType === CHESS_PIECE.KING) {
    if (turn === 0) castling &= ~(CHESS_CASTLING.WHITE_KING | CHESS_CASTLING.WHITE_QUEEN);
    else castling &= ~(CHESS_CASTLING.BLACK_KING | CHESS_CASTLING.BLACK_QUEEN);
    if (Math.abs(move.to - move.from) === 2) {
      if (move.to > move.from) {
        board[move.to - 1] = board[move.to + 1];
        board[move.to + 1] = 0;
      } else {
        board[move.to + 1] = board[move.to - 2];
        board[move.to - 2] = 0;
      }
    }
  }
  if (movingType === CHESS_PIECE.ROOK) castling = clearCornerRight(castling, move.from);
  if (captured && Math.abs(captured) === CHESS_PIECE.ROOK) castling = clearCornerRight(castling, move.to);
  if (movingType === CHESS_PIECE.PAWN && Math.abs(move.to - move.from) === 16) epSquare = (move.to + move.from) >> 1;
  return {
    board,
    turn: 1 - turn,
    ply: position.ply + 1,
    result: null,
    castling,
    epSquare,
    halfmove: movingType === CHESS_PIECE.PAWN || capture ? 0 : position.halfmove + 1,
    history: position.history,
  };
}

/** 对局规则用位置标识，包含易位权及可执行的过路兵权。 */
export function positionKey(position) {
  let ep = "-";
  if (position.epSquare >= 0) {
    const row = rowOf(position.epSquare);
    const col = colOf(position.epSquare);
    const sourceRow = row + (position.turn === 0 ? 1 : -1);
    for (const sourceCol of [col - 1, col + 1]) {
      if (!inside(sourceRow, sourceCol)) continue;
      const from = sourceRow * 8 + sourceCol;
      if (position.board[from] !== (position.turn === 0 ? 1 : -1)) continue;
      const next = applyMoveUnchecked(position, { from, to: position.epSquare });
      if (!inCheck(next, position.turn)) { ep = String(position.epSquare); break; }
    }
  }
  return position.board.join(",") + "|" + position.turn + "|" + position.castling + "|" + ep;
}

/** 列出所有不会令己王被将军的走法。 */
export function legalMoves(position) {
  if (!position || !Array.isArray(position.board) || position.board.length !== 64 || position.result) return [];
  const moves = pseudoMoves(position);
  const legal = [];
  for (const move of moves) {
    const next = applyMoveUnchecked(position, move);
    if (!inCheck(next, position.turn)) legal.push(move);
  }
  return legal;
}

function insufficientMaterial(board) {
  let bishops = 0;
  let knights = 0;
  let bishopColor = -1;
  for (let square = 0; square < 64; square++) {
    const type = Math.abs(board[square]);
    if (!type || type === CHESS_PIECE.KING) continue;
    if (type === CHESS_PIECE.KNIGHT) knights++;
    else if (type === CHESS_PIECE.BISHOP) {
      bishops++;
      const color = (rowOf(square) + colOf(square)) & 1;
      if (bishopColor === -1) bishopColor = color;
      else if (bishopColor !== color) return false;
    } else return false;
  }
  if (bishops === 0 && knights <= 1) return true;
  return knights === 0 && bishops > 0;
}

/** 检查常见的必然和棋子力不足局面。 */
export function isInsufficientMaterial(position) { return insufficientMaterial(position.board); }

function drawResult(reason) { return { winner: null, reason }; }

/** 推进已选合法动作并计算完整终局，输入状态保持不变。 */
export function play(position, move) {
  if (!position || position.result) throw new Error("当前局面已经结束");
  const canonical = legalMoves(position).find(candidate => moveKey(candidate) === moveKey(move || {}));
  if (!canonical) throw new Error("动作不合法");
  const next = applyMoveUnchecked(position, canonical);
  const key = positionKey(next);
  const irreversible = Math.abs(position.board[canonical.from]) === CHESS_PIECE.PAWN || position.board[canonical.to] !== 0
    || (Math.abs(position.board[canonical.from]) === CHESS_PIECE.PAWN && canonical.from % 8 !== canonical.to % 8 && canonical.to === position.epSquare);
  next.history = irreversible ? [key] : [...(Array.isArray(position.history) ? position.history : []), key];
  const replies = legalMoves(next);
  if (!replies.length) {
    next.result = inCheck(next) ? { winner: position.turn, reason: "将死" } : drawResult("逼和");
    return next;
  }
  if (next.halfmove >= 100) next.result = drawResult("五十回合规则");
  else {
    let count = 0;
    for (const prior of next.history) if (prior === key) count++;
    if (count >= 3) next.result = drawResult("三次重复局面");
    else if (insufficientMaterial(next.board)) next.result = drawResult("子力不足");
  }
  return next;
}
