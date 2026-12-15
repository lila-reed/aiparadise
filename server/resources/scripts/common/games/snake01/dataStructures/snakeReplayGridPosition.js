"use strict";

import { GridPosition } from "./gridPosition.js";

/**
 * 保存录像 JSON 中使用的格子坐标。
 */
export class SnakeReplayGridPosition {
  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
  }

  toGridPosition() {
    return new GridPosition(this.x, this.y);
  }

  static fromObject(value) {
    return new SnakeReplayGridPosition(value.x, value.y);
  }
}
