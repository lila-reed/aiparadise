"use strict";

import { GridPosition } from "./gridPosition.js";

/**
 * 表示玩家状态和累计数据的独立快照。
 */
export class SnakePlayerSnapshot {
  constructor() {
    this.playerId = "";
    this.isAlive = false;
    this.isWinner = false;
    this.position = new GridPosition();
    this.direction = 0;
    this.length = 0;
    this.segments = [];
    this.health = 0;
    this.survivalTurns = 0;
    this.beansEaten = 0;
    this.eliminatedPlayers = 0;
  }
}
