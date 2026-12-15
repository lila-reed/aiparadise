import { registerPokerBotPorts } from "../poker_game_ports.js";
import { HeartsGame } from "./hearts_game.js";
import { HeartsGameInput } from "./hearts_game_input.js";
import { HeartsGameOutput } from "./hearts_game_output.js";

/** @typedef {import("./hearts_game.js").HeartsState} HeartsState */
/** @typedef {import("../../shared/subscription.js").Subscription} Subscription */

/**
 * @typedef {object} HeartsBot
 * @property {(state: HeartsState) => string[]|Promise<string[]>} choosePass 选择要交出的三张牌。
 * @property {(state: HeartsState) => string|Promise<string>} chooseCard 从合法出牌中选择一张牌。
 */

/** 为一个机器人绑定同一座位的视角和决策提交对象。 */
export class HeartsGameBotContainer extends HeartsGameInput {
  /** @type {HeartsBot} 机器人策略。 */
  #bot;
  /** @type {HeartsGameOutput} 机器人的决策提交对象。 */
  #output;
  /** @type {Subscription|null} 成对解除两个注册的句柄。 */
  #registration = null;

  /**
   * @param {HeartsBot} bot 支持同步或异步决策的策略对象。
   * @param {HeartsGameOutput} [output] 机器人的决策提交对象。
   */
  constructor(bot, output = new HeartsGameOutput()) {
    super();
    if (typeof bot?.choosePass !== "function" || typeof bot.chooseCard !== "function") {
      throw new TypeError("机器人必须提供 choosePass 和 chooseCard。");
    }
    if (!(output instanceof HeartsGameOutput)) {
      throw new TypeError("机器人必须使用 HeartsGameOutput 提交决策。");
    }
    this.#bot = bot;
    this.#output = output;
  }

  /** @returns {HeartsGameOutput} 当前容器的决策提交对象。 */
  get output() {
    return this.#output;
  }

  /**
   * 将状态和决策接口同时注册到一个座位。
   * @param {HeartsGame} game 目标游戏。
   * @param {string|number} targetPlayer 玩家标识或从 0 开始的座位索引。
   * @returns {Subscription} 可解除两个接口绑定的句柄。
   */
  registerToGame(game, targetPlayer) {
    if (!(game instanceof HeartsGame)) {
      throw new TypeError("机器人必须注册到 HeartsGame。");
    }
    this.#registration = registerPokerBotPorts(
      () => game.registerInput(this, targetPlayer),
      () => game.registerOutput(this.#output, targetPlayer),
      () => {
        this.#registration = null;
      }
    );
    return this.#registration;
  }

  /** 解除本容器的状态读取和决策提交绑定。 */
  unregister() {
    this.#registration?.cancel();
  }

  /**
   * 在本座位需要换牌或出牌时，请求并提交一次机器人决策。
   * @returns {Promise<boolean>} 是否成功提交决策。
   */
  async takeTurn() {
    const registration = this.#registration;
    if (registration === null) {
      throw new Error("机器人尚未注册到游戏。");
    }
    const state = this.getState();
    const player = state.self;
    if (player === null || (!player.canPass && player.legalCards.length === 0)) {
      return false;
    }

    const { roundNumber, phase, completedTricks } = state;
    const trickIndex = completedTricks.length;
    /** @type {{cardsToPass: string[]}|{cardToPlay: string}} */
    const decision = player.canPass
      ? { cardsToPass: await this.#bot.choosePass(state) }
      : { cardToPlay: await this.#bot.chooseCard(state) };
    if (this.#registration !== registration) {
      return false;
    }
    const current = this.getState();
    if (current.roundNumber !== roundNumber || current.phase !== phase || current.self === null) {
      return false;
    }

    if ("cardsToPass" in decision) {
      if (!current.self.canPass) {
        return false;
      }
      this.#output.submitPass(decision.cardsToPass);
      return true;
    }
    if (current.self.legalCards.length > 0 && current.completedTricks.length === trickIndex) {
      this.#output.playCard(decision.cardToPlay);
      return true;
    }
    return false;
  }
}
