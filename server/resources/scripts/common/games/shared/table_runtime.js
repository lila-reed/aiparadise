import { shuffleDeck } from "./shuffle.js";

/**
 * 管理牌桌共用的座位、洗牌和操作回放。
 * @template Action
 */
export class TableRuntime {
  /** @type {readonly string[]} 按行牌方向排列的玩家标识。 */
  #playerIds;
  /** @type {() => number} 实时发牌的随机源。 */
  #random;
  /** @type {(action: Action) => void} 校验并应用一条玩法操作。 */
  #applyAction;
  /** @type {Action[]} 已经应用的操作。 */
  #actions = [];
  /** @type {Action[]|null} 回放操作序列。 */
  #replayActions = null;
  /** @type {{self: {playerId: string}|null}|null} 服务器发送的最新座位快照。 */
  #networkState = null;
  /** 洗牌期间阻止随机回调尝试重复发牌。 */
  #isDealing = false;

  /**
   * @param {readonly string[]} playerIds 玩家标识。
   * @param {number} playerCount 当前玩法规定的玩家数。
   * @param {() => number} random 发牌随机源。
   * @param {(action: Action) => void} applyAction 玩法操作处理函数。
   */
  constructor(playerIds, playerCount, random, applyAction) {
    if (!Array.isArray(playerIds) || playerIds.length !== playerCount) {
      throw new TypeError(`该玩法需要 ${playerCount} 个玩家标识。`);
    }
    this.#playerIds = Object.freeze([...playerIds]);
    if (this.#playerIds.some((id) => typeof id !== "string" || id.trim().length === 0)
      || new Set(this.#playerIds).size !== playerCount) {
      throw new TypeError("玩家标识必须是互不重复的非空字符串。");
    }
    if (typeof random !== "function") {
      throw new TypeError("洗牌随机源必须是函数。");
    }
    this.#random = random;
    this.#applyAction = applyAction;
  }

  /** @returns {readonly string[]} 按行牌方向排列的不可修改座位。 */
  get playerIds() {
    return this.#playerIds;
  }

  /** @returns {number} 已应用的操作数。 */
  get actionCount() {
    return this.#actions.length;
  }

  /** @returns {boolean} 是否由回放数据驱动。 */
  get isReplay() {
    return this.#replayActions !== null;
  }

  /** @returns {boolean} 回放是否已经读完。 */
  get isReplayFinished() {
    return this.#replayActions !== null && this.actionCount === this.#replayActions.length;
  }

  /**
   * @param {string|number} targetPlayer 玩家标识或从 0 开始的座位索引。
   * @returns {number} 有效座位索引。
   */
  resolvePlayerIndex(targetPlayer) {
    const index = typeof targetPlayer === "string" ? this.#playerIds.indexOf(targetPlayer) : targetPlayer;
    if (!Number.isInteger(index) || index < 0 || index >= this.#playerIds.length) {
      throw new RangeError("目标玩家座位不存在。");
    }
    return index;
  }

  /**
   * @param {string|number|null} targetPlayer 玩家标识或座位索引。
   * @returns {number|null} 玩家视角的座位索引，null 表示旁观。
   */
  resolveViewIndex(targetPlayer) {
    return targetPlayer === null ? null : this.resolvePlayerIndex(targetPlayer);
  }

  /** 确认可以接受实时操作。 */
  requireLive() {
    if (this.#networkState !== null) {
      throw new Error("联机牌桌只播放服务器状态。");
    }
    if (this.isReplay) {
      throw new Error("回放对局只接受回放记录。");
    }
  }

  /** @param {{self: {playerId: string}|null}} state 服务器发送的座位快照。 */
  applyNetworkState(state) {
    if (this.isReplay) throw new Error("文件回放不能播放联机状态。");
    this.#networkState = state;
  }

  /**
   * @param {string|number|null} targetPlayer 请求的座位视角。
   * @returns {object|null} 当前可播放的视角，单机与文件回放返回 null。
   */
  getNetworkState(targetPlayer) {
    if (this.#networkState === null) return null;
    const index = this.resolveViewIndex(targetPlayer);
    if (index !== null && this.#playerIds[index] === this.#networkState.self?.playerId) return this.#networkState;
    return { ...this.#networkState, self: null };
  }

  /**
   * 洗牌并提交使用自定义牌组的发牌操作。
   * @template Tile
   * @param {readonly Tile[]} cards 完整的未洗牌组。
   * @param {(deck: Tile[]) => Action} createAction 构造玩法的发牌操作。
   */
  dealDeck(cards, createAction) {
    if (this.#isDealing) {
      throw new Error("正在发牌。");
    }
    this.#isDealing = true;
    try {
      this.commit(createAction(shuffleDeck(cards, this.#random)));
    } finally {
      this.#isDealing = false;
    }
  }

  /**
   * 校验并应用操作，只记录成功应用的操作。
   * @param {Action} action 待应用的操作。
   */
  commit(action) {
    this.#applyAction(action);
    this.#actions.push(action);
  }

  /**
   * 在创建回放实例时复制回放操作。
   * @param {Action[]} actions 序列化的操作。
   * @param {(action: Action) => Action} copyAction 玩法专用的校验和复制函数。
   */
  loadReplay(actions, copyAction) {
    this.#replayActions = Array.from(actions, copyAction);
  }

  /**
   * @param {(action: Action) => Action} copyAction 玩法专用的复制函数。
   * @returns {Action[]} 已应用操作的独立副本。
   */
  exportActions(copyAction) {
    return this.#actions.map(copyAction);
  }

  /** @returns {boolean} 是否应用了一条回放操作。 */
  advanceReplay() {
    if (this.#replayActions === null) {
      throw new Error("仅回放对局可逐条播放记录。");
    }
    if (this.isReplayFinished) {
      return false;
    }
    this.commit(this.#replayActions[this.actionCount]);
    return true;
  }
}
