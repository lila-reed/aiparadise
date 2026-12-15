"use strict";

import { SnakeEliminationReason } from "../dataStructures/snakeEliminationReason.js";

/**
 * 表示规则对一个玩家移动的判定结果。
 */
export class SnakeMoveResolution {
  constructor(playerId) {
    this.playerId = playerId;
    this.isEliminated = false;
    this.isEliminatedByBodyCollision = false;
    this.eliminationReason = SnakeEliminationReason.unknown;
    this.killerPlayerIds = [];
  }
}
