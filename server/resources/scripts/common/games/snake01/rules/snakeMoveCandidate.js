"use strict";

/**
 * 表示玩家在当前回合准备执行的一次移动。
 */
export class SnakeMoveCandidate {
  constructor(playerId, fromPosition, toPosition, direction, length) {
    this.playerId = playerId;
    this.fromPosition = fromPosition;
    this.toPosition = toPosition;
    this.direction = direction;
    this.length = length;
  }
}
