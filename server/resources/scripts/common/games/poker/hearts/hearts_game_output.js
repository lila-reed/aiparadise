import { PokerGameOutput } from "../poker_game_ports.js";

/**
 * @typedef {object} HeartsDecisionSink
 * @property {(cardIds: string[]) => void} submitPass 提交当前座位的换牌选择。
 * @property {(cardId: string) => void} playCard 提交当前座位的出牌。
 */

/**
 * 接收人类玩家或机器人对已绑定座位的决策。
 * @extends {PokerGameOutput<HeartsDecisionSink>}
 */
export class HeartsGameOutput extends PokerGameOutput {
  /**
   * 向游戏提交三张换牌。
   * @param {string[]} cardIds 要交出的牌标识。
   */
  submitPass(cardIds) {
    this._submit("submitPass", cardIds);
  }

  /**
   * 向游戏提交一张出牌。
   * @param {string} cardId 要打出的牌标识。
   */
  playCard(cardId) {
    this._submit("playCard", cardId);
  }
}
