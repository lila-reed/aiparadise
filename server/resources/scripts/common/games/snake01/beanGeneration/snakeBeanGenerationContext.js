"use strict";

/**
 * 提供豆子生成器所需的回合、配置范围和可用位置。
 */
export class SnakeBeanGenerationContext {
  constructor(width, height, turnNumber, minimumCount, maximumCount, emptyCells) {
    this.width = width;
    this.height = height;
    this.turnNumber = turnNumber;
    this.minimumCount = minimumCount;
    this.maximumCount = maximumCount;
    this.emptyCells = emptyCells;
  }
}
