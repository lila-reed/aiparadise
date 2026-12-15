"use strict";

import { GridPosition } from "./gridPosition.js";
import { SnakeDirection } from "./snakeDirection.js";

/**
 * 定义一个玩家的局内标识、初始状态和可选的登录身份。
 */
export class SnakePlayerDefinition {
  /** 用户名为空的玩家是系统 Bot。未记录用户名的玩家保留匿名身份。 */
  constructor(playerId = "", initialPosition = new GridPosition(), initialDirection = SnakeDirection.up, username, nickname) {
    this.playerId = playerId;
    this.initialPosition = initialPosition;
    this.initialDirection = initialDirection;
    this.username = username;
    this.nickname = nickname;
  }

  static fromObject(value) {
    return new SnakePlayerDefinition(
      value.playerId,
      GridPosition.fromObject(value.initialPosition),
      value.initialDirection,
      value.username,
      value.nickname
    );
  }
}
