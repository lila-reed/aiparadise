"use strict";

import { SnakeReplayGridPosition } from "./snakeReplayGridPosition.js";

/**
 * 保存某个回合结束时玩家的完整可观察状态。
 */
export class SnakeReplayPlayerState {
  constructor() {
    this.playerId = "";
    this.isAlive = false;
    this.isWinner = false;
    this.x = 0;
    this.y = 0;
    this.direction = 0;
    this.length = 0;
    this.segments = [];
    this.health = 100;
    this.survivalTurns = 0;
    this.beansEaten = 0;
    this.eliminatedPlayers = 0;
  }

  static fromObject(value) {
    const player = new SnakeReplayPlayerState();
    player.playerId = value.playerId;
    player.isAlive = value.isAlive;
    player.isWinner = value.isWinner;
    player.x = value.x;
    player.y = value.y;
    player.direction = value.direction;
    player.length = value.length;
    player.segments = Array.isArray(value.segments)
      ? value.segments.map(SnakeReplayGridPosition.fromObject)
      : value.segments;
    player.health = value.health ?? player.health;
    player.survivalTurns = value.survivalTurns;
    player.beansEaten = value.beansEaten;
    player.eliminatedPlayers = value.eliminatedPlayers;
    return player;
  }
}
