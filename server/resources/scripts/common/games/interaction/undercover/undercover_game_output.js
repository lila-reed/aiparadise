import { InteractionGameOutput } from "../interaction_game_ports.js";
import { INTERACTION_SPEAK } from "../interaction_rules.js";
import { UndercoverDecisionType } from "./undercover_rules.js";

/** 从已绑定的谁是卧底座位提交描述发言或投票。 */
export class UndercoverGameOutput extends InteractionGameOutput {
  /**
   * 提交本轮对自己词语的描述发言。
   * @param {string} text 描述文本。
   * @param {string} [requestId] 本次请求的标识。
   */
  speak(text, requestId) {
    this.submitDecision({ type: INTERACTION_SPEAK, value: text }, requestId);
  }

  /**
   * 提交投票淘汰目标。
   * @param {string} targetId 投出的目标玩家标识。
   * @param {string} [requestId] 本次请求的标识。
   */
  vote(targetId, requestId) {
    this.submitDecision({ type: UndercoverDecisionType.Vote, value: targetId }, requestId);
  }
}
