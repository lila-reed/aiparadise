import { DeductionGameOutput } from "../deduction_game_ports.js";
import { WerewolfDecisionType } from "./werewolf_rules.js";

/** 从已绑定的狼人杀座位提交操作。 */
export class WerewolfGameOutput extends DeductionGameOutput {
  /**
   * @param {string|null} targetId 狼人选择的袭击目标，null 为弃票。
   * @param {string} [requestId] 本次请求的标识。
   */
  voteAsWolf(targetId, requestId) {
    this.submitDecision({ type: WerewolfDecisionType.WolfVote, value: targetId }, requestId);
  }

  /**
   * @param {string|null} targetId 守护的座位，null 为本夜空守。
   * @param {string} [requestId] 本次请求的标识。
   */
  guard(targetId, requestId) {
    this.submitDecision({ type: WerewolfDecisionType.Guard, value: targetId }, requestId);
  }

  /**
   * @param {string} targetId 先知查验的座位。
   * @param {string} [requestId] 本次请求的标识。
   */
  inspect(targetId, requestId) {
    this.submitDecision({ type: WerewolfDecisionType.Inspect, value: targetId }, requestId);
  }

  /**
   * @param {import("./werewolf_game.js").WerewolfWitchChoice|null} choice 女巫用药选择，null 表示跳过。
   * @param {string} [requestId] 本次请求的标识。
   */
  usePotion(choice, requestId) {
    this.submitDecision({ type: WerewolfDecisionType.Witch, value: choice }, requestId);
  }

  /**
   * @param {string|null} targetId 放逐目标，null 表示弃票。
   * @param {string} [requestId] 本次请求的标识。
   */
  voteToExile(targetId, requestId) {
    this.submitDecision({ type: WerewolfDecisionType.DayVote, value: targetId }, requestId);
  }

  /**
   * @param {string|null} targetId 猎人开枪的目标，null 表示放弃。
   * @param {string} [requestId] 本次请求的标识。
   */
  hunt(targetId, requestId) {
    this.submitDecision({ type: WerewolfDecisionType.Hunt, value: targetId }, requestId);
  }
}
