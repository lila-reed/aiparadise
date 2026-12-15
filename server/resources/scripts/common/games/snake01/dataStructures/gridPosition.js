"use strict";

/**
 * 表示棋盘上的整数格子坐标。
 */
export class GridPosition {
  constructor(x = 0, y = 0) {
    this.x = x;
    this.y = y;
    Object.freeze(this);
  }

  /**
   * 判断坐标是否与另一坐标相同。
   * @param {GridPosition} other 要比较的坐标。
   * @returns {boolean} 坐标相同时返回 true。
   */
  equals(other) {
    return other instanceof GridPosition
      && this.x === other.x
      && this.y === other.y;
  }

  /**
   * 生成用于集合索引的稳定坐标键。
   * @returns {string} 坐标键。
   */
  toKey() {
    return `${this.x},${this.y}`;
  }

  static fromObject(value) {
    return new GridPosition(value.x, value.y);
  }
}
