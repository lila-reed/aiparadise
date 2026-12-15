"use strict";

/**
 * 标识可在录像回放中重新发布的游戏事件类型。
 */
export class SnakeReplayEventType {
  static gameStarted = "gameStarted";
  static beanGenerated = "beanGenerated";
  static playerAteBean = "playerAteBean";
  static playerEliminated = "playerEliminated";
  static gameEnded = "gameEnded";

  static isValid(type) {
    return type === SnakeReplayEventType.gameStarted
      || type === SnakeReplayEventType.beanGenerated
      || type === SnakeReplayEventType.playerAteBean
      || type === SnakeReplayEventType.playerEliminated
      || type === SnakeReplayEventType.gameEnded;
  }
}

Object.freeze(SnakeReplayEventType);
