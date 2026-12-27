import {
  PIECE,
  generateLegalMovesOnBoard,
  inCheckOnBoard,
  makeMoveOnBoard,
  unmakeMoveOnBoard,
} from './xiangqi.js';

const MATERIAL = [0, 20000, 125, 135, 430, 900, 470, 105];
const MATE = 30000;
const MATE_THRESHOLD = MATE - 1000;
const MAX_QUIESCENCE_PLY = 7;
const MAX_TABLE_ENTRIES = 90000;
const HASH_A = new Uint32Array(90 * 15);
const HASH_B = new Uint32Array(90 * 15);
let randomSeed = 0x9e3779b9;

function nextRandom() {
  randomSeed ^= randomSeed << 13;
  randomSeed ^= randomSeed >>> 17;
  randomSeed ^= randomSeed << 5;
  return randomSeed >>> 0;
}
for (let index = 0; index < HASH_A.length; index += 1) {
  HASH_A[index] = nextRandom();
  HASH_B[index] = nextRandom();
}
const TURN_HASH_A = nextRandom();
const TURN_HASH_B = nextRandom();

function pieceIndex(piece) { return piece + 7; }
function hashPiece(table, square, piece) { return table[square * 15 + pieceIndex(piece)]; }
function hashPosition(board, turn) {
  let first = turn ? TURN_HASH_A : 0;
  let second = turn ? TURN_HASH_B : 0;
  for (let square = 0; square < board.length; square += 1) {
    const piece = board[square];
    first ^= hashPiece(HASH_A, square, piece);
    second ^= hashPiece(HASH_B, square, piece);
  }
  return [first >>> 0, second >>> 0];
}
function hashMove(hash, move, movingPiece, captured) {
  return [
    (hash[0] ^ hashPiece(HASH_A, move.from, movingPiece) ^ hashPiece(HASH_A, move.from, 0)
      ^ hashPiece(HASH_A, move.to, captured) ^ hashPiece(HASH_A, move.to, movingPiece) ^ TURN_HASH_A) >>> 0,
    (hash[1] ^ hashPiece(HASH_B, move.from, movingPiece) ^ hashPiece(HASH_B, move.from, 0)
      ^ hashPiece(HASH_B, move.to, captured) ^ hashPiece(HASH_B, move.to, movingPiece) ^ TURN_HASH_B) >>> 0,
  ];
}
function hashKey(hash) { return `${hash[0]}:${hash[1]}`; }

/** 把可序列化规则历史中的棋盘键还原成搜索键。 */
function historicalHash(key) {
  if (typeof key !== 'string') return null;
  const separator = key.indexOf('|');
  if (separator < 1) return null;
  const turn = Number(key.slice(0, separator));
  if (turn !== 0 && turn !== 1) return null;
  const board = key.slice(separator + 1).split(',').map(Number);
  if (board.length !== 90 || board.some(piece => !Number.isInteger(piece) || Math.abs(piece) > 7)) return null;
  return hashKey(hashPosition(board, turn));
}

/** 搜索历史从最近一次吃子或保存记录开始，末尾始终对应根局面。 */
function buildPathRecords(position, rootHash) {
  const records = [];
  for (const item of position.history ?? []) {
    const key = historicalHash(item.key);
    if (key) records.push({ key, seat: item.seat, gaveCheck: Boolean(item.gaveCheck) });
  }
  const current = hashKey(rootHash);
  if (records.at(-1)?.key !== current) records.push({ key: current, seat: null, gaveCheck: false });
  return records;
}

function appendPathRecord(context, record) {
  const index = context.pathRecords.length;
  context.pathRecords.push(record);
  const occurrences = context.positionOccurrences.get(record.key) ?? [];
  occurrences.push(index);
  context.positionOccurrences.set(record.key, occurrences);
}

function popPathRecord(context) {
  const record = context.pathRecords.pop();
  const occurrences = context.positionOccurrences.get(record.key);
  occurrences.pop();
  if (occurrences.length === 0) context.positionOccurrences.delete(record.key);
}

function sideOf(piece) { return piece > 0 ? 0 : 1; }
function rowOf(square) { return Math.floor(square / 9); }
function colOf(square) { return square % 9; }

/** 用轻量子力、位置与活动度评价红方优势。 */
function evaluate(board, turn) {
  let score = 0;
  let redDefenders = 0;
  let blackDefenders = 0;
  for (let square = 0; square < board.length; square += 1) {
    const piece = board[square];
    if (piece === 0) continue;
    const seat = sideOf(piece);
    const kind = Math.abs(piece);
    const row = rowOf(square);
    const col = colOf(square);
    const progress = seat === 0 ? 9 - row : row;
    let value = MATERIAL[kind];
    if (kind === PIECE.GENERAL) {
      if (seat === 0) redDefenders += 0;
      else blackDefenders += 0;
      // 将帅留在宫内时获得小幅稳定性奖励。
      value += (seat === 0 ? 9 - row : row) * 2;
    } else if (kind === PIECE.ADVISOR) {
      if (seat === 0) redDefenders += 1;
      else blackDefenders += 1;
      value += 16 - Math.abs(4 - col) * 4;
    } else if (kind === PIECE.ELEPHANT) {
      if (seat === 0) redDefenders += 1;
      else blackDefenders += 1;
      value += 12 - Math.abs(4 - col) * 2;
    } else if (kind === PIECE.HORSE) {
      value += 16 - (Math.abs(4 - col) + Math.abs(4.5 - row)) * 4 + Math.min(progress, 5) * 3;
      // 马从底线出动、占据中腹后更容易参与攻守。
      if (progress === 0) value -= 12;
      else if (progress >= 2 && progress <= 5) value += 10;
    } else if (kind === PIECE.CHARIOT) {
      value += Math.min(progress, 5) * 2;
      if (progress >= 4) value += 8;
      // 直线空道令车更活跃，阻挡点之前也可走到。
      for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let r = row + dr;
        let c = col + dc;
        while (r >= 0 && r < 10 && c >= 0 && c < 9 && board[r * 9 + c] === 0) {
          value += 2;
          r += dr;
          c += dc;
        }
      }
    } else if (kind === PIECE.CANNON) {
      value += 10 - Math.abs(4 - col) * 2 + Math.min(progress, 5) * 2;
      // 炮在中路或中前线更容易形成架炮与牵制。
      if (col === 4) value += 6;
      if (progress >= 2 && progress <= 4) value += 8;
    } else if (kind === PIECE.SOLDIER) {
      value += Math.min(progress, 6) * 12;
      if (progress >= 5) value += 14;
      value += 8 - Math.abs(4 - col) * 2;
    }
    score += seat === 0 ? value : -value;
  }
  score += (redDefenders - blackDefenders) * 18;
  if (inCheckOnBoard(board, turn)) score += turn === 0 ? -28 : 28;
  return turn === 0 ? score : -score;
}

function capturedValue(piece) { return piece === 0 ? 0 : MATERIAL[Math.abs(piece)]; }

function moveOrderScore(board, move, ttMove, killers, history, ply) {
  if (ttMove && move.from === ttMove.from && move.to === ttMove.to) return 2_000_000;
  const captured = board[move.to];
  const moving = board[move.from];
  if (captured !== 0) return 1_000_000 + capturedValue(captured) * 16 - MATERIAL[Math.abs(moving)];
  if (killers?.[ply]?.[0] && killers[ply][0].from === move.from && killers[ply][0].to === move.to) return 900_000;
  if (killers?.[ply]?.[1] && killers[ply][1].from === move.from && killers[ply][1].to === move.to) return 800_000;
  return history[move.from * 90 + move.to] ?? 0;
}

function orderedMoves(board, moves, ttMove, killers, history, ply) {
  return moves.map((move) => ({ move, score: moveOrderScore(board, move, ttMove, killers, history, ply) }))
    .sort((left, right) => right.score - left.score).map((item) => item.move);
}

function recordKiller(context, ply, move) {
  const pair = context.killers[ply] ?? (context.killers[ply] = [null, null]);
  if (pair[0] && pair[0].from === move.from && pair[0].to === move.to) return;
  pair[1] = pair[0];
  pair[0] = { from: move.from, to: move.to };
}

function stopRequested(context) {
  if (context.aborted) return true;
  if (context.nodes >= context.nodeLimit) {
    context.aborted = true;
    return true;
  }
  if ((context.nodes & 127) !== 0) return false;
  if (Date.now() >= context.deadline) {
    context.aborted = true;
    return true;
  }
  return false;
}

function repetitionScore(context, hash, turn, ply) {
  const key = hashKey(hash);
  const occurrences = context.positionOccurrences.get(key) ?? [];
  if (occurrences.length < 3) return null;
  context.repetitionEpoch += 1;
  const cycleStart = occurrences[occurrences.length - 3];
  const cycleEnd = occurrences[occurrences.length - 1];
  const hasMove = [false, false];
  const alwaysChecks = [true, true];
  for (let index = cycleStart + 1; index <= cycleEnd; index += 1) {
    const record = context.pathRecords[index];
    if (record.seat !== 0 && record.seat !== 1) continue;
    hasMove[record.seat] = true;
    if (!record.gaveCheck) alwaysChecks[record.seat] = false;
  }
  const redPerpetual = hasMove[0] && alwaysChecks[0];
  const blackPerpetual = hasMove[1] && alwaysChecks[1];
  if (redPerpetual && !blackPerpetual) return turn === 1 ? MATE - ply : -MATE + ply;
  if (blackPerpetual && !redPerpetual) return turn === 0 ? MATE - ply : -MATE + ply;
  if (redPerpetual && blackPerpetual) return 0;
  // 适度 contempt 让领先方继续争胜，也让落后方愿意保住和局。
  return turn === context.rootTurn ? context.drawBias : -context.drawBias;
}

function storeTable(context, key, depth, score, flag, move, ply) {
  if (context.table.size >= MAX_TABLE_ENTRIES) {
    // 只清空浅层缓存，不影响正确性。
    context.table.clear();
  }
  const normalized = score > MATE_THRESHOLD ? score + ply : score < -MATE_THRESHOLD ? score - ply : score;
  context.table.set(key, { depth, score: normalized, flag, move: move ? { from: move.from, to: move.to } : null });
}

function tableScore(entry, ply) {
  return entry.score > MATE_THRESHOLD ? entry.score - ply : entry.score < -MATE_THRESHOLD ? entry.score + ply : entry.score;
}

function quiescence(board, turn, alpha, beta, ply, qply, context, hash) {
  context.nodes += 1;
  if (stopRequested(context)) return 0;
  const repeated = repetitionScore(context, hash, turn, ply);
  if (repeated !== null) return repeated;
  const checked = inCheckOnBoard(board, turn);
  const standing = evaluate(board, turn);
  if (!checked) {
    if (standing >= beta) return beta;
    if (standing > alpha) alpha = standing;
    if (qply >= MAX_QUIESCENCE_PLY) return alpha;
  }
  const moves = generateLegalMovesOnBoard(board, turn);
  if (moves.length === 0) return -MATE + ply;
  const ordered = orderedMoves(board, moves, null, context.killers, context.history, ply);
  for (const move of ordered) {
    const movingPiece = board[move.from];
    const captured = board[move.to];
    if (!checked && captured === 0 && qply >= 2) continue;
    const childHash = hashMove(hash, move, movingPiece, captured);
    makeMoveOnBoard(board, move);
    const givesCheck = inCheckOnBoard(board, 1 - turn);
    if (!checked && captured === 0 && !givesCheck) {
      unmakeMoveOnBoard(board, move, movingPiece, captured);
      continue;
    }
    const key = hashKey(childHash);
    appendPathRecord(context, { key, seat: turn, gaveCheck: givesCheck });
    const score = -quiescence(board, 1 - turn, -beta, -alpha, ply + 1, qply + 1, context, childHash);
    popPathRecord(context);
    unmakeMoveOnBoard(board, move, movingPiece, captured);
    if (context.aborted) return 0;
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

function negamax(board, turn, depth, alpha, beta, ply, extensions, noCapturePly, context, hash) {
  context.nodes += 1;
  if (stopRequested(context)) return 0;
  const repeated = repetitionScore(context, hash, turn, ply);
  if (repeated !== null) return repeated;
  if (noCapturePly >= 120) return turn === context.rootTurn ? context.drawBias : -context.drawBias;
  const checked = inCheckOnBoard(board, turn);
  if (checked && extensions < 2) {
    depth += 1;
    extensions += 1;
  }
  if (depth <= 0) return quiescence(board, turn, alpha, beta, ply, 0, context, hash);

  const originalAlpha = alpha;
  const repetitionEpoch = context.repetitionEpoch;
  const key = `${hashKey(hash)}:${Math.min(120, noCapturePly)}`;
  const entry = context.table.get(key);
  let ttMove = null;
  if (entry) {
    ttMove = entry.move;
    if (entry.depth >= depth) {
      const score = tableScore(entry, ply);
      if (entry.flag === 0) return score;
      if (entry.flag === 1 && score >= beta) return score;
      if (entry.flag === 2 && score <= alpha) return score;
    }
  }

  const moves = generateLegalMovesOnBoard(board, turn);
  if (moves.length === 0) return -MATE + ply;
  const ordered = orderedMoves(board, moves, ttMove, context.killers, context.history, ply);
  let bestScore = -MATE;
  let bestMove = null;
  let searched = 0;
  for (const move of ordered) {
    const movingPiece = board[move.from];
    const captured = board[move.to];
    const childHash = hashMove(hash, move, movingPiece, captured);
    makeMoveOnBoard(board, move);
    const keyChild = hashKey(childHash);
    const givesCheck = inCheckOnBoard(board, 1 - turn);
    appendPathRecord(context, { key: keyChild, seat: turn, gaveCheck: givesCheck });
    const nextNoCapture = captured === 0 ? noCapturePly + 1 : 0;
    let score;
    if (searched === 0) {
      score = -negamax(board, 1 - turn, depth - 1, -beta, -alpha, ply + 1, extensions, nextNoCapture, context, childHash);
    } else {
      // PVS 窄窗先验，发现有竞争力时再重新搜索完整窗口。
      score = -negamax(board, 1 - turn, depth - 1, -alpha - 1, -alpha, ply + 1, extensions, nextNoCapture, context, childHash);
      if (!context.aborted && score > alpha && score < beta) {
        score = -negamax(board, 1 - turn, depth - 1, -beta, -alpha, ply + 1, extensions, nextNoCapture, context, childHash);
      }
    }
    popPathRecord(context);
    unmakeMoveOnBoard(board, move, movingPiece, captured);
    if (context.aborted) return 0;
    searched += 1;
    if (score > bestScore) {
      bestScore = score;
      bestMove = move;
    }
    if (score > alpha) alpha = score;
    if (alpha >= beta) {
      if (captured === 0) {
        recordKiller(context, ply, move);
        const historyIndex = move.from * 90 + move.to;
        context.history[historyIndex] = Math.min(12000, (context.history[historyIndex] ?? 0) + depth * depth);
      }
      break;
    }
  }
  const flag = bestScore <= originalAlpha ? 2 : bestScore >= beta ? 1 : 0;
  if (context.repetitionEpoch === repetitionEpoch) storeTable(context, key, depth, bestScore, flag, bestMove, ply);
  return bestScore;
}

/**
 * 搜索并同步返回一条合法着法。难度控制最大迭代深度，时间与节点上限均软中断。
 * 搜索只在副本棋盘上操作，不会修改传入局面。
 */
export function chooseMove(position, { level = 'expert', timeMs = 1200, nodeLimit } = {}) {
  if (!position || position.result) return null;
  const board = position.board.slice();
  const rootMoves = generateLegalMovesOnBoard(board, position.turn);
  if (rootMoves.length === 0) return null;
  const fallback = rootMoves[0];
  const budget = Number.isFinite(timeMs) ? Math.max(1, Math.min(30000, timeMs)) : 1200;
  const maxDepth = level === 'easy' ? 2 : level === 'normal' ? 6 : 40;
  const context = {
    deadline: Date.now() + budget,
    nodeLimit: Number.isFinite(nodeLimit) ? Math.max(1, nodeLimit) : Infinity,
    nodes: 0,
    aborted: false,
    table: new Map(),
    killers: [],
    history: new Int32Array(90 * 90),
    repetitionEpoch: 0,
  };
  const rootHash = hashPosition(board, position.turn);
  const rootHashKey = `${hashKey(rootHash)}:${Math.min(120, position.noCapturePly ?? 0)}`;
  const rootStatic = evaluate(board, position.turn);
  context.rootTurn = position.turn;
  context.drawBias = rootStatic > 120
    ? -Math.min(80, Math.floor(rootStatic / 10))
    : rootStatic < -120 ? Math.min(80, Math.floor(-rootStatic / 10)) : 0;
  context.pathRecords = buildPathRecords(position, rootHash);
  context.positionOccurrences = new Map();
  for (let index = 0; index < context.pathRecords.length; index += 1) {
    const key = context.pathRecords[index].key;
    const occurrences = context.positionOccurrences.get(key) ?? [];
    occurrences.push(index);
    context.positionOccurrences.set(key, occurrences);
  }
  let bestMove = fallback;

  for (let depth = 1; depth <= maxDepth; depth += 1) {
    if (Date.now() >= context.deadline || context.nodes >= context.nodeLimit) break;
    let alpha = -MATE;
    const beta = MATE;
    let iterationBest = null;
    let iterationScore = -MATE;
    const iterationRepetitionEpoch = context.repetitionEpoch;
    const ttEntry = context.table.get(rootHashKey);
    const ordered = orderedMoves(board, rootMoves, ttEntry?.move ?? bestMove, context.killers, context.history, 0);
    for (const move of ordered) {
      const movingPiece = board[move.from];
      const captured = board[move.to];
      const childHash = hashMove(rootHash, move, movingPiece, captured);
      makeMoveOnBoard(board, move);
      const keyChild = hashKey(childHash);
      const givesCheck = inCheckOnBoard(board, 1 - position.turn);
      appendPathRecord(context, { key: keyChild, seat: position.turn, gaveCheck: givesCheck });
      const score = -negamax(board, 1 - position.turn, depth - 1, -beta, -alpha, 1, 0,
        captured === 0 ? (position.noCapturePly ?? 0) + 1 : 0, context, childHash);
      popPathRecord(context);
      unmakeMoveOnBoard(board, move, movingPiece, captured);
      if (context.aborted) break;
      if (score > iterationScore) {
        iterationScore = score;
        iterationBest = move;
      }
      if (score > alpha) alpha = score;
    }
    if (context.aborted || !iterationBest) break;
    bestMove = { from: iterationBest.from, to: iterationBest.to };
    if (context.repetitionEpoch === iterationRepetitionEpoch) storeTable(context, rootHashKey, depth, iterationScore, 0, bestMove, 0);
    if (Math.abs(iterationScore) >= MATE_THRESHOLD) break;
  }
  return { from: bestMove.from, to: bestMove.to };
}
