"use strict";

import { GridPosition } from "../dataStructures/gridPosition.js";

/**
 * 提供单个豆子的生成位置和对应回合。
 */
export class SnakeBeanGeneratedEvent {
  constructor(turnNumber = 0, position = new GridPosition()) {
    this.turnNumber = turnNumber;
    this.position = position;
  }
}
