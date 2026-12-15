"use strict";

/**
 * 定义根据当前棋盘状态提供豆子位置的生成器契约。
 */
export class BeanGenerator {
  generateBeans() {
    throw new Error("必须由具体豆子生成器实现 generateBeans。");
  }
}
