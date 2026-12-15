import { InteractionGameOutput } from "../interaction_game_ports.js";
import { HedbanzDecisionType } from "./hedbanz_rules.js";

/** 从已绑定的额头猜词座位提交提问、二元解答或猜词决策。 */
export class HedbanzGameOutput extends InteractionGameOutput {
  /**
   * 轮到自己提问时，向指定玩家或全体其他在场玩家发起二元问题。
   * @param {string} question 二元问题内容。
   * @param {string|null} [targetId=null] 指定回答玩家标识，null 表示全体其他在场玩家。
   * @param {string} [requestId] 本次请求的标识。
   */
  askQuestion(question, targetId = null, requestId) {
    this.submitDecision({ type: HedbanzDecisionType.AskQuestion, value: { question, targetId } }, requestId);
  }

  /**
   * 回复提问玩家的二元问题（如“是/否”“对/不对”“有/没有”“大/小”等）。
   * @param {string} answer 二元回答文本。
   * @param {string} [requestId] 本次请求的标识。
   */
  answerQuestion(answer, requestId) {
    this.submitDecision({ type: HedbanzDecisionType.AnswerQuestion, value: answer }, requestId);
  }

  /**
   * 收到解答后进行猜词，或传入 null 放弃本回合猜测机会。
   * @param {string|null} [word=null] 猜测的词语，null 表示不猜词。
   * @param {string} [requestId] 本次请求的标识。
   */
  guessWord(word = null, requestId) {
    this.submitDecision({ type: HedbanzDecisionType.GuessWord, value: word }, requestId);
  }

  /**
   * 收到解答后跳过本回合猜词，不消耗猜测机会。
   * @param {string} [requestId] 本次请求的标识。
   */
  skipGuess(requestId) {
    this.guessWord(null, requestId);
  }
}
