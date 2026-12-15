"use strict";

/**
 * 保存一个完整回合中所有存活玩家的移动结果。
 */
export class SnakeTurnRecord {
  constructor() {
    this.turnNumber = 0;
    this.players = [];
  }
}
