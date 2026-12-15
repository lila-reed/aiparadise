import { registerBotPorts } from "../shared/game_ports.js";
import { MahjongGame } from "./mahjong_game.js";
import { MahjongGameInput } from "./mahjong_game_input.js";
import { MahjongGameOutput } from "./mahjong_game_output.js";

const INVALID_BOT = "麻将机器人必须提供 chooseAction。";
const INVALID_OUTPUT = "麻将机器人需要 MahjongGameOutput 决策接口。";
const INVALID_GAME = "麻将机器人必须注册到 MahjongGame。";
const BOT_NOT_BOUND = "麻将机器人尚未注册到游戏。";

/** @typedef {import("./mahjong_game.js").MahjongDecision} MahjongDecision */
/** @typedef {import("./mahjong_game.js").MahjongState} MahjongState */
/** @typedef {import("../shared/subscription.js").Subscription} Subscription */
/**
 * @typedef {object} MahjongBot
 * @property {(state: MahjongState) => MahjongDecision|null|Promise<MahjongDecision|null>} chooseAction
 * 从该座位的合法选项中选择动作，可异步返回；返回 null 时不提交。
 */

/** 将任意符合 MahjongBot 接口的策略绑定到同一座位的读写端口。 */
export class MahjongGameBotContainer extends MahjongGameInput {
  /** @type {MahjongBot} 只接收本座位视角的策略。 */
  #bot;
  /** @type {MahjongGameOutput} 策略使用的决策通道。 */
  #output;
  /** @type {Subscription|null} 成对解绑的句柄。 */
  #registration = null;
  /** @type {Subscription|null} 有异步决策等待返回的绑定。 */
  #pending = null;

  /**
   * @param {MahjongBot} bot 可替换的决策策略。
   * @param {MahjongGameOutput} [output] 供调用方注入的决策通道。
   */
  constructor(bot, output = new MahjongGameOutput()) {
    super();
    if (typeof bot?.chooseAction !== "function") throw new TypeError(INVALID_BOT);
    if (!(output instanceof MahjongGameOutput)) throw new TypeError(INVALID_OUTPUT);
    this.#bot = bot;
    this.#output = output;
  }

  /** @returns {MahjongGameOutput} 机器人的决策通道。 */
  get output() {
    return this.#output;
  }

  /**
   * @param {MahjongGame} game 目标对局。
   * @param {string|number} seat 玩家标识或座位索引。
   * @returns {Subscription} 可取消这次读写绑定的句柄。
   */
  registerToGame(game, seat) {
    if (!(game instanceof MahjongGame)) throw new TypeError(INVALID_GAME);
    this.#registration = registerBotPorts(
      () => game.registerInput(this, seat), () => game.registerOutput(this.#output, seat),
      () => {
        this.#registration = null;
        this.#pending = null;
      },
    );
    return this.#registration;
  }

  /** 解绑当前座位。随后返回的异步决策会被丢弃。 */
  unregister() {
    this.#registration?.cancel();
  }

  /** @returns {Promise<boolean>} 本座位有合法操作时推进一步，返回是否成功提交。 */
  async takeTurn() {
    const registration = this.#registration;
    if (!registration) throw new Error(BOT_NOT_BOUND);
    if (this.#pending === registration) return false;
    const state = this.getState();
    if (!state.self?.legalActions.length) return false;
    const revision = state.actionCount;
    this.#pending = registration;
    try {
      const decision = await this.#bot.chooseAction(state);
      if (!decision || registration !== this.#registration || this.getState().actionCount !== revision) return false;
      this.#output.submitAction(decision);
      return true;
    } finally {
      if (this.#pending === registration) this.#pending = null;
    }
  }
}
