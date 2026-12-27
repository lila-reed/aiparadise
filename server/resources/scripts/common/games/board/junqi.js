import { shuffleDeck } from "../shared/shuffle.js";

const ROWS = 12;
const COLUMNS = 5;
const CELL_COUNT = ROWS * COLUMNS;
const UNKNOWN = 99;
const MAX_QUIET_PLIES = 60;

/** 棋子编号 1..12 分别为军旗、地雷、炸弹、工兵、排长至司令。 */
export const PIECE_NAMES = Object.freeze([
  "空", "军旗", "地雷", "炸弹", "工兵", "排长", "连长", "营长", "团长", "旅长", "师长", "军长", "司令",
]);

/** 每方各棋子的标准数量，数组下标就是棋子编号。 */
export const PIECE_COUNTS = Object.freeze([0, 1, 3, 2, 3, 3, 3, 2, 2, 2, 2, 1, 1]);

/** 标准棋盘行营，按 row * 5 + column 编号。 */
export const CAMPS = Object.freeze([
  11, 13, 17, 21, 23,
  36, 38, 42, 46, 48,
]);

/** 标准棋盘大本营，翻棋中按普通点位处理。 */
export const HEADQUARTERS = Object.freeze([1, 3, 56, 58]);

function cell(row, column) {
  return row * COLUMNS + column;
}

function edgeKey(from, to) {
  return from < to ? `${from}:${to}` : `${to}:${from}`;
}

function buildRoads() {
  const edges = new Map();
  for (let row = 0; row < ROWS; row += 1) {
    for (let column = 0; column < COLUMNS; column += 1) {
      const from = cell(row, column);
      if (column + 1 < COLUMNS) {
        const to = cell(row, column + 1);
        edges.set(edgeKey(from, to), Object.freeze([from, to]));
      }
      if (row + 1 < ROWS && !(row === 5 && (column === 1 || column === 3))) {
        const to = cell(row + 1, column);
        edges.set(edgeKey(from, to), Object.freeze([from, to]));
      }
    }
  }

  for (const camp of CAMPS) {
    const row = Math.floor(camp / COLUMNS);
    const column = camp % COLUMNS;
    for (let rowDelta = -1; rowDelta <= 1; rowDelta += 1) {
      for (let columnDelta = -1; columnDelta <= 1; columnDelta += 1) {
        if (rowDelta === 0 || columnDelta === 0) continue;
        const nextRow = row + rowDelta;
        const nextColumn = column + columnDelta;
        if (nextRow < 0 || nextRow >= ROWS || nextColumn < 0 || nextColumn >= COLUMNS) continue;
        const to = cell(nextRow, nextColumn);
        edges.set(edgeKey(camp, to), Object.freeze([camp, to]));
      }
    }
  }
  return Object.freeze([...edges.values()]);
}

function buildRails() {
  const edges = new Map();
  const addEdge = (from, to) => edges.set(edgeKey(from, to), Object.freeze([from, to]));

  // 每个半场靠外侧第二行和靠前线第六行各有横向铁路。
  for (const row of [1, 5, 6, 10]) {
    for (let column = 0; column < COLUMNS - 1; column += 1) {
      addEdge(cell(row, column), cell(row, column + 1));
    }
  }

  // 外侧两条纵向铁路贯穿中线，中心列只连接两侧前线。
  for (const column of [0, 4]) {
    for (let row = 1; row < 10; row += 1) {
      addEdge(cell(row, column), cell(row + 1, column));
    }
  }
  addEdge(cell(5, 2), cell(6, 2));
  return Object.freeze([...edges.values()]);
}

/** 公路一步边，含行营周边的斜向连接。 */
export const ROADS = buildRoads();
/** 铁路边，供直行和工兵铁路路径共用。 */
export const RAILS = buildRails();

const CAMP_SET = new Set(CAMPS);
const RAIL_SET = new Set(RAILS.map(([from, to]) => edgeKey(from, to)));
const ROAD_ADJACENCY = Array.from({ length: CELL_COUNT }, () => []);
const RAIL_ADJACENCY = Array.from({ length: CELL_COUNT }, () => []);
for (const [from, to] of ROADS) {
  // 铁路也允许走一站。相邻站点交给铁路生成器，避免同一手在两个列表中重复。
  if (RAIL_SET.has(edgeKey(from, to))) continue;
  ROAD_ADJACENCY[from].push(to);
  ROAD_ADJACENCY[to].push(from);
}
for (const [from, to] of RAILS) {
  RAIL_ADJACENCY[from].push(to);
  RAIL_ADJACENCY[to].push(from);
}

/** 每趟直行铁路都从相邻车站开始，到转弯或尽头为止。 */
const STRAIGHT_LINES = RAIL_ADJACENCY.map((neighbors, from) => neighbors.map(neighbor => {
  const step = neighbor - from;
  const line = [neighbor];
  while (RAIL_ADJACENCY[line.at(-1)].includes(line.at(-1) + step)) line.push(line.at(-1) + step);
  return line;
}));

/** 只编码公开棋盘和轮次，在安静回合中识别原地往返。 */
export function positionKey(position) {
  return String.fromCharCode(position.turn, ...position.board);
}

function copyArrays(position, includeClosed) {
  const copy = {
    board: position.board.slice(),
    turn: position.turn,
    ply: position.ply,
    result: position.result ? { ...position.result } : null,
    revealedCounts: position.revealedCounts.map((counts) => counts.slice()),
    casualties: position.casualties.map((counts) => counts.slice()),
    quietPly: position.quietPly ?? 0,
    quietHistory: position.quietHistory?.slice() ?? [],
    lastAction: position.lastAction ? { ...position.lastAction } : null,
    lastBattle: position.lastBattle ? { ...position.lastBattle } : null,
  };
  if (includeClosed && Array.isArray(position.closed)) copy.closed = position.closed.slice();
  return copy;
}

function assertPosition(position) {
  if (!position || !Array.isArray(position.board) || position.board.length !== CELL_COUNT) {
    throw new TypeError("军棋局面必须包含 60 个普通数字棋位。");
  }
  if (position.turn !== 0 && position.turn !== 1) throw new TypeError("军棋当前行动方必须是 0 或 1。");
}

function sideOf(piece) {
  return piece > 0 ? 0 : 1;
}

function typeOf(piece) {
  return Math.abs(piece);
}

function sideName(side) {
  return side === 0 ? "红方" : "蓝方";
}

function canAttack(position, to) {
  const target = position.board[to];
  if (target === 0) return true;
  if (target === UNKNOWN || sideOf(target) === position.turn || CAMP_SET.has(to)) return false;
  if (typeOf(target) === 1 && (position.casualties?.[sideOf(target)]?.[2] ?? 0) < PIECE_COUNTS[2]) return false;
  return true;
}

function addStepMoves(position, from, destinations, moves) {
  for (const to of destinations) {
    if (canAttack(position, to)) moves.push({ from, to });
  }
}

/** 铁路不能穿过任何棋子，包括暗子。 */
function addStraightRailMoves(position, from, moves) {
  for (const line of STRAIGHT_LINES[from]) {
    for (const to of line) {
      if (canAttack(position, to)) moves.push({ from, to });
      if (position.board[to]) break;
    }
  }
}

function addEngineerRailMoves(position, from, moves) {
  const queue = [from];
  const seen = new Set([from]);
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor];
    for (const to of RAIL_ADJACENCY[current]) {
      if (seen.has(to)) continue;
      const occupant = position.board[to];
      if (occupant === 0) {
        seen.add(to);
        queue.push(to);
        moves.push({ from, to });
      } else if (occupant !== UNKNOWN && canAttack(position, to)) {
        seen.add(to);
        moves.push({ from, to });
      }
    }
  }
}

function legalMovesForTurn(position, turn) {
  const state = position.turn === turn ? position : { ...position, turn };
  return legalMoves(state);
}

/** 创建固定红蓝两色、随机满盘的双人翻棋局面。 */
export function createPosition({ random = Math.random } = {}) {
  if (typeof random !== "function") throw new TypeError("random 必须是返回 0 到 1 的函数。");
  const pieces = [];
  for (let side = 0; side < 2; side += 1) {
    for (let type = 1; type < PIECE_COUNTS.length; type += 1) {
      for (let count = 0; count < PIECE_COUNTS[type]; count += 1) {
        pieces.push((side === 0 ? 1 : -1) * type);
      }
    }
  }
  const shuffledPieces = shuffleDeck(pieces, random);

  const board = Array(CELL_COUNT).fill(0);
  const closed = Array(CELL_COUNT).fill(0);
  let pieceIndex = 0;
  for (let index = 0; index < CELL_COUNT; index += 1) {
    if (CAMP_SET.has(index)) continue;
    board[index] = UNKNOWN;
    closed[index] = shuffledPieces[pieceIndex];
    pieceIndex += 1;
  }
  return {
    board,
    turn: 0,
    ply: 0,
    result: null,
    closed,
    revealedCounts: [Array(13).fill(0), Array(13).fill(0)],
    casualties: [Array(13).fill(0), Array(13).fill(0)],
    quietPly: 0,
    quietHistory: [],
    lastAction: null,
    lastBattle: null,
  };
}

/** 返回当前行动方的全部合法翻子和走子动作。 */
export function legalMoves(position, includeFlips = true) {
  assertPosition(position);
  if (position.result) return [];
  const moves = [];
  if (includeFlips) {
    for (let to = 0; to < CELL_COUNT; to++) {
      if (position.board[to] === UNKNOWN) moves.push({ from: -1, to });
    }
  }
  for (let from = 0; from < CELL_COUNT; from += 1) {
    const piece = position.board[from];
    if (piece === 0 || piece === UNKNOWN || sideOf(piece) !== position.turn) continue;
    const type = typeOf(piece);
    if (type === 1 || type === 2) continue;

    addStepMoves(position, from, ROAD_ADJACENCY[from], moves);
    if (CAMP_SET.has(from)) continue;
    if (type === 4) {
      if (RAIL_ADJACENCY[from].length > 0) addEngineerRailMoves(position, from, moves);
    } else if (RAIL_ADJACENCY[from].length > 0) {
      addStraightRailMoves(position, from, moves);
    }
  }
  return moves;
}

/** 返回一次攻击的结果；炸弹取旗仍按夺旗直接结束。 */
export function resolveBattle(attacker, defender) {
  const attackerType = typeOf(attacker);
  const defenderType = typeOf(defender);
  if (defenderType === 1) return { attackerSurvives: true, defenderSurvives: false, flagCaptured: true };
  if (attackerType === 3 || defenderType === 3) {
    return { attackerSurvives: false, defenderSurvives: false, flagCaptured: false };
  }
  if (defenderType === 2) {
    if (attackerType === 4) return { attackerSurvives: true, defenderSurvives: false, flagCaptured: false };
    return { attackerSurvives: false, defenderSurvives: true, flagCaptured: false };
  }
  if (attackerType === defenderType) {
    return { attackerSurvives: false, defenderSurvives: false, flagCaptured: false };
  }
  const attackerRank = attackerType >= 4 ? attackerType : 0;
  const defenderRank = defenderType >= 4 ? defenderType : 0;
  return attackerRank > defenderRank
    ? { attackerSurvives: true, defenderSurvives: false, flagCaptured: false }
    : { attackerSurvives: false, defenderSurvives: true, flagCaptured: false };
}

function battleText(attacker, defender, outcome) {
  const attackerName = PIECE_NAMES[typeOf(attacker)];
  const defenderName = PIECE_NAMES[typeOf(defender)];
  if (outcome.flagCaptured) return `${attackerName}夺取${sideName(sideOf(defender))}军旗。`;
  if (typeOf(defender) === 2 && typeOf(attacker) === 4) return "工兵排除地雷，并占据该点。";
  if (!outcome.attackerSurvives && !outcome.defenderSurvives) return `${attackerName}与${defenderName}同归于尽。`;
  if (typeOf(defender) === 2) return `${attackerName}撞上地雷阵亡，地雷留守。`;
  if (outcome.attackerSurvives) return `${attackerName}击败${defenderName}。`;
  return `${attackerName}未能击败${defenderName}，进攻方阵亡。`;
}

function recordCasualty(position, piece) {
  position.casualties[sideOf(piece)][typeOf(piece)] += 1;
}

function finishIfStuck(position, previousTurn) {
  if (position.board.includes(UNKNOWN)) return;
  const nextMoves = legalMovesForTurn(position, position.turn);
  if (nextMoves.length > 0) return;
  const previousMoves = legalMovesForTurn(position, previousTurn);
  if (previousMoves.length === 0) {
    position.result = { winner: null, reason: "双方均无合法行动，判和。" };
  } else {
    position.result = { winner: previousTurn, reason: `${sideName(position.turn)}无合法行动，${sideName(previousTurn)}获胜。` };
  }
}

/** 执行一条合法动作，不修改输入状态，并推进回合与终局判断。 */
function applyMove(position, move, recordedReveal, hasRecordedReveal) {
  assertPosition(position);
  if (!move || !Number.isInteger(move.from) || !Number.isInteger(move.to)) {
    throw new TypeError("军棋动作必须包含整数 from 和 to。");
  }
  if (move.to < 0 || move.to >= CELL_COUNT) throw new RangeError("军棋目标棋位超出棋盘。");
  if (move.from !== -1 && hasRecordedReveal) throw new RangeError("普通走子不能附带翻子结果。");
  const legal = legalMoves(position).some((candidate) => candidate.from === move.from && candidate.to === move.to);
  if (!legal) throw new RangeError("军棋动作不合法。");

  return playGenerated(position, move, recordedReveal);
}

/** 供裁判与 Bot 推演已由 legalMoves 生成的动作，推演暗子仅使用公开的剩余分布。 */
export function playGenerated(position, move, recordedReveal) {
  const hasRecordedReveal = recordedReveal !== undefined;
  const next = copyArrays(position, true);
  const actor = position.turn;
  next.lastAction = { seat: actor, from: move.from, to: move.to, kind: move.from === -1 ? "flip" : "move" };
  next.lastBattle = null;
  let capturedFlag = false;

  if (move.from === -1) {
    const revealed = hasRecordedReveal ? recordedReveal : next.closed?.[move.to];
    if (!Number.isInteger(revealed) || Math.abs(revealed) < 1 || Math.abs(revealed) >= PIECE_COUNTS.length) {
      throw new RangeError("翻子结果必须是 1 到 12 之间的有符号棋子编号。");
    }
    const revealedSide = sideOf(revealed);
    const revealedType = typeOf(revealed);
    if ((next.revealedCounts?.[revealedSide]?.[revealedType] ?? 0) >= PIECE_COUNTS[revealedType]) {
      throw new RangeError("该颜色的这类棋子已达到标准总数，翻子结果无效。");
    }
    if (hasRecordedReveal && Array.isArray(next.closed) && next.closed[move.to] !== 0 && next.closed[move.to] !== revealed) {
      throw new RangeError("翻子结果与完整局面中的私有棋子不一致。");
    }
    next.board[move.to] = revealed;
    if (Array.isArray(next.closed)) next.closed[move.to] = 0;
    next.revealedCounts[revealedSide][revealedType] += 1;
    next.quietPly = 0;
  } else {
    const attacker = next.board[move.from];
    const defender = next.board[move.to];
    if (defender === 0) {
      next.board[move.from] = 0;
      next.board[move.to] = attacker;
      next.quietPly += 1;
    } else {
      const outcome = resolveBattle(attacker, defender);
      next.board[move.from] = 0;
      if (outcome.flagCaptured) {
        recordCasualty(next, defender);
        next.board[move.to] = attacker;
        capturedFlag = true;
      } else if (outcome.attackerSurvives) {
        recordCasualty(next, defender);
        next.board[move.to] = attacker;
      } else if (outcome.defenderSurvives) {
        recordCasualty(next, attacker);
        next.board[move.to] = defender;
      } else {
        recordCasualty(next, attacker);
        recordCasualty(next, defender);
        next.board[move.to] = 0;
      }
      next.quietPly = 0;
      next.lastBattle = {
        from: move.from,
        to: move.to,
        attacker,
        defender,
        outcome: outcome.flagCaptured ? "flag" : outcome.attackerSurvives ? "attacker" : outcome.defenderSurvives ? "defender" : "both",
        text: battleText(attacker, defender, outcome),
      };
    }
  }

  if (next.quietPly) next.quietHistory.push(positionKey(position));
  else next.quietHistory = [];
  next.turn = 1 - actor;
  next.ply += 1;
  if (capturedFlag) {
    next.result = { winner: actor, reason: `${sideName(actor)}夺取军旗获胜。` };
  } else if (next.quietPly >= MAX_QUIET_PLIES) {
    next.result = { winner: null, reason: "连续 30 个完整回合未翻子或交战，判和。" };
  } else {
    finishIfStuck(next, actor);
  }
  return next;
}

/** 执行一条合法动作，不修改输入状态，并推进回合与终局判断。 */
export function play(position, move) {
  return applyMove(position, move, undefined, false);
}

/** 使用裁判已记录的翻子结果推进公开回放，不需要未翻开的暗棋数据。 */
export function playRecorded(position, move, reveal) {
  const hasReveal = reveal !== undefined;
  if (move?.from === -1 && !hasReveal) throw new RangeError("回放翻子必须提供已公开的棋子结果。");
  return applyMove(position, move, reveal, hasReveal);
}

/** 返回可公开且足以独立校验合法动作的局面，绝不复制 closed。 */
export function publicPosition(position) {
  assertPosition(position);
  return copyArrays(position, false);
}

export const JUNQI_RULES = Object.freeze({
  rows: ROWS,
  columns: COLUMNS,
  unknown: UNKNOWN,
  maxQuietPlies: MAX_QUIET_PLIES,
});
