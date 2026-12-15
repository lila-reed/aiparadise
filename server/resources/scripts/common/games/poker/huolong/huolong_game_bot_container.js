import { registerPokerBotPorts } from "../poker_game_ports.js";
import { HuolongGame } from "./huolong_game.js";
import { HuolongGameInput } from "./huolong_game_input.js";
import { HuolongGameOutput } from "./huolong_game_output.js";
import { HuolongPhase } from "./huolong_rules.js";

/** @typedef {import("./huolong_types.js").HuolongState} HuolongState */
/** @typedef {import("../../shared/subscription.js").Subscription} Subscription */

/**
 * @typedef {object} HuolongBot
 * @property {(state: HuolongState) => boolean|Promise<boolean>} chooseDeclaration 是否亮王定主。
 * @property {(state: HuolongState) => string[]|Promise<string[]>} chooseBottom 庄家要扣的牌。
 * @property {(state: HuolongState) => string[]|Promise<string[]>} chooseJokers 非庄家要栽的王，空数组表示跳过。
 * @property {(state: HuolongState) => string[]|Promise<string[]>} chooseExchange 取回的可选同点副牌。
 * @property {(state: HuolongState) => string[]|Promise<string[]>} choosePlay 此墩要出的牌。
 */

/** @type {readonly (keyof HuolongBot)[]} 座位策略提供的方法。 */
const BOT_METHODS = ["chooseDeclaration", "chooseBottom", "chooseJokers", "chooseExchange", "choosePlay"];

/** 将攉龙机器人的状态读取和决策提交绑定到同一座位。 */
export class HuolongGameBotContainer extends HuolongGameInput {
  /** @type {HuolongBot} 机器人策略。 */
  #bot;
  /** @type {HuolongGameOutput} 座位决策端口。 */
  #output;
  /** @type {Subscription|null} 两个端口的注册句柄。 */
  #registration = null;

  /**
   * @param {HuolongBot} bot 支持同步或异步决策的策略。
   * @param {HuolongGameOutput} [output] 绑定座位的决策端口。
   */
  constructor(bot, output = new HuolongGameOutput()) {
    super();
    if (BOT_METHODS.some((method) => typeof bot?.[method] !== "function")) {
      throw new TypeError("攉龙机器人必须提供定主、扣底、栽王、换牌和出牌决策。");
    }
    if (!(output instanceof HuolongGameOutput)) throw new TypeError("机器人必须使用 HuolongGameOutput。");
    this.#bot = bot;
    this.#output = output;
  }

  /** @returns {HuolongGameOutput} 当前决策端口。 */
  get output() {
    return this.#output;
  }

  /**
   * @param {HuolongGame} game 目标游戏。
   * @param {string|number} targetPlayer 玩家标识或从 0 开始的座位索引。
   * @returns {Subscription} 解除座位绑定的句柄。
   */
  registerToGame(game, targetPlayer) {
    if (!(game instanceof HuolongGame)) throw new TypeError("机器人必须注册到 HuolongGame。");
    this.#registration = registerPokerBotPorts(
      () => game.registerInput(this, targetPlayer),
      () => game.registerOutput(this.#output, targetPlayer),
      () => { this.#registration = null; },
    );
    return this.#registration;
  }

  /** 解除当前座位的绑定。 */
  unregister() {
    this.#registration?.cancel();
  }

  /** @returns {Promise<boolean>} 本次是否提交一步有效操作。 */
  async takeTurn() {
    const registration = this.#registration;
    if (!registration) throw new Error("机器人尚未注册到游戏。");
    const state = this.getState();
    const submit = await this.#chooseAction(state);
    if (!submit || this.#registration !== registration || this.getState().actionCount !== state.actionCount) {
      return false;
    }
    submit();
    return true;
  }

  /**
   * @param {HuolongState} state 决策时的座位快照。
   * @returns {Promise<(() => void)|null>} 确认快照仍有效后才提交的操作。
   */
  async #chooseAction(state) {
    const player = state.self;
    if (!player) return null;
    const isTurn = player.playerId === state.currentPlayerId;
    if (state.phase === HuolongPhase.Drawing) {
      if (player.canDeclareTrump && await this.#bot.chooseDeclaration(state)) return () => this.#output.declareTrump();
      return isTurn ? () => this.#output.drawCard() : null;
    }
    if (!isTurn) return null;
    switch (state.phase) {
      case HuolongPhase.ReturningBottom: {
        const cards = await this.#bot.chooseBottom(state);
        return () => this.#output.returnBottomCards(cards);
      }
      case HuolongPhase.PlantingJokers: {
        const cards = await this.#bot.chooseJokers(state);
        return () => this.#output.plantJokers(cards);
      }
      case HuolongPhase.TakingBottom: {
        const cards = await this.#bot.chooseExchange(state);
        return () => this.#output.takeBottomCards(cards);
      }
      case HuolongPhase.Playing: {
        const cards = await this.#bot.choosePlay(state);
        return () => this.#output.playCards(cards);
      }
      default:
        return null;
    }
  }
}
