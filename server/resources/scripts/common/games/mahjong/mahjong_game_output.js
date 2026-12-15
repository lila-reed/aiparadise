import { GameOutput } from "../shared/game_ports.js";

/** 单座位决策通道，对应输出端口的绑定方法。 */
const SUBMIT_ACTION = "submitAction";

/** @typedef {import("./mahjong_game.js").MahjongDecision} MahjongDecision */
/** @typedef {{submitAction: (decision: MahjongDecision) => void}} MahjongDecisionSink */

/**
 * 代表一名参赛玩家，向裁判提交该座位的决策。
 * @extends {GameOutput<MahjongDecisionSink>}
 */
export class MahjongGameOutput extends GameOutput {
  /** @internal @param {(decision: MahjongDecision) => void} submit 已绑定好座位的提交函数。 */
  _bindDecision(submit) {
    return this._attach({ [SUBMIT_ACTION]: submit });
  }

  /** @param {MahjongDecision} decision 从该座位的 legalActions 选定的操作。 */
  submitAction(decision) {
    this._submit(SUBMIT_ACTION, decision);
  }
}
