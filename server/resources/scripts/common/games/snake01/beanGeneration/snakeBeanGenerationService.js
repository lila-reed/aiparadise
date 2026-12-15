"use strict";

import { SnakeBeanGenerationContext } from "./snakeBeanGenerationContext.js";

/**
 * 构造豆子生成上下文、校验外部生成结果并更新游戏状态。
 */
export class SnakeBeanGenerationService {
  constructor(generator) {
    if (generator === null || typeof generator?.generateBeans !== "function") {
      throw new TypeError("必须提供有效的豆子生成器。");
    }
    this._generator = generator;
  }

  generateAndApply(state) {
    const remainingBeanCapacity = state.beanGenerationMaxLimit - state.beans.length;
    if (remainingBeanCapacity <= 0) {
      return [];
    }

    const maximumCount = Math.min(
      state.maximumBeansPerGeneration,
      remainingBeanCapacity
    );
    const emptyCells = state.findEmptyCells();
    const context = new SnakeBeanGenerationContext(
      state.width,
      state.height,
      state.turnCount,
      Math.min(state.minimumBeansPerGeneration, maximumCount),
      maximumCount,
      emptyCells
    );
    const generatedBeans = this._generator.generateBeans(context);
    if (!Array.isArray(generatedBeans)) {
      throw new TypeError("豆子生成器必须返回位置数组。");
    }
    if (generatedBeans.length > maximumCount) {
      throw new RangeError("豆子生成器返回数量超过当前可生成上限。");
    }

    const availableCells = new Set(emptyCells.map((position) => position.toKey()));
    const uniqueBeans = new Set();
    for (const position of generatedBeans) {
      if (position === null || typeof position?.toKey !== "function") {
        throw new TypeError("豆子生成器返回了无效位置。");
      }
      const key = position.toKey();
      if (!availableCells.has(key) || uniqueBeans.has(key)) {
        throw new Error("豆子生成器返回了已占用或重复的位置。");
      }
      uniqueBeans.add(key);
    }

    for (const position of generatedBeans) {
      state.beans.push(position);
    }
    state.beansGenerated += generatedBeans.length;
    state.lastBeanGenerationTurn = state.turnCount;
    return [...generatedBeans];
  }
}
