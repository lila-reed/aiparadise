"use strict";

/**
 * 定义按回合由已注册控制器提供指定玩家移动方向的输入契约。
 */
export class SnakeGameInput {
  /**
   * 获取当前回合的下一步移动方向。
   * @param {string} playerId 分配给该输入对象的玩家标识。
   * @param {number} currentDirection 该玩家当前的移动方向。
   * @returns {number} SnakeDirection 中定义的有效方向值。
   */
  getDirection(playerId, currentDirection) {
    throw new Error("必须由具体输入类实现 getDirection。");
  }
}
