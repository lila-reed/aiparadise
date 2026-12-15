"use strict";

/**
 * 定义按回合判定玩家移动结果的规则契约。
 */
export class SnakeRuleSet {
  resolveTurn() {
    throw new Error("必须由具体规则集实现 resolveTurn。");
  }
}
