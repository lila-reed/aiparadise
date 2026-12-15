import { DeductionGameInput, DeductionGameOutput } from "./deduction_game_ports.js";
import { DEDUCTION_SPEAK, DeductionSpeechChannel } from "./deduction_rules.js";

/** 当前回放格式版本。 */
const REPLAY_VERSION = 1;

/**
 * @template Data
 * @param {Data} data 由规则生成或从 JSON 导入的数据。
 * @returns {Data} 使用标准 JavaScript 得到的独立副本。
 */
function copyData(data) {
  return JSON.parse(JSON.stringify(data));
}

/** @typedef {import("./deduction_game_ports.js").DeductionState} DeductionState */
/** @typedef {import("./deduction_game_ports.js").DeductionStateMetadata} DeductionStateMetadata */
/** @typedef {import("./deduction_rules.js").DeductionDecision} DeductionDecision */
/** @typedef {import("./deduction_rules.js").DeductionRequest} DeductionRequest */
/** @typedef {import("./deduction_rules.js").DeductionDiscussion} DeductionDiscussion */
/** @typedef {import("../shared/subscription.js").Subscription} Subscription */

/**
 * @typedef {object} DeductionSetup
 * @property {string[]} roles 按座位排列的身份牌。
 * @property {string} [leaderId] 如玩法需要，记录随机产生的初始队长。
 */

/** @typedef {{ type: "setup", setup: DeductionSetup } | { type: "decision", playerId: string, requestId: string, decision: DeductionDecision }} DeductionAction 回放的发牌与决策记录。 */

/**
 * @typedef {object} DeductionReplayDataset
 * @property {number} version 回放格式版本。
 * @property {string} gameId 玩法标识。
 * @property {string[]} playerIds 按座位排列的玩家标识。
 * @property {Record<string, unknown>} options 影响规则的玩法配置。
 * @property {DeductionAction[]} actions 按接受顺序排列的发牌及决策，包含密封信息。
 */

/**
 * @template {DeductionState} State
 * @typedef {object} DeductionRuleSet
 * @property {DeductionDiscussion} discussion 当前玩法的发言队列和历史。
 * @property {(random: () => number) => DeductionSetup} createSetup 发牌并生成初始配置。
 * @property {(setup: DeductionSetup) => DeductionSetup} applySetup 验证并应用发牌。
 * @property {(playerId: string|null) => State} getState 构造指定视角。
 * @property {(playerId: string) => DeductionRequest|null} getRequest 计算合法决策请求。
 * @property {(playerId: string, decision: DeductionDecision) => DeductionDecision} applyDecision 验证并应用玩法决策，返回可记录的决策。
 * @property {() => void} finishDiscussion 发言队列完成后继续玩法。
 * @property {() => unknown[]} getActionHistory 返回全知旁观可读的已发生行动。
 */

/**
 * 管理社交推理玩法的座位、实时接口及逐操作回放。
 * @template {DeductionState} State
 */
export class DeductionGame {
  /** @type {string} 玩法标识。 */
  #gameId;
  /** @type {readonly string[]} 固定座位顺序。 */
  #playerIds;
  /** @type {() => number} 只在实时开局时使用的随机源。 */
  #random;
  /** @type {DeductionRuleSet<State>} 当前玩法的裁判。 */
  #rules;
  /** @type {Record<string, unknown>} 可序列化的玩法配置。 */
  #options;
  /** @type {DeductionAction[]} 已应用的回放操作。 */
  #actions = [];
  /** @type {DeductionAction[]|null} 待播放的回放操作，实时对局为 null。 */
  #replay = null;
  /** @type {{ playerId: string, state: State & DeductionStateMetadata }|null} 服务端发送的固定视角快照。 */
  #network = null;
  /** 防止随机源回调在发牌期间重入。 */
  #starting = false;

  /**
   * @param {object} configuration 玩法运行配置。
   * @param {string} configuration.gameId 玩法标识。
   * @param {readonly string[]} configuration.playerIds 按座位排列的玩家标识。
   * @param {number} configuration.minPlayers 最少玩家数。
   * @param {number} configuration.maxPlayers 最多玩家数。
   * @param {() => number} configuration.random 发牌随机源。
   * @param {(ids: readonly string[]) => DeductionRuleSet<State>} configuration.createRules 构造玩法裁判。
   * @param {Record<string, unknown>} [configuration.options] 需要写入回放的玩法配置。
   */
  constructor({ gameId, playerIds, minPlayers, maxPlayers, random, createRules, options = {} }) {
    if (!Array.isArray(playerIds) || playerIds.length < minPlayers || playerIds.length > maxPlayers) {
      throw new RangeError(`该玩法支持 ${minPlayers}–${maxPlayers} 个玩家。`);
    }
    this.#playerIds = Object.freeze([...playerIds]);
    if (this.#playerIds.some((id) => typeof id !== "string" || id.trim().length === 0)
      || new Set(this.#playerIds).size !== this.#playerIds.length) {
      throw new TypeError("玩家标识必须是互不重复的非空字符串。");
    }
    if (typeof random !== "function") {
      throw new TypeError("发牌随机源必须是函数。");
    }
    this.#gameId = gameId;
    this.#random = random;
    this.#rules = createRules(this.#playerIds);
    this.#options = copyData(options);
  }

  /** @returns {boolean} 是否由回放驱动。 */
  get isReplay() {
    return this.#replay !== null;
  }

  /** @returns {boolean} 回放是否播放完毕。 */
  get isReplayFinished() {
    return this.#replay !== null && this.#actions.length === this.#replay.length;
  }

  /** 发放身份牌并开始实时对局。 */
  start() {
    this.#requireLive();
    if (this.#starting || this.#actions.length > 0) {
      throw new Error("对局正在开局或已经开始。");
    }
    this.#starting = true;
    try {
      this.#applySetup(this.#rules.createSetup(this.#random));
    } finally {
      this.#starting = false;
    }
  }

  /**
   * @param {string|number|null} [targetPlayer] 玩家标识、从 0 开始的座位或公开视角。
   * @returns {State & DeductionStateMetadata} 可独立用于显示或决策的快照。
   */
  getState(targetPlayer = null) {
    const playerId = targetPlayer === null ? null : this.#resolvePlayer(targetPlayer);
    if (this.#network !== null) {
      const { state } = this.#network;
      if (playerId === this.#network.playerId) return copyData(state);
      return copyData({
        ...state,
        self: null,
        speechHistory: state.speechHistory.filter(({ channel }) => channel === DeductionSpeechChannel.Public),
      });
    }
    return copyData({
      ...this.#rules.getState(playerId),
      isReplay: this.isReplay,
      speakingPlayerId: this.#rules.discussion.publicSpeakerId,
      speechHistory: this.#rules.discussion.getHistory(playerId),
    });
  }

  /**
   * 供对局管理方以全知视角读取当前帧，包括所有座位私有状态和已发生的记录。
   * @returns {State & DeductionStateMetadata & { observer: { players: State["self"][], actionHistory: unknown[] } }} 当前帧的全知快照。
   */
  getObserverState() {
    if (this.#network !== null) throw new Error("联机快照只提供已绑定座位的视角。");
    return copyData({
      ...this.#rules.getState(null),
      isReplay: this.isReplay,
      speakingPlayerId: this.#rules.discussion.speakerId,
      speechHistory: this.#rules.discussion.getAll(),
      observer: {
        players: this.#playerIds.map((id) => this.#rules.getState(id).self),
        actionHistory: this.#rules.getActionHistory(),
      },
    });
  }

  /**
   * 在客户端播放服务端已过滤的状态帧。首次应用后固定座位，所有裁判操作由服务端执行。
   * @param {string} playerId 服务端绑定给客户端的座位。
   * @param {State & DeductionStateMetadata} state 该座位可见的状态帧。
   */
  applyNetworkState(playerId, state) {
    this.#resolvePlayer(playerId);
    if (this.isReplay || this.#actions.length > 0 || (this.#network !== null && this.#network.playerId !== playerId)
      || state?.isReplay !== false || !Array.isArray(state.speechHistory) || Object.hasOwn(state, "observer")
      || !state.self || !("playerId" in state.self) || state.self.playerId !== playerId) {
      throw new TypeError("无效的联机对局状态。");
    }
    this.#network = { playerId, state: copyData(state) };
  }

  /**
   * @param {DeductionGameInput<State>} input 状态读取接口。
   * @param {string|number|null} [targetPlayer] 玩家标识、从 0 开始的座位或公开视角。
   * @returns {Subscription} 解除绑定的句柄。
   */
  registerInput(input, targetPlayer = null) {
    if (!(input instanceof DeductionGameInput)) {
      throw new TypeError("必须提供社交推理游戏的 Input。");
    }
    const playerId = targetPlayer === null ? null : this.#resolvePlayer(targetPlayer);
    return input._attach(() => this.getState(playerId));
  }

  /**
   * @param {DeductionGameOutput} output 决策提交接口。
   * @param {string|number} targetPlayer 玩家标识或从 0 开始的座位。
   * @returns {Subscription} 解除绑定的句柄。
   */
  registerOutput(output, targetPlayer) {
    this.#requireLive();
    if (!(output instanceof DeductionGameOutput)) {
      throw new TypeError("必须提供社交推理游戏的 Output。");
    }
    const playerId = this.#resolvePlayer(targetPlayer);
    return output._attach(
      (decision, requestId) => this.submitDecision(playerId, decision, requestId),
      () => this.#rules.discussion.getHistory(playerId),
    );
  }

  /**
   * 由可信的对局管理方为指定座位提交决策。
   * @param {string|number} targetPlayer 玩家标识或从 0 开始的座位。
   * @param {DeductionDecision} decision 决策类型及内容。
   * @param {string} [requestId] 异步决策对应的请求标识。
   */
  submitDecision(targetPlayer, decision, requestId) {
    this.#requireLive();
    this.#applyDecision(this.#resolvePlayer(targetPlayer), decision, requestId);
  }

  /** @returns {DeductionReplayDataset} 可 JSON 序列化的裁判回放。由对局管理方保管。 */
  exportReplayDataset() {
    if (this.#network !== null) throw new Error("请在联机对局结束后从服务端导出回放。");
    return copyData({
      version: REPLAY_VERSION,
      gameId: this.#gameId,
      playerIds: [...this.#playerIds],
      options: this.#options,
      actions: this.#actions,
    });
  }

  /**
   * 从发牌前创建可逐操作播放的同款游戏。
   * @template {DeductionGame<any>} Game
   * @this {new (options: any) => Game}
   * @param {DeductionReplayDataset} dataset 序列化的裁判回放。
   * @returns {Game} 回放对局。
   */
  static createReplay(dataset) {
    if (dataset?.version !== REPLAY_VERSION || !Array.isArray(dataset.playerIds)
      || !Array.isArray(dataset.actions) || dataset.options === null || typeof dataset.options !== "object"
      || Array.isArray(dataset.options)) {
      throw new TypeError("无效的社交推理回放格式。");
    }
    const game = new this({ ...dataset.options, playerIds: dataset.playerIds, random: Math.random });
    if (dataset.gameId !== game.#gameId) {
      throw new TypeError("回放玩法与目标游戏不匹配。");
    }
    game.#replay = copyData(dataset.actions);
    return game;
  }

  /** @returns {boolean} 是否播放了一条记录。 */
  advanceReplay() {
    if (this.#replay === null) {
      throw new Error("仅回放对局可逐操作播放。");
    }
    if (this.isReplayFinished) {
      return false;
    }
    const action = this.#replay[this.#actions.length];
    if (action?.type === "setup") {
      this.#applySetup(action.setup);
    } else if (action?.type === "decision" && typeof action.playerId === "string" && typeof action.requestId === "string") {
      this.#applyDecision(this.#resolvePlayer(action.playerId), action.decision, action.requestId);
    } else {
      throw new TypeError("无效的社交推理回放操作。");
    }
    return true;
  }

  /** 阻止通过实时接口修改回放。 */
  #requireLive() {
    if (this.#network !== null) throw new Error("联机实例只播放服务端状态。");
    if (this.isReplay) {
      throw new Error("回放对局只接受回放记录。");
    }
  }

  /**
   * @param {string|number} targetPlayer 玩家标识或座位。
   * @returns {string} 已校验的玩家标识。
   */
  #resolvePlayer(targetPlayer) {
    if (typeof targetPlayer === "string" && this.#playerIds.includes(targetPlayer)) {
      return targetPlayer;
    }
    if (typeof targetPlayer === "number" && Number.isInteger(targetPlayer)
      && targetPlayer >= 0 && targetPlayer < this.#playerIds.length) {
      return this.#playerIds[targetPlayer];
    }
    throw new RangeError("目标玩家座位不存在。");
  }

  /** @param {DeductionSetup} setup 待应用的发牌数据。 */
  #applySetup(setup) {
    if (this.#actions.length > 0 || setup === null || typeof setup !== "object") {
      throw new TypeError("发牌必须是对局的首条操作，且包含身份牌。");
    }
    const accepted = this.#rules.applySetup(setup);
    this.#actions.push({ type: "setup", setup: accepted });
  }

  /**
   * @param {string} playerId 决策座位。
   * @param {DeductionDecision} decision 待应用的决策。
   * @param {string} [requestId] 如已绑定，必须匹配当前请求。
   */
  #applyDecision(playerId, decision, requestId) {
    const request = this.#rules.getRequest(playerId);
    if (request === null || request.type !== decision?.type || (requestId !== undefined && requestId !== request.id)) {
      throw new Error("玩家没有对应的当前决策请求。");
    }

    let accepted;
    if (request.type === DEDUCTION_SPEAK) {
      const text = decision.value;
      this.#rules.discussion.speak(playerId, text);
      if (this.#rules.discussion.speakerId === null) {
        this.#rules.finishDiscussion();
      }
      accepted = { type: DEDUCTION_SPEAK, value: text };
    } else {
      accepted = this.#rules.applyDecision(playerId, decision);
    }
    this.#actions.push({ type: "decision", playerId, requestId: request.id, decision: accepted });
  }
}
