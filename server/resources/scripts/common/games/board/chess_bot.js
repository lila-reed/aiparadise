/** 国际象棋本地搜索 Bot，不使用浏览器、Node 或第三方库。 */
import {
  applyMoveUnchecked,
  inCheck,
  isInsufficientMaterial,
  isSquareAttacked,
  legalMoves,
  positionKey,
} from "./chess.js";

const VALUE = [0, 100, 320, 335, 500, 930, 0];
const MATE = 32000;
const INF = 33000;
const MAX_QUIESCENCE = 12;
const TT_LIMIT = 72000;
const PIECE_INDEX = 64 * 13;
const zobrist = makeZobrist();
const ABORT_SEARCH = {};

function makeZobrist() {
  let seed = 0x5f3759df;
  function next() {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  }
  const pieceA = new Uint32Array(PIECE_INDEX);
  const pieceB = new Uint32Array(PIECE_INDEX);
  for (let i = 0; i < PIECE_INDEX; i++) { pieceA[i] = next(); pieceB[i] = next(); }
  const castleA = new Uint32Array(16), castleB = new Uint32Array(16);
  const epA = new Uint32Array(65), epB = new Uint32Array(65);
  const halfA = new Uint32Array(101), halfB = new Uint32Array(101);
  for (let i = 0; i < 16; i++) { castleA[i] = next(); castleB[i] = next(); }
  for (let i = 0; i < 65; i++) { epA[i] = next(); epB[i] = next(); }
  for (let i = 0; i <= 100; i++) { halfA[i] = next(); halfB[i] = next(); }
  return { pieceA, pieceB, castleA, castleB, epA, epB, halfA, halfB, sideA: next(), sideB: next() };
}

function hashPosition(position) {
  let a = 0, b = 0;
  for (let square = 0; square < 64; square++) {
    const piece = position.board[square];
    if (piece) {
      const index = (piece + 6) * 64 + square;
      a ^= zobrist.pieceA[index];
      b ^= zobrist.pieceB[index];
    }
  }
  a ^= zobrist.castleA[position.castling & 15] ^ zobrist.epA[position.epSquare + 1] ^ zobrist.halfA[Math.min(100, position.halfmove)];
  b ^= zobrist.castleB[position.castling & 15] ^ zobrist.epB[position.epSquare + 1] ^ zobrist.halfB[Math.min(100, position.halfmove)];
  if (position.turn) { a ^= zobrist.sideA; b ^= zobrist.sideB; }
  return (a >>> 0).toString(36) + "." + (b >>> 0).toString(36);
}

function packMove(move) { return move.from | (move.to << 6) | ((move.promotion || 0) << 12); }
function sameMove(a, b) { return !!a && !!b && packMove(a) === packMove(b); }

function pieceAt(position, square) { return position.board[square]; }
function captureValue(position, move) {
  const victim = pieceAt(position, move.to);
  if (victim) return VALUE[Math.abs(victim)];
  if (Math.abs(pieceAt(position, move.from)) === 1 && move.to === position.epSquare && (move.from & 7) !== (move.to & 7)) return VALUE[1];
  return 0;
}

function moveOrderScore(position, move, preferred, killers, quietHistory, ply) {
  if (sameMove(move, preferred)) return 2000000;
  const captured = captureValue(position, move);
  if (move.promotion) return 1000000 + VALUE[move.promotion] * 10 + captured;
  if (captured) return 800000 + captured * 16 - VALUE[Math.abs(pieceAt(position, move.from))];
  const packed = packMove(move);
  if (killers && killers[ply]) {
    if (killers[ply][0] === packed) return 700000;
    if (killers[ply][1] === packed) return 690000;
  }
  return quietHistory[packed] || 0;
}

function orderMoves(position, moves, preferred, killers, quietHistory, ply) {
  const scored = moves.map(move => ({ move, score: moveOrderScore(position, move, preferred, killers, quietHistory, ply) }));
  scored.sort((a, b) => b.score - a.score);
  return scored.map(item => item.move);
}

function evaluate(position) {
  const board = position.board;
  const material = [0, 0];
  const pawnFiles = [Array(8).fill(0), Array(8).fill(0)];
  const pieces = [[], []];
  let phaseUnits = 0;
  for (let square = 0; square < 64; square++) {
    const piece = board[square];
    if (!piece) continue;
    const side = piece > 0 ? 0 : 1;
    const type = Math.abs(piece);
    const row = square >> 3, col = square & 7;
    pieces[side].push({ square, row, col, type });
    material[side] += VALUE[type];
    if (type === 1) pawnFiles[side][col]++;
    else if (type === 2 || type === 3) phaseUnits += 1;
    else if (type === 4) phaseUnits += 2;
    else if (type === 5) phaseUnits += 4;
  }
  const endgame = 1 - Math.min(24, phaseUnits) / 24;
  let score = material[0] - material[1];
  for (let side = 0; side < 2; side++) {
    const sign = side === 0 ? 1 : -1;
    let bishops = 0;
    for (const item of pieces[side]) {
      const { row, col, type } = item;
      const advance = side === 0 ? 7 - row : row;
      const center = 7 - (Math.abs(3.5 - row) + Math.abs(3.5 - col));
      if (type === 1) {
        score += sign * (advance * 7 + center * 1.2);
        let passed = true;
        for (let enemyCol = Math.max(0, col - 1); enemyCol <= Math.min(7, col + 1); enemyCol++) {
          for (let enemyRow = 0; enemyRow < 8; enemyRow++) {
            const enemy = board[enemyRow * 8 + enemyCol];
            if (enemy === (side === 0 ? -1 : 1) && (side === 0 ? enemyRow < row : enemyRow > row)) passed = false;
          }
        }
        if (passed) score += sign * (10 + advance * advance * 2.2);
        if (!pawnFiles[side][col - 1] && !pawnFiles[side][col + 1]) score -= sign * 11;
        if (pawnFiles[side][col] > 1) score -= sign * (pawnFiles[side][col] - 1) * 12;
      } else if (type === 2) score += sign * (center * 8 + advance * 2);
      else if (type === 3) { score += sign * (center * 4 + advance * 1.5); bishops++; }
      else if (type === 4) {
        score += sign * (advance * 2 + (pawnFiles[0][col] + pawnFiles[1][col] === 0 ? 14 : pawnFiles[side][col] === 0 ? 7 : 0));
        if (advance === 6) score += sign * 12;
      } else if (type === 5) score += sign * center * (1.8 + endgame * 2);
      else if (type === 6) {
        score += sign * (center * (endgame * 8 - (1 - endgame) * 4));
        if (endgame < 0.7) {
          const shieldRow = row + (side === 0 ? -1 : 1);
          let shield = 0;
          for (let shieldCol = Math.max(0, col - 1); shieldCol <= Math.min(7, col + 1); shieldCol++) {
            if (shieldRow >= 0 && shieldRow < 8 && board[shieldRow * 8 + shieldCol] === (side === 0 ? 1 : -1)) shield++;
          }
          score += sign * shield * 9;
          const zone = [[row - 1, col - 1], [row - 1, col], [row - 1, col + 1], [row, col - 1], [row, col + 1], [row + 1, col - 1], [row + 1, col], [row + 1, col + 1]];
          let pressure = 0;
          for (const [r, c] of zone) if (r >= 0 && r < 8 && c >= 0 && c < 8 && isSquareAttacked(board, r * 8 + c, 1 - side)) pressure++;
          score -= sign * pressure * (5 + (24 - phaseUnits) * 0.18);
        }
      }
    }
    if (bishops >= 2) score += sign * 28;
  }
  return (position.turn === 0 ? score : -score) + 9;
}

function noisyMoves(position, moves) {
  return moves.filter(move => captureValue(position, move) || move.promotion);
}

function chooseProfile(level, timeMs) {
  const normalized = level === "easy" || level === "normal" ? level : "expert";
  const requested = Number.isFinite(timeMs) ? Math.max(1, Math.floor(timeMs)) : 1200;
  if (normalized === "easy") return { maxDepth: 2, budget: Math.min(requested, 90) };
  if (normalized === "normal") return { maxDepth: 8, budget: Math.min(requested, 650) };
  return { maxDepth: 64, budget: requested };
}

/**
 * 在调用线程内同步完成迭代加深搜索。超时或节点额度耗尽时返回最近一次
 * 完整迭代的结果，因此即使预算很低也会返回一条合法走法。
 */
export function chooseMove(position, { level = "expert", timeMs = 1200, nodeLimit } = {}) {
  if (!position || position.result || !Array.isArray(position.board) || position.board.length !== 64) return null;
  if (position.halfmove >= 100 || isInsufficientMaterial(position)) return null;
  const rootMoves = legalMoves(position);
  if (!rootMoves.length) return null;
  const profile = chooseProfile(level, timeMs);
  const now = () => typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
  const deadline = now() + profile.budget;
  const fixedNodeLimit = Number.isFinite(nodeLimit);
  const maxNodes = fixedNodeLimit ? Math.max(1, Math.floor(nodeLimit)) : Infinity;
  const context = {
    nodes: 0,
    repetitionHits: 0,
    killers: [],
    quietHistory: Object.create(null),
    table: new Map(),
    stop() {
      this.nodes++;
      if (this.nodes > maxNodes || (!fixedNodeLimit && (this.nodes & 31) === 0 && now() >= deadline)) throw ABORT_SEARCH;
    },
  };
  const rootKey = positionKey(position);
  const repetition = new Map();
  for (const key of Array.isArray(position.history) ? position.history : [rootKey]) repetition.set(key, (repetition.get(key) || 0) + 1);
  if (!repetition.has(rootKey)) repetition.set(rootKey, 1);
  if (repetition.get(rootKey) >= 3) return null;
  let bestMove = rootMoves[0];
  let preferred = null;

  function addRepetition(key) {
    const oldCount = repetition.get(key) || 0;
    repetition.set(key, oldCount + 1);
    return oldCount;
  }
  function removeRepetition(key, oldCount) {
    if (oldCount) repetition.set(key, oldCount);
    else repetition.delete(key);
  }
  function repeatedDraw(key) { return (repetition.get(key) || 0) >= 3; }

  function quiescence(pos, alpha, beta, ply, qDepth, key) {
    context.stop();
    const checked = inCheck(pos);
    const repetitionDraw = repeatedDraw(key);
    if (pos.halfmove >= 100 || isInsufficientMaterial(pos) || repetitionDraw) {
      const terminalMoves = legalMoves(pos);
      if (!terminalMoves.length) return checked ? -MATE + ply : 0;
      if (repetitionDraw) context.repetitionHits++;
      return 0;
    }
    const standPat = evaluate(pos);
    if (!checked) {
      if (standPat >= beta) return beta;
      if (standPat > alpha) alpha = standPat;
      if (qDepth >= MAX_QUIESCENCE) return alpha;
    }
    const allMoves = legalMoves(pos);
    if (!allMoves.length) return checked ? -MATE + ply : 0;
    const moves = checked ? allMoves : noisyMoves(pos, allMoves);
    const ordered = orderMoves(pos, moves, null, context.killers, context.quietHistory, ply);
    for (const move of ordered) {
      const child = applyMoveUnchecked(pos, move);
      const childKey = positionKey(child);
      const oldCount = addRepetition(childKey);
      let score;
      if (oldCount >= 2) { context.repetitionHits++; score = 0; }
      else score = -quiescence(child, -beta, -alpha, ply + 1, qDepth + 1, childKey);
      removeRepetition(childKey, oldCount);
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  function negamax(pos, depth, alpha, beta, ply, extensionCount, key) {
    context.stop();
    if (depth <= 0) return quiescence(pos, alpha, beta, ply, 0, key);
    const checked = inCheck(pos);
    const repetitionDraw = repeatedDraw(key);
    if (pos.halfmove >= 100 || isInsufficientMaterial(pos) || repetitionDraw) {
      const terminalMoves = legalMoves(pos);
      if (!terminalMoves.length) return checked ? -MATE + ply : 0;
      if (repetitionDraw) context.repetitionHits++;
      return 0;
    }
    if (checked && extensionCount < 1) { depth++; extensionCount++; }
    const originalAlpha = alpha;
    const ttKey = hashPosition(pos);
    const pathDependent = (repetition.get(key) || 0) > 1;
    const entry = pathDependent ? null : context.table.get(ttKey);
    let ttMove = null;
    if (entry) {
      ttMove = entry.move;
      if (entry.depth >= depth) {
        const score = Math.abs(entry.score) > MATE - 1000 ? entry.score + (entry.score < 0 ? ply : -ply) : entry.score;
        if (entry.flag === 0) return score;
        if (entry.flag === 1 && score >= beta) return score;
        if (entry.flag === 2 && score <= alpha) return score;
      }
    }
    const moves = legalMoves(pos);
    if (!moves.length) return checked ? -MATE + ply : 0;
    const ordered = orderMoves(pos, moves, ttMove, context.killers, context.quietHistory, ply);
    let best = -INF;
    let bestHere = null;
    const repetitionHitsBefore = context.repetitionHits;
    for (const move of ordered) {
      const child = applyMoveUnchecked(pos, move);
      const childKey = positionKey(child);
      const oldCount = addRepetition(childKey);
      let score;
      if (oldCount >= 2) { context.repetitionHits++; score = 0; }
      else score = -negamax(child, depth - 1, -beta, -alpha, ply + 1, extensionCount, childKey);
      removeRepetition(childKey, oldCount);
      if (score > best) { best = score; bestHere = move; }
      if (score > alpha) alpha = score;
      if (alpha >= beta) {
        if (!captureValue(pos, move) && !move.promotion) {
          const packed = packMove(move);
          const killers = context.killers[ply] || (context.killers[ply] = [0, 0]);
          if (killers[0] !== packed) { killers[1] = killers[0]; killers[0] = packed; }
          context.quietHistory[packed] = Math.min(50000, (context.quietHistory[packed] || 0) + depth * depth);
        }
        break;
      }
    }
    if (!pathDependent && context.repetitionHits === repetitionHitsBefore) {
      const flag = best <= originalAlpha ? 2 : best >= beta ? 1 : 0;
      const storedScore = Math.abs(best) > MATE - 1000 ? best + (best < 0 ? -ply : ply) : best;
      context.table.set(ttKey, { depth, score: storedScore, flag, move: bestHere });
      if (context.table.size > TT_LIMIT) context.table.clear();
    }
    return best;
  }

  const orderedRoot = orderMoves(position, rootMoves, preferred, context.killers, context.quietHistory, 0);
  bestMove = orderedRoot[0];
  for (let depth = 1; depth <= profile.maxDepth; depth++) {
    try {
      let iterationBest = null;
      let iterationScore = -INF;
      let alpha = -INF;
      const moves = orderMoves(position, rootMoves, preferred, context.killers, context.quietHistory, 0);
      for (const move of moves) {
        context.stop();
        const child = applyMoveUnchecked(position, move);
        const childKey = positionKey(child);
        const oldCount = addRepetition(childKey);
        let score;
        if (oldCount >= 2) { context.repetitionHits++; score = 0; }
        else score = -negamax(child, depth - 1, -INF, -alpha, 1, 0, childKey);
        removeRepetition(childKey, oldCount);
        if (score > iterationScore) { iterationScore = score; iterationBest = move; }
        if (score > alpha) alpha = score;
      }
      if (iterationBest) { bestMove = iterationBest; preferred = iterationBest; }
      if (Math.abs(iterationScore) >= MATE - 100) break;
    } catch (error) {
      if (error !== ABORT_SEARCH) throw error;
      break;
    }
  }
  return { from: bestMove.from, to: bestMove.to, ...(bestMove.promotion ? { promotion: bestMove.promotion } : {}) };
}
