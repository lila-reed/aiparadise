import { PokerGameOutput } from "../poker_game_ports.js";

/**
 * @typedef {object} LandloadDecisionSink
 * @property {(score: number) => void} submitBid 提交本座位的叫分。
 * @property {(cardIds: string[]) => void} playCards 提交本座位的出牌或过牌。
 */

/**
 * 将人类玩家或机器人的决策提交到已绑定座位。
 * @extends {PokerGameOutput<LandloadDecisionSink>}
 */
export class LandloadGameOutput extends PokerGameOutput {
  /** @param {number} score 叫 1 至 3 分，0 表示不叫。 */
  submitBid(score) {
    this._submit("submitBid", score);
  }

  /** @param {string[]} cardIds 打出的牌标识，空数组表示过牌。 */
  playCards(cardIds) {
    this._submit("playCards", cardIds);
  }
}
