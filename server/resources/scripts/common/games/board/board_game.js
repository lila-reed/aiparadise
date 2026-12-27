import { TableRuntime } from "../shared/table_runtime.js";
import { BOARD_SEATS, DEFAULT_VARIANT, boardSides, getBoardOptions, getBoardRules, getBoardVariant } from "./board_rules.js";
import { BoardGameInput, BoardGameOutput } from "./board_game_ports.js";
import { moveNotation } from "./board_notation.js";

const REPLAY_VERSION = 1;
const MAX_ACTIONS = 12_000;
const INVALID_REPLAY = "无效的棋谱记录。";
export const BOARD_REPLAY_TYPE = "board";
export const BOARD_ACTION = Object.freeze({ Move: "move", Resign: "resign" });

/**
 * @typedef {object} BoardMove
 * @property {number} from 起点，落子或翻子为 -1。
 * @property {number} to 终点。
 * @property {number} [promotion] 升变子力。
 * @property {number[]} [path] 仅裁判生成的连跳轨迹。
 * @property {boolean} [swap] 跳棋满营换位标记。
 */

/** 提交和回放都只采纳起终点与升变选择，轨迹、战果等数据由裁判重算。 */
function copyMove(move) {
  if (!Number.isInteger(move?.from) || !Number.isInteger(move?.to)
      || (move.promotion !== undefined && !Number.isInteger(move.promotion))) throw new TypeError("无效的棋步。");
  const decision = { from: move.from, to: move.to };
  if (move.promotion !== undefined) decision.promotion = move.promotion;
  return decision;
}

/** 严格限制回放的数据种类，不接受外部初始棋盘或胜负。 */
function copyAction(action) {
  if (!Number.isInteger(action?.seat) || action.seat < 0 || action.seat >= BOARD_SEATS.length) throw new TypeError(INVALID_REPLAY);
  const { type, seat } = action;
  if (type === BOARD_ACTION.Resign && action.reveal === undefined && action.move === undefined) return { type, seat };
  if (type !== BOARD_ACTION.Move) throw new TypeError(INVALID_REPLAY);
  const copy = { type, seat, move: copyMove(action.move) };
  if (action.reveal !== undefined) {
    if (!Number.isInteger(action.reveal)) throw new TypeError(INVALID_REPLAY);
    copy.reveal = action.reveal;
  }
  return copy;
}

/** 七种规则共用座位、权限、版本、记录、回放和端口，私盘只保存在裁判内部。 */
export class BoardGame {
  #table;
  #rules;
  #variant;
  #options;
  #sides;
  #position;
  #moves;
  #records = [];
  #lastMove = null;
  #revision = 0;
  #replay = null;
  #check = false;

  /** @param {{variant?:string, playerIds?:readonly string[], random?:()=>number, playerCount?:number,
   * forbidden?:boolean, warnThree?:boolean, warnFour?:boolean}} [options] 新局选项。 */
  constructor(options = {}) {
    const { variant = DEFAULT_VARIANT, playerIds, random = Math.random } = options;
    this.#options = getBoardOptions(variant, options);
    this.#sides = boardSides(variant, this.#options.playerCount);
    this.#variant = getBoardVariant(variant);
    this.#rules = getBoardRules(variant);
    this.#reset(playerIds ?? BOARD_SEATS.slice(0, this.#options.playerCount), random);
  }

  /** 重置只用于回看或无暗子的本地悔棋，不重用任何旧状态上的法定着法。 */
  #reset(playerIds, random = () => 0) {
    this.#table = new TableRuntime(playerIds, this.#options.playerCount, random, action => this.#apply(action));
    this.#position = this.#rules.createPosition({ random, ...this.#options });
    this.#moves = this.#rules.legalMoves(this.#position);
    this.#lastMove = null;
    this.#records = [];
    this.#check = false;
    if (this.#replay) this.#table.loadReplay(this.#replay, copyAction);
  }

  get options() { return this.#options; }
  get variant() { return this.#variant.id; }
  get revision() { return this.#revision; }
  get turn() { return this.#position.turn; }
  get finished() { return this.#position.result !== null; }
  /** 多人对局中已认输的玩家仍保留房间席位，但不再需要等待其行棋。 */
  hasResigned(seat) { return this.#position.resigned?.includes(seat) ?? false; }
  get actionCount() { return this.#table.actionCount; }
  get isReplay() { return this.#table.isReplay; }
  get isReplayFinished() { return this.#table.isReplayFinished; }

  /** 一个通过权限检查的动作只提交一次。回放和真人输入走相同的合法着法检查。 */
  #apply(action) {
    if (this.finished) throw new Error("本局已经结束。");
    const { type, seat } = action;
    if (type === BOARD_ACTION.Resign) {
      this.#table.resolvePlayerIndex(seat);
      this.#position = this.#rules.resign
        ? this.#rules.resign(this.#position, seat)
        : { ...this.#position, result: { winner: 1 - seat, reason: this.#sides[seat] + "认输" } };
      this.#lastMove = null;
      this.#moves = this.finished ? [] : this.#rules.legalMoves(this.#position);
      this.#records.push({ seat, notation: "认输" });
      this.#revision++;
      return;
    }
    if (seat !== this.turn) throw new Error("尚未轮到该座位。");
    const { from, to, promotion } = action.move;
    const move = this.#moves.find(m => m.from === from && m.to === to && m.promotion === promotion);
    if (!move) throw new Error("该棋步不在当前合法选项中。");
    const rules = this.#rules;
    const before = this.#position;
    if (!rules.playRecorded && action.reveal !== undefined) throw new TypeError(INVALID_REPLAY);
    const after = this.isReplay && rules.playRecorded
      ? rules.playRecorded(rules.publicPosition(before), move, action.reveal)
      : rules.play(before, move);
    if (!this.isReplay && rules.playRecorded && from === -1) action.reveal = after.board[to];
    const check = !!rules.inCheck?.(after, after.turn);
    const notation = moveNotation(this.variant, before, after, move, this.#moves, check);
    if (!after.result && this.actionCount + 1 >= MAX_ACTIONS) after.result = { winner: null, reason: "达到棋谱手数上限" };
    this.#moves = after.result ? [] : rules.legalMoves(after);
    this.#records.push({ seat, notation });
    this.#lastMove = { ...move, seat };
    this.#position = after;
    this.#check = check;
    this.#revision++;
  }

  /** @param {string|number|null} [target] 未指定座位时为只读观战。 */
  getState(target = null) {
    const seat = this.#table.resolveViewIndex(target);
    const playerIds = this.#table.playerIds;
    const position = this.#rules.publicPosition?.(this.#position) ?? this.#position;
    const self = seat === null ? null : {
      seat, playerId: playerIds[seat],
      legalActions: !this.isReplay && this.turn === seat ? this.#moves : [],
    };
    return structuredClone({
      variant: this.variant, options: this.#options, position, self, playerIds, check: this.#check, lastMove: this.#lastMove,
      records: this.#records, actionCount: this.actionCount, revision: this.revision,
      isReplay: this.isReplay, isReplayFinished: this.isReplayFinished, replayLength: this.#replay?.length ?? 0,
    });
  }

  /** @param {number|string} target 座位。 @param {BoardMove} move 申请走子。 */
  submitAction(target, move) {
    this.#table.requireLive();
    this.#table.commit({ type: BOARD_ACTION.Move, seat: this.#table.resolvePlayerIndex(target), move: copyMove(move) });
  }

  /** 允许任一对局方在未结束时认输。 */
  resign(target) {
    this.#table.requireLive();
    this.#table.commit({ type: BOARD_ACTION.Resign, seat: this.#table.resolvePlayerIndex(target) });
  }

  /** 提醒不改变合法走法。单机允许切换时重算现有棋谱的标记。 */
  setWarnings(warnThree, warnFour) {
    this.#table.requireLive();
    if (this.variant !== "gomoku") throw new Error("仅五子棋可设置连子提醒。");
    this.#options = getBoardOptions(this.variant, { ...this.#options, warnThree, warnFour });
    this.#rebuild(this.#table.exportActions(copyAction));
  }

  /** 单机可撤掉指定玩家的最后一步及其后的应手，不能还原已翻开的暗子。 */
  undo(target = null) {
    this.#table.requireLive();
    if (this.#rules.publicPosition) throw new Error("翻棋不允许悔棋。");
    const seat = this.#table.resolveViewIndex(target);
    const actions = this.#table.exportActions(copyAction);
    const stop = actions.findLastIndex(action => seat === null || action.seat === seat);
    if (stop < 0) return false;
    this.#rebuild(actions.slice(0, stop));
    return true;
  }

  #rebuild(actions) {
    this.#reset(this.#table.playerIds);
    this.#revision++;
    for (const action of actions) this.#table.commit(action);
  }

  /** @param {BoardGameInput} input 读端。 @param {number|string|null} [target] 视角。 */
  registerInput(input, target = null) {
    if (!(input instanceof BoardGameInput)) throw new TypeError("需要棋局读取端口。");
    const seat = this.#table.resolveViewIndex(target);
    return input._attach(() => this.getState(seat));
  }

  /** @param {BoardGameOutput} output 写端。 @param {number|string} target 座位。 */
  registerOutput(output, target) {
    this.#table.requireLive();
    if (!(output instanceof BoardGameOutput)) throw new TypeError("需要棋局决策端口。");
    const seat = this.#table.resolvePlayerIndex(target);
    return output._attach({ submitAction: move => this.submitAction(seat, move), resign: () => this.resign(seat) });
  }

  /** 导出实战记录或已验完的全谱。只保留动作和已翻结果，丢弃文件的外来字段。 */
  exportReplay() {
    return { game: BOARD_REPLAY_TYPE, version: REPLAY_VERSION, variant: this.variant,
      options: { ...this.#options }, playerIds: [...this.#table.playerIds], actions: this.#replay?.map(copyAction) ?? this.#table.exportActions(copyAction) };
  }

  /** 导入时整份按顺序验棋，拒绝越权、重复、终局后续走和伪造翻子。 */
  static fromReplay(data) {
    if (data?.game !== BOARD_REPLAY_TYPE || data.version !== REPLAY_VERSION || typeof data.variant !== "string"
      || !Array.isArray(data.playerIds) || !Array.isArray(data.actions) || data.actions.length > MAX_ACTIONS) {
      throw new TypeError(INVALID_REPLAY);
    }
    if (data.options !== undefined && (!data.options || typeof data.options !== "object" || Array.isArray(data.options))) {
      throw new TypeError(INVALID_REPLAY);
    }
    const options = getBoardOptions(data.variant, data.options);
    const game = new BoardGame({ variant: data.variant, ...options, playerIds: data.playerIds, random: () => 0 });
    game.#replay = data.actions.map(copyAction);
    game.#table.loadReplay(game.#replay, copyAction);
    while (game.advanceReplay()) { /* 校验全谱 */ }
    game.seekReplay(0);
    return game;
  }

  /** 从开局或当前位置回看指定手数。 */
  seekReplay(count) {
    if (!this.isReplay || !Number.isInteger(count) || count < 0 || count > this.#replay.length) throw new RangeError(INVALID_REPLAY);
    if (count < this.actionCount) {
      this.#reset(this.#table.playerIds);
      this.#revision++;
    }
    while (this.actionCount < count) this.advanceReplay();
  }

  /** @returns {boolean} 是否成功播放一手。 */
  advanceReplay() { return this.#table.advanceReplay(); }
}
