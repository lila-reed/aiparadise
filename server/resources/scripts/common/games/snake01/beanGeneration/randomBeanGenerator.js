"use strict";

import { BeanGenerator } from "./beanGenerator.js";
import { SeededRandom } from "./seededRandom.js";

/**
 * 按配置数量随机挑选互不重复的空格生成豆子。
 */
export class RandomBeanGenerator extends BeanGenerator {
  constructor(seed = null) {
    super();
    if (seed !== null && !Number.isSafeInteger(seed)) {
      throw new TypeError("随机种子必须是安全整数或 null。");
    }
    this._seededRandom = seed === null ? null : new SeededRandom(seed);
  }

  generateBeans(context) {
    if (context === null || typeof context !== "object") {
      throw new TypeError("豆子生成上下文不能为空。");
    }

    const requestedCount = this._nextInteger(
      context.minimumCount,
      context.maximumCount + 1
    );
    const availableCells = [...context.emptyCells];
    const generatedBeans = [];
    const count = Math.min(requestedCount, availableCells.length);
    for (let index = 0; index < count; index += 1) {
      const selectedIndex = this._nextInteger(0, availableCells.length);
      generatedBeans.push(availableCells[selectedIndex]);
      availableCells.splice(selectedIndex, 1);
    }

    return generatedBeans;
  }

  _nextInteger(minimum, maximumExclusive) {
    if (this._seededRandom !== null) {
      return this._seededRandom.nextInteger(minimum, maximumExclusive);
    }

    return minimum + Math.floor(Math.random() * (maximumExclusive - minimum));
  }
}
