"use strict";

import { SnakeEliminationReason } from "./snakeEliminationReason.js";

/**
 * 保存一个回合中玩家的移动方向、位置和结果。
 */
export class SnakeReplayPlayerTurn {
  constructor() {
    this.playerId = "";
    this.fromX = 0;
    this.fromY = 0;
    this.toX = 0;
    this.toY = 0;
    this.direction = 0;
    this.ateBean = false;
    this.healthRestored = 0;
    this.wasEliminated = false;
    this.eliminationReason = SnakeEliminationReason.unknown;
    this.eliminatedPlayerIds = [];
  }

  static fromObject(value) {
    const playerTurn = new SnakeReplayPlayerTurn();
    playerTurn.playerId = value.playerId;
    playerTurn.fromX = value.fromX;
    playerTurn.fromY = value.fromY;
    playerTurn.toX = value.toX;
    playerTurn.toY = value.toY;
    playerTurn.direction = value.direction;
    playerTurn.ateBean = value.ateBean;
    playerTurn.healthRestored = value.healthRestored ?? playerTurn.healthRestored;
    playerTurn.wasEliminated = value.wasEliminated;
    playerTurn.eliminationReason =
      value.eliminationReason ?? playerTurn.eliminationReason;
    playerTurn.eliminatedPlayerIds = Array.isArray(value.eliminatedPlayerIds)
      ? [...value.eliminatedPlayerIds]
      : value.eliminatedPlayerIds;
    return playerTurn;
  }
}
