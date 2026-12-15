"use strict";

import { GridPosition } from "../dataStructures/gridPosition.js";

/**
 * 提供玩家吃到豆子的回合和位置。
 */
export class SnakePlayerAteBeanEvent {
  constructor(
    turnNumber = 0,
    playerId = "",
    position = new GridPosition(),
    healthRestored = 0
  ) {
    this.turnNumber = turnNumber;
    this.playerId = playerId;
    this.position = position;
    this.healthRestored = healthRestored;
  }
}
