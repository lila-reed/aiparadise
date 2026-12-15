"use strict";

import { GridPosition } from "./gridPosition.js";
import { SnakeEliminationReason } from "./snakeEliminationReason.js";

/**
 * 记录一个玩家在单个回合中的位置变化和结果。
 */
export class SnakePlayerTurnRecord {
  constructor() {
    this.playerId = "";
    this.fromPosition = new GridPosition();
    this.toPosition = new GridPosition();
    this.direction = 0;
    this.ateBean = false;
    this.healthRestored = 0;
    this.wasEliminated = false;
    this.eliminationReason = SnakeEliminationReason.unknown;
    this.eliminatedPlayerIds = [];
  }
}
