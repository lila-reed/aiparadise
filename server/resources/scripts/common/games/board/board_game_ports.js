import { GameInput, GameOutput, registerBotPorts } from "../shared/game_ports.js";

/** 每个输入端只能读到其注册座位的快照，传 null 即观战。 */
export class BoardGameInput extends GameInput {}

/** 绑定到单一座位的走棋与认输通道。 */
export class BoardGameOutput extends GameOutput {
  /** @param {import("./board_game.js").BoardMove} move 玩家选择的着法。 */
  submitAction(move) { this._submit("submitAction", move); }
  resign() { this._submit("resign"); }
}

/** 可注入本地同步搜索、异步 Worker 或测试策略。 */
export class BoardGameBotContainer extends BoardGameInput {
  #registration = null;
  #pending = null;
  #strategy;
  #output = new BoardGameOutput();

  /** @param {{ chooseAction: Function }} strategy 只接收公开局面和本方合法走法。 */
  constructor(strategy) {
    super();
    if (typeof strategy?.chooseAction !== "function") throw new TypeError("棋类 Bot 必须提供 chooseAction。");
    this.#strategy = strategy;
  }

  /** 读写端注册失败时成对回滚。 */
  registerToGame(game, seat) {
    this.#registration = registerBotPorts(
      () => game.registerInput(this, seat),
      () => game.registerOutput(this.#output, seat),
      () => { this.#registration = this.#pending = null; },
    );
    return this.#registration;
  }

  /** 切换玩法、撤销或退出时，忽略在途搜索结果。 */
  unregister() { this.#registration?.cancel(); }

  /** 同一座位同时只允许一次搜索，返回值表示是否实际提交。 */
  async takeTurn() {
    const registration = this.#registration;
    if (!registration || this.#pending) return false;
    const state = this.getState();
    if (!state.self?.legalActions.length) return false;
    this.#pending = registration;
    try {
      const move = await this.#strategy.chooseAction(state);
      if (!move || this.#registration !== registration || this.getState().revision !== state.revision) return false;
      this.#output.submitAction(move);
      return true;
    } finally {
      if (this.#pending === registration) this.#pending = null;
    }
  }
}
