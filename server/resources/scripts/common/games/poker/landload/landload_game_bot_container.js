import { registerPokerBotPorts } from "../poker_game_ports.js";
import { LandloadGame } from "./landload_game.js";
import { LandloadGameInput } from "./landload_game_input.js";
import { LandloadGameOutput } from "./landload_game_output.js";

/** @typedef {import("./landload_game.js").LandloadState} LandloadState */
/** @typedef {import("../../shared/subscription.js").Subscription} Subscription */

/**
 * @typedef {object} LandloadBot
 * @property {(state: LandloadState) => number|Promise<number>} chooseBid 选择叫分，返回 0 表示不叫。
 * @property {(state: LandloadState) => string[]|Promise<string[]>} choosePlay 选择出牌，返回空数组表示过牌。
 */

/** 为机器人绑定同一座位的状态和决策提交接口。 */
export class LandloadGameBotContainer extends LandloadGameInput {
  /** @type {LandloadBot} 同步或异步机器人策略。 */
  #bot;
  /** @type {LandloadGameOutput} 决策提交接口。 */
  #output;
  /** @type {Subscription|null} 状态和决策提交的绑定句柄。 */
  #registration = null;

  /**
   * @param {LandloadBot} bot 机器人决策策略。
   * @param {LandloadGameOutput} [output] 机器人的决策提交接口。
   */
  constructor(bot, output = new LandloadGameOutput()) {
    super();
    if (typeof bot?.chooseBid !== "function" || typeof bot.choosePlay !== "function") {
      throw new TypeError("机器人必须提供 chooseBid 和 choosePlay。");
    }
    if (!(output instanceof LandloadGameOutput)) {
      throw new TypeError("机器人必须使用 LandloadGameOutput 提交决策。");
    }
    this.#bot = bot;
    this.#output = output;
  }

  /** @returns {LandloadGameOutput} 机器人的决策提交接口。 */
  get output() {
    return this.#output;
  }

  /**
   * @param {LandloadGame} game 目标对局。
   * @param {string|number} targetPlayer 玩家标识或座位索引。
   * @returns {Subscription} 解除两个接口绑定的句柄。
   */
  registerToGame(game, targetPlayer) {
    if (!(game instanceof LandloadGame)) {
      throw new TypeError("机器人必须注册到 LandloadGame。");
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

  /** 解除状态和决策提交的绑定。 */
  unregister() {
    this.#registration?.cancel();
  }

  /** @returns {Promise<boolean>} 是否成功提交了本座位的一次决策。 */
  async takeTurn() {
    const registration = this.#registration;
    if (registration === null) {
      throw new Error("机器人尚未注册到游戏。");
    }
    const state = this.getState();
    const player = state.self;
    if (player === null || player.playerId !== state.currentPlayerId) {
      return false;
    }

    const actionCount = state.actionCount;
    /** @type {{score: number}|{cardIds: string[]}} */
    const decision = player.legalBids.length > 0
      ? { score: await this.#bot.chooseBid(state) }
      : { cardIds: await this.#bot.choosePlay(state) };
    if (this.#registration !== registration || this.getState().actionCount !== actionCount) {
      return false;
    }

    if ("score" in decision) {
      this.#output.submitBid(decision.score);
    } else {
      this.#output.playCards(decision.cardIds);
    }
    return true;
  }
}
