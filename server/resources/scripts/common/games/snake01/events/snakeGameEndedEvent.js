"use strict";

/**
 * 提供游戏结束时的胜者列表；列表为空表示无人获胜。
 */
export class SnakeGameEndedEvent {
  constructor(turnNumber = 0, winnerPlayerIds = []) {
    this.turnNumber = turnNumber;
    this.winnerPlayerIds = winnerPlayerIds;
  }
}
