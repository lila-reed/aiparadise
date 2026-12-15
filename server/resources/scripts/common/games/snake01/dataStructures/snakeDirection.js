"use strict";

/**
 * 提供蛇在棋盘上移动的四个方向及方向校验。
 */
export class SnakeDirection {
  static up = 0;
  static right = 1;
  static down = 2;
  static left = 3;

  static isValid(direction) {
    return Number.isInteger(direction)
      && direction >= SnakeDirection.up
      && direction <= SnakeDirection.left;
  }
}

Object.freeze(SnakeDirection);
