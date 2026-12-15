import { DeductionGameOutput } from "../deduction_game_ports.js";
import { AvalonDecisionType } from "./avalon_rules.js";

/** 从已绑定的阿瓦隆座位提交操作。 */
export class AvalonGameOutput extends DeductionGameOutput {
  /**
   * @param {readonly string[]} teamIds 队长选出的任务队员。
   * @param {string} [requestId] 本次请求的标识。
   */
  proposeTeam(teamIds, requestId) {
    this.submitDecision({ type: AvalonDecisionType.ProposeTeam, value: teamIds }, requestId);
  }

  /**
   * @param {boolean} approve 是否同意当前队伍。
   * @param {string} [requestId] 本次请求的标识。
   */
  voteForTeam(approve, requestId) {
    this.submitDecision({ type: AvalonDecisionType.TeamVote, value: approve }, requestId);
  }

  /**
   * @param {boolean} support 是否提交任务成功牌。
   * @param {string} [requestId] 本次请求的标识。
   */
  voteOnQuest(support, requestId) {
    this.submitDecision({ type: AvalonDecisionType.QuestVote, value: support }, requestId);
  }

  /**
   * @param {string} targetId 刺客认为是梅林的玩家。
   * @param {string} [requestId] 本次请求的标识。
   */
  assassinate(targetId, requestId) {
    this.submitDecision({ type: AvalonDecisionType.Assassinate, value: targetId }, requestId);
  }
}
