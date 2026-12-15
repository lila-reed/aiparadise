"use strict";

import { GridPosition } from "../dataStructures/gridPosition.js";
import { SnakeEliminationReason } from "../dataStructures/snakeEliminationReason.js";

/**
 * 提供玩家出局信息，以及获得淘汰归因的其他玩家。
 */
export class SnakePlayerEliminatedEvent {
  constructor(
    turnNumber = 0,
    playerId = "",
    position = new GridPosition(),
    killerPlayerIds = [],
    eliminationReason = SnakeEliminationReason.unknown
  ) {
    this.turnNumber = turnNumber;
    this.playerId = playerId;
    this.position = position;
    this.killerPlayerIds = killerPlayerIds;
    this.eliminationReason = eliminationReason;
  }
}
