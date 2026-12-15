"use strict";

/**
 * 提供游戏启动时的棋盘尺寸和玩家列表。
 */
export class SnakeGameStartedEvent {
  constructor(width = 0, height = 0, playerIds = []) {
    this.width = width;
    this.height = height;
    this.playerIds = playerIds;
  }
}
