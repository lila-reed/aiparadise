import { InteractionGameInput, InteractionGameOutput } from "./interaction_game_ports.js";
import { copyInteractionData } from "./interaction_rules.js";
import { INTERACTION_AUDIO, validateInteractionAudio } from "./interaction_audio.js";

/** 当前回放格式版本。 */
const REPLAY_VERSION = 1;
const REPLAY_ACTION_TYPE = Object.freeze({ Setup: "setup", Decision: "decision" });

/** @typedef {import("./interaction_game_ports.js").InteractionState} InteractionState */
/** @typedef {import("./interaction_game_ports.js").InteractionStateMetadata} InteractionStateMetadata */
/** @typedef {import("./interaction_rules.js").InteractionDecision} InteractionDecision */
/** @typedef {import("./interaction_rules.js").InteractionRequest} InteractionRequest */
/** @typedef {import("./interaction_rules.js").InteractionSpeech} InteractionSpeech */
/** @typedef {import("../shared/subscription.js").Subscription} Subscription */

/**
 * @typedef {{ type: "setup", setup: Record<string, unknown> }
 *   | { type: "decision", playerId: string, requestId: string, decision: InteractionDecision,
 *       audio?: { mimeType: 'audio/wav'|'audio/mpeg', data: string } }} InteractionAction 回放的开局与决策记录。
 */

/**
 * @typedef {object} InteractionReplayDataset
 * @property {number} version 回放格式版本。
 * @property {string} gameId 玩法标识。
 * @property {string[]} playerIds 按座位排列的玩家标识。
 * @property {Record<string, unknown>} options 影响规则的玩法配置。
 * @property {InteractionAction[]} actions 按接受顺序排列的开局及决策，包含密封信息。
 */

/**
 * @template {InteractionState} State
 * @typedef {object} InteractionRuleSet
 * @property {(random: () => number) => Record<string, unknown>} createSetup 生成开局配置并从词库取词。
 * @property {(setup: Record<string, unknown>) => Record<string, unknown>} applySetup 验证并应用开局配置。
 * @property {(playerId: string|null) => State} getState 构造指定视角的状态。
 * @property {() => Record<string, unknown>} getObserverData 构造全知旁观额外状态（包含全部玩家隐藏信息与行动记录）。
 * @property {(playerId: string) => InteractionRequest|null} getRequest 计算合法决策请求。
 * @property {(playerId: string, decision: InteractionDecision) => InteractionDecision} applyDecision 验证并应用玩法决策，返回可记录的决策。
 * @property {(playerId: string|null) => InteractionSpeech[]} getSpeechHistory 返回指定视角可见的发言历史。
 * @property {(playerId: string) => unknown[]} getVisibleActionHistory 返回指定座位可见的行动记录。
 */

/**
 * 管理互动类社交游戏的座位、实时接口及逐操作回放。
 * @template {InteractionState} State
 */
export class InteractionGame {
  /** @type {string} 玩法标识。 */
  #gameId;
  /** @type {readonly string[]} 固定座位顺序。 */
  #playerIds;
  /** @type {() => number} 只在实时开局时使用的随机源。 */
  #random;
  /** @type {InteractionRuleSet<State>} 当前玩法的裁判。 */
  #rules;
  /** @type {Record<string, unknown>} 可序列化的玩法配置。 */
  #options;
  /** @type {InteractionAction[]} 已应用的回放操作。 */
  #actions = [];
  /** @type {InteractionAction[]|null} 待播放的回放操作，实时对局为 null。 */
  #replay = null;
  /** @type {{ mimeType: string, data: string }|null} 最近一步回放动作的音频副本。 */
  #lastReplayAudio = null;
  /** @type {number} 本局已保存音频的解码字节数。 */
  #audioBytes = 0;
  /** @type {(InteractionState & InteractionStateMetadata)|null} 服务器推送的最新座位快照。 */
  #networkState = null;
  /** 防止随机源回调在开局期间重入。 */
  #starting = false;

  /**
   * @param {object} configuration 玩法运行配置。
   * @param {string} configuration.gameId 玩法标识。
   * @param {readonly string[]} configuration.playerIds 按座位排列的玩家标识。
   * @param {number} configuration.minPlayers 最少玩家数。
   * @param {number} [configuration.maxPlayers=Infinity] 最多玩家数。
   * @param {() => number} configuration.random 开局随机源。
   * @param {(ids: readonly string[]) => InteractionRuleSet<State>} configuration.createRules 构造玩法裁判。
   * @param {Record<string, unknown>} [configuration.options] 需要写入回放的玩法配置。
   */
  constructor({ gameId, playerIds, minPlayers, maxPlayers = Infinity, random, createRules, options = {} }) {
    if (!Array.isArray(playerIds) || playerIds.length < minPlayers || playerIds.length > maxPlayers) {
      const rangeLabel = Number.isFinite(maxPlayers) ? `${minPlayers}–${maxPlayers} 个玩家` : `至少 ${minPlayers} 个玩家`;
      throw new RangeError(`该玩法支持${rangeLabel}。`);
    }
    this.#playerIds = Object.freeze([...playerIds]);
    if (this.#playerIds.some((id) => typeof id !== "string" || id.trim().length === 0)
      || new Set(this.#playerIds).size !== this.#playerIds.length) {
      throw new TypeError("玩家标识必须是互不重复的非空字符串。");
    }
    if (typeof random !== "function") {
      throw new TypeError("开局随机源必须是函数。");
    }
    this.#gameId = gameId;
    this.#random = random;
    this.#rules = createRules(this.#playerIds);
    this.#options = copyInteractionData(options);
  }

  /** @returns {boolean} 是否由服务器推送状态驱动。 */
  get isNetwork() {
    return this.#networkState !== null;
  }

  /** @returns {boolean} 是否由回放驱动。 */
  get isReplay() {
    return this.#replay !== null;
  }

  /** @returns {boolean} 回放是否播放完毕。 */
  get isReplayFinished() {
    return this.#replay !== null && this.#actions.length === this.#replay.length;
  }

  /**
   * 载入服务器推送的当前座位状态快照，供联机客户端只读展示。
   * @param {State & InteractionStateMetadata} state 服务端分发的座位快照。
   */
  applyNetworkState(state) {
    if (this.isReplay) {
      throw new Error("回放对局不能播放联机状态。");
    }
    if (state === null || typeof state !== "object" || Array.isArray(state)) {
      throw new TypeError("联机状态快照无效。");
    }
    this.#networkState = copyInteractionData(state);
  }

  /** 分发身份或词组并开始实时对局。 */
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
   * @returns {State & InteractionStateMetadata} 可独立用于显示或决策的快照。
   */
  getState(targetPlayer = null) {
    const playerId = targetPlayer === null ? null : this.#resolvePlayer(targetPlayer);
    if (this.#networkState !== null) {
      const selfId = this.#networkState.self && typeof this.#networkState.self === "object" && "playerId" in this.#networkState.self
        ? this.#networkState.self.playerId
        : null;
      if (playerId !== null && playerId === selfId) {
        return copyInteractionData(this.#networkState);
      }
      return copyInteractionData({ ...this.#networkState, self: null });
    }
    return copyInteractionData({
      ...this.#rules.getState(playerId),
      isReplay: this.isReplay,
    });
  }

  /**
   * 供对局管理方以全知视角读取当前帧，包括所有座位隐藏词条与已发生的记录。
   * @returns {State & InteractionStateMetadata & { observer: Record<string, unknown> }} 当前帧的全知快照。
   */
  getObserverState() {
    if (this.#networkState !== null) {
      throw new Error("联机客户端不具备全知旁观视角。");
    }
    return copyInteractionData({
      ...this.#rules.getState(null),
      isReplay: this.isReplay,
      observer: this.#rules.getObserverData(),
    });
  }

  /**
   * @param {InteractionGameInput<State>} input 状态读取接口。
   * @param {string|number|null} [targetPlayer] 玩家标识、从 0 开始的座位或公开视角。
   * @returns {Subscription} 解除绑定的句柄。
   */
  registerInput(input, targetPlayer = null) {
    if (!(input instanceof InteractionGameInput)) {
      throw new TypeError("必须提供互动社交游戏的 Input。");
    }
    const playerId = targetPlayer === null ? null : this.#resolvePlayer(targetPlayer);
    return input._attach(() => this.getState(playerId));
  }

  /**
   * @param {InteractionGameOutput} output 决策提交接口。
   * @param {string|number} targetPlayer 玩家标识或从 0 开始的座位。
   * @returns {Subscription} 解除绑定的句柄。
   */
  registerOutput(output, targetPlayer) {
    this.#requireLive();
    if (!(output instanceof InteractionGameOutput)) {
      throw new TypeError("必须提供互动社交游戏的 Output。");
    }
    const playerId = this.#resolvePlayer(targetPlayer);
    return output._attach(
      (decision, requestId, audio) => this.submitDecision(playerId, decision, requestId, audio),
      () => copyInteractionData(this.#rules.getSpeechHistory(playerId)),
      () => copyInteractionData(this.#rules.getVisibleActionHistory(playerId)),
    );
  }

  /**
   * 由可信的对局管理方为指定座位提交决策。
   * @param {string|number} targetPlayer 玩家标识或从 0 开始的座位。
   * @param {InteractionDecision} decision 决策类型及内容。
   * @param {string} [requestId] 异步决策对应的请求标识。
   * @param {{mimeType: 'audio/wav'|'audio/mpeg', data: string}} [audio] 可选的语音片段。
   */
  submitDecision(targetPlayer, decision, requestId, audio) {
    this.#requireLive();
    this.#applyDecision(this.#resolvePlayer(targetPlayer), decision, requestId, audio);
  }

  /** 返回最近一步回放动作的音频副本。 */
  getLastReplayAudio() {
    return this.#lastReplayAudio === null ? null : { ...this.#lastReplayAudio };
  }

  /** @returns {InteractionReplayDataset} 可 JSON 序列化的裁判回放。由对局管理方保管。 */
  exportReplayDataset() {
    return copyInteractionData({
      version: REPLAY_VERSION,
      gameId: this.#gameId,
      playerIds: [...this.#playerIds],
      options: this.#options,
      actions: this.#actions,
    });
  }

  /**
   * 从开局前创建可逐操作播放的同款游戏。
   * @template {InteractionGame<any>} Game
   * @this {new (options: any) => Game}
   * @param {InteractionReplayDataset} dataset 序列化的裁判回放。
   * @returns {Game} 回放对局。
   */
  static createReplay(dataset) {
    if (dataset?.version !== REPLAY_VERSION || !Array.isArray(dataset.playerIds)
      || !Array.isArray(dataset.actions) || dataset.options === null || typeof dataset.options !== "object"
      || Array.isArray(dataset.options)) {
      throw new TypeError("无效的互动社交回放格式。");
    }
    const game = new this({ ...dataset.options, playerIds: dataset.playerIds, random: Math.random });
    if (dataset.gameId !== game.#gameId) {
      throw new TypeError("回放玩法与目标游戏不匹配。");
    }
    let totalAudioBytes = 0;
    for (const action of dataset.actions) {
      if (action?.audio === undefined) continue;
      if (action?.type !== REPLAY_ACTION_TYPE.Decision
        || !["speak", "ask_question", "answer_question"].includes(action.decision?.type)) {
        throw new TypeError("互动回放音频只能附加到发言、提问或回答决策。");
      }
      totalAudioBytes += validateInteractionAudio(action.audio).byteLength;
      if (totalAudioBytes > INTERACTION_AUDIO.maxMatchBytes) {
        throw new RangeError("互动回放总音频大小超出限制。");
      }
    }
    game.#replay = copyInteractionData(dataset.actions);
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
    this.#lastReplayAudio = null;
    if (action?.type === REPLAY_ACTION_TYPE.Setup) {
      this.#applySetup(action.setup);
    } else if (action?.type === REPLAY_ACTION_TYPE.Decision
      && typeof action.playerId === "string"
      && typeof action.requestId === "string") {
      this.#applyDecision(this.#resolvePlayer(action.playerId), action.decision, action.requestId, action.audio);
    } else {
      throw new TypeError("无效的互动社交回放操作。");
    }
    return true;
  }

  /** 阻止通过实时接口修改回放或联机镜像。 */
  #requireLive() {
    if (this.#networkState !== null) {
      throw new Error("联机对局只播放服务器状态。");
    }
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

  /** @param {Record<string, unknown>} setup 待应用的开局数据。 */
  #applySetup(setup) {
    if (this.#actions.length > 0 || setup === null || typeof setup !== "object" || Array.isArray(setup)) {
      throw new TypeError("开局发词必须是对局的首条操作。");
    }
    const accepted = this.#rules.applySetup(setup);
    this.#actions.push({ type: REPLAY_ACTION_TYPE.Setup, setup: accepted });
  }

  /**
   * @param {string} playerId 决策座位。
   * @param {InteractionDecision} decision 待应用的决策。
   * @param {string} [requestId] 如已绑定，必须匹配当前请求。
   */
  #applyDecision(playerId, decision, requestId, audio) {
    const request = this.#rules.getRequest(playerId);
    if (request === null || request.type !== decision?.type || (requestId !== undefined && requestId !== request.id)) {
      throw new Error("玩家没有对应的当前决策请求。");
    }
    let acceptedAudio;
    if (audio !== undefined) {
      if (!["speak", "ask_question", "answer_question"].includes(decision.type)) {
        throw new TypeError("互动语音只能附加到发言、提问或回答决策。");
      }
      acceptedAudio = validateInteractionAudio(audio);
      if (this.#audioBytes + acceptedAudio.byteLength > INTERACTION_AUDIO.maxMatchBytes) {
        throw new RangeError("互动回放总音频大小超出限制。");
      }
    }
    const accepted = this.#rules.applyDecision(playerId, decision);
    const action = { type: REPLAY_ACTION_TYPE.Decision, playerId, requestId: request.id, decision: accepted };
    if (acceptedAudio !== undefined) {
      action.audio = { mimeType: acceptedAudio.mimeType, data: acceptedAudio.data };
      this.#audioBytes += acceptedAudio.byteLength;
      if (this.isReplay) this.#lastReplayAudio = { mimeType: acceptedAudio.mimeType, data: acceptedAudio.data };
    }
    this.#actions.push(action);
  }
}
