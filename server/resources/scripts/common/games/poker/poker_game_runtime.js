import { TableRuntime } from "../shared/table_runtime.js";
import { createPokerDeck } from "./poker_cards.js";

/**
 * 校验实时与回放操作所要求的玩法阶段。
 * @param {string} actualPhase 对局当前阶段。
 * @param {string} expectedPhase 操作要求的阶段。
 */
export function requirePokerPhase(actualPhase, expectedPhase) {
  if (actualPhase !== expectedPhase) {
    throw new Error(`当前阶段 ${actualPhase} 无法执行该操作。`);
  }
}

/**
 * 在通用牌桌上按扑克规则构造牌组。
 * @template Action
 * @extends {TableRuntime<Action>}
 */
export class PokerGameRuntime extends TableRuntime {
  /**
   * 洗牌后提交发牌操作。随机源失败时不提交操作。
   * @param {boolean} includeJokers 是否使用大小王。
   * @param {(deck: string[]) => Action} createAction 构造玩法的发牌操作。
   */
  deal(includeJokers, createAction) {
    this.dealDeck(createPokerDeck(includeJokers), createAction);
  }
}
