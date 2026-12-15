"use strict";

import { GridPosition } from "../dataStructures/gridPosition.js";
import { SnakePlayerDefinition } from "../dataStructures/snakePlayerDefinition.js";

/**
 * 保存单个玩家的可变运行状态，仅由游戏运行时组件管理。
 */
export class SnakePlayerState {
  constructor(definition, maximumHealth) {
    if (!(definition instanceof SnakePlayerDefinition)) {
      throw new TypeError("玩家状态必须由有效的玩家定义创建。");
    }
    this.playerId = definition.playerId;
    this.position = definition.initialPosition;
    this.direction = definition.initialDirection;
    this.segments = [definition.initialPosition];
    this.isAlive = true;
    this.health = maximumHealth;
    this.survivalTurns = 0;
    this.beansEaten = 0;
    this.eliminatedPlayers = 0;
    this._recordedLength = 1;
  }

  get length() {
    return this.segments.length === 0 ? this._recordedLength : this.segments.length;
  }

  eliminate() {
    this._recordedLength = this.segments.length;
    this.isAlive = false;
    this.segments = [];
  }

  restore(snapshot) {
    this.playerId = snapshot.playerId;
    this.isAlive = snapshot.isAlive;
    this.position = new GridPosition(snapshot.x, snapshot.y);
    this.direction = snapshot.direction;
    this.health = snapshot.health;
    this._recordedLength = snapshot.length;
    this.segments = snapshot.segments.map((position) => position.toGridPosition());
    this.survivalTurns = snapshot.survivalTurns;
    this.beansEaten = snapshot.beansEaten;
    this.eliminatedPlayers = snapshot.eliminatedPlayers;
  }
}
