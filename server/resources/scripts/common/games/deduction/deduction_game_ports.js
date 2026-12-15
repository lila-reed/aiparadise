import { Subscription } from "../shared/subscription.js";
import { DEDUCTION_SPEAK } from "./deduction_rules.js";

/** @typedef {import("./deduction_rules.js").DeductionDecision} DeductionDecision */
/** @typedef {import("./deduction_rules.js").DeductionRequest} DeductionRequest */
/** @typedef {import("./deduction_rules.js").DeductionSpeech} DeductionSpeech */
/** @typedef {import("./deduction_rules.js").DeductionSpeechRequest} DeductionSpeechRequest */

/**
 * @typedef {object} DeductionSeatView
 * @property {DeductionRequest|DeductionSpeechRequest|null} request 该座位当前可以响应的请求。
 */

/**
 * @typedef {object} DeductionState
 * @property {DeductionSeatView|null} self 当前座位的私有视角，旁观时为 null。
 */

/**
 * @typedef {object} DeductionStateMetadata
 * @property {boolean} isReplay 是否由回放驱动。
 * @property {string|null} speakingPlayerId 当前公开发言者。
 * @property {DeductionSpeech[]} speechHistory 当前视角能看到的发言。
 */

/**
 * 读取已绑定座位或旁观者的状态和发言请求。
 * @template {DeductionState} State
 */
export class DeductionGameInput {
  /** @type {(() => State & DeductionStateMetadata)|null} 已绑定的视角。 */
  #readState = null;

  /** @returns {boolean} 是否已注册。 */
  get isRegistered() {
    return this.#readState !== null;
  }

  /** @returns {State & DeductionStateMetadata} 当前视角的状态快照。 */
  getState() {
    if (this.#readState === null) {
      throw new Error("状态读取对象尚未注册到游戏。");
    }
    return this.#readState();
  }

  /** @returns {DeductionSpeechRequest|null} 当前玩家的发言请求。 */
  getSpeechRequest() {
    return this.requestSpeech((_, request) => request) ?? null;
  }

  /**
   * 轮到当前座位发言时调用控制器，控制器可返回同步或异步结果。
   * @template Result
   * @param {(state: State & DeductionStateMetadata, request: DeductionSpeechRequest) => Result} speaker 发言控制器。
   * @returns {Result|undefined} 控制器返回值，未轮到发言时为 undefined。
   */
  requestSpeech(speaker) {
    const state = this.getState();
    const request = state.self?.request;
    if (request?.type === DEDUCTION_SPEAK && "channel" in request) {
      return speaker(state, request);
    }
  }

  /**
   * @param {() => State & DeductionStateMetadata} readState 座位快照读取函数。
   * @returns {Subscription} 解除绑定的句柄。
   * @internal
   */
  _attach(readState) {
    if (this.isRegistered) {
      throw new Error("状态读取对象已注册到游戏。");
    }
    this.#readState = readState;
    return new Subscription(() => {
      this.#readState = null;
    });
  }
}

/** 将决策绑定到一个座位，并读取该座位可见的发言历史。 */
export class DeductionGameOutput {
  /** @type {{ submit: (decision: DeductionDecision, requestId?: string) => void, read: () => DeductionSpeech[] }|null} 已绑定的座位接口。 */
  #source = null;

  /** @returns {boolean} 是否已注册。 */
  get isRegistered() {
    return this.#source !== null;
  }

  /**
   * @param {DeductionDecision} decision 发言或当前玩法请求的决策。
   * @param {string} [requestId] 读取决策请求时的标识，异步调用时应提供。
   */
  submitDecision(decision, requestId) {
    if (this.#source === null) {
      throw new Error("决策提交对象尚未注册到游戏。");
    }
    this.#source.submit(decision, requestId);
  }

  /**
   * @param {string|null} [text] 发言文本，null 表示跳过。
   * @param {string} [requestId] 发言请求的标识。
   */
  speak(text = null, requestId) {
    this.submitDecision({ type: DEDUCTION_SPEAK, value: text }, requestId);
  }

  /** @returns {DeductionSpeech[]} 当前座位可见的发言历史。 */
  getSpeechHistory() {
    if (this.#source === null) {
      throw new Error("决策提交对象尚未注册到游戏。");
    }
    return this.#source.read();
  }

  /**
   * @param {(decision: DeductionDecision, requestId?: string) => void} submit 提交已绑定座位的决策。
   * @param {() => DeductionSpeech[]} read 读取已绑定座位的发言历史。
   * @returns {Subscription} 解除绑定的句柄。
   * @internal
   */
  _attach(submit, read) {
    if (this.isRegistered) {
      throw new Error("决策提交对象已注册到游戏。");
    }
    this.#source = { submit, read };
    return new Subscription(() => {
      this.#source = null;
    });
  }
}

/**
 * @template {DeductionState} State
 * @typedef {object} DeductionBot
 * @property {(state: State & DeductionStateMetadata) => DeductionDecision|Promise<DeductionDecision>} decide 决定当前操作，亦可处理发言。
 * @property {(state: State & DeductionStateMetadata, request: DeductionSpeechRequest) => string|null|Promise<string|null>} [speak] 单独处理发言的可选方法。
 */

/**
 * 让各玩法的 Bot 容器继承自己的 Input，并复用双向注册和异步决策保护。
 * @template {DeductionState} State
 * @template {DeductionGameOutput} Output
 * @param {new () => DeductionGameInput<State>} InputType 玩法的读取接口类型。
 * @param {new () => Output} OutputType 玩法的决策接口类型。
 */
export function createDeductionBotContainer(InputType, OutputType) {
  return class extends InputType {
    /** @type {DeductionBot<State>} 当前策略。 */
    #bot;
    /** @type {Output} 当前座位的决策接口。 */
    #output;
    /** @type {Subscription|null} 双向绑定的取消句柄。 */
    #registration = null;
    /** @type {{ registration: Subscription, requestId: string }|null} 正在等待的异步请求。 */
    #pending = null;

    /**
     * @param {DeductionBot<State>} bot 同步或异步策略。
     * @param {Output} [output] 玩法对应的决策接口。
     */
    constructor(bot, output = new OutputType()) {
      super();
      if (typeof bot?.decide !== "function" || (bot.speak !== undefined && typeof bot.speak !== "function")) {
        throw new TypeError("Bot 必须提供 decide 方法，speak 方法可选。");
      }
      if (!(output instanceof OutputType)) {
        throw new TypeError("Bot 必须使用该玩法的决策接口。");
      }
      this.#bot = bot;
      this.#output = output;
    }

    /** @returns {Output} 当前座位的决策接口。 */
    get output() {
      return this.#output;
    }

    /**
     * @param {import("./deduction_game.js").DeductionGame<State>} game 目标游戏。
     * @param {string|number} targetPlayer 玩家标识或从 0 起算的座位。
     * @returns {Subscription} 解除两个接口的绑定。
     */
    registerToGame(game, targetPlayer) {
      const input = game.registerInput(this, targetPlayer);
      try {
        const output = game.registerOutput(this.#output, targetPlayer);
        this.#registration = new Subscription(() => {
          this.#registration = null;
          this.#pending = null;
          input.cancel();
          output.cancel();
        });
        return this.#registration;
      } catch (error) {
        input.cancel();
        throw error;
      }
    }

    /** 解除当前座位的状态和决策绑定。 */
    unregister() {
      this.#registration?.cancel();
    }

    /** @returns {Promise<boolean>} 是否响应并提交了一次当前请求。 */
    async takeTurn() {
      const registration = this.#registration;
      if (registration === null) {
        throw new Error("Bot 尚未注册到游戏。");
      }
      const state = this.getState();
      const request = state.self?.request;
      if (request == null || this.#pending?.requestId === request.id) {
        return false;
      }

      const pending = { registration, requestId: request.id };
      this.#pending = pending;
      try {
        const speaker = this.#bot.speak;
        const decision = request.type === DEDUCTION_SPEAK && speaker !== undefined
          ? { type: DEDUCTION_SPEAK, value: await this.requestSpeech((view, prompt) => speaker.call(this.#bot, view, prompt)) }
          : await this.#bot.decide(state);
        if (this.#registration !== pending.registration || this.getState().self?.request?.id !== pending.requestId) {
          return false;
        }
        this.#output.submitDecision(decision, pending.requestId);
        return true;
      } finally {
        if (this.#pending === pending) {
          this.#pending = null;
        }
      }
    }
  };
}
