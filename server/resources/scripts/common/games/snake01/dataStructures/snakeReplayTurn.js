"use strict";

import { SnakeReplayGridPosition } from "./snakeReplayGridPosition.js";
import { SnakeReplayPlayerState } from "./snakeReplayPlayerState.js";
import { SnakeReplayPlayerTurn } from "./snakeReplayPlayerTurn.js";

/**
 * 保存一个回合的完整状态快照和玩家移动记录。
 */
export class SnakeReplayTurn {
  constructor() {
    this.turnNumber = 0;
    this.beansGenerated = 0;
    this.beansEaten = 0;
    this.isGameOver = false;
    this.players = [];
    this.beans = [];
    this.playerTurns = [];
  }

  static fromObject(value) {
    const turn = new SnakeReplayTurn();
    turn.turnNumber = value.turnNumber;
    turn.beansGenerated = value.beansGenerated;
    turn.beansEaten = value.beansEaten;
    turn.isGameOver = value.isGameOver;
    turn.players = Array.isArray(value.players)
      ? value.players.map(SnakeReplayPlayerState.fromObject)
      : value.players;
    turn.beans = Array.isArray(value.beans)
      ? value.beans.map(SnakeReplayGridPosition.fromObject)
      : value.beans;
    turn.playerTurns = Array.isArray(value.playerTurns)
      ? value.playerTurns.map(SnakeReplayPlayerTurn.fromObject)
      : value.playerTurns;
    return turn;
  }

  clone() {
    return SnakeReplayTurn.fromObject(this);
  }
}
