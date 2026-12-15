"use strict";

/**
 * 描述玩家被淘汰的原因。
 */
export class SnakeEliminationReason {
  static wallCollision = "wallCollision";
  static bodyCollision = "bodyCollision";
  static headCollision = "headCollision";
  static healthDepleted = "healthDepleted";
  /** Bot 执行失败或未在时限内返回合法方向。 */
  static botFailed = "botFailed";
  static unknown = "unknown";

  static isValid(reason) {
    return reason === SnakeEliminationReason.wallCollision
      || reason === SnakeEliminationReason.bodyCollision
      || reason === SnakeEliminationReason.headCollision
      || reason === SnakeEliminationReason.healthDepleted
      || reason === SnakeEliminationReason.botFailed
      || reason === SnakeEliminationReason.unknown;
  }
}

Object.freeze(SnakeEliminationReason);
