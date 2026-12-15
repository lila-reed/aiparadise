"use strict";

import { SnakeGameOutput } from "./snakeGameOutput.js";

const firstPlayerNumber = 1;

/**
 * 定义由容器注册玩家编号和输出对象、并提供方向决策的 Bot 契约。
 */
export class ISnakeGameBot {
  constructor() {
    this._playerNumber = null;
    this._output = null;
  }

  /**
   * 获取当前 Bot 是否已由容器注册。
   * @returns {boolean} 是否已注册。
   */
  get isRegistered() {
    return this._output !== null;
  }

  /**
   * 获取容器分配的 1 起始玩家编号。
   * @returns {number} 玩家编号。
   */
  get playerNumber() {
    this._ensureRegistered();
    return this._playerNumber;
  }

  /**
   * 获取容器注册的只读游戏输出对象。
   * @returns {SnakeGameOutput} 只读游戏输出对象。
   */
  get output() {
    this._ensureRegistered();
    return this._output;
  }

  /**
   * 将玩家编号和只读输出对象注册到 Bot。
   * @param {number} playerNumber 1 起始玩家编号。
   * @param {SnakeGameOutput} output 只读游戏输出对象。
   * @returns {void}
   */
  register(playerNumber, output) {
    if (this.isRegistered) {
      throw new Error("Bot 已经注册到容器。");
    }
    if (!Number.isSafeInteger(playerNumber) || playerNumber < firstPlayerNumber) {
      throw new RangeError("Bot 玩家编号必须是正安全整数。");
    }
    if (!(output instanceof SnakeGameOutput) || !output.isRegistered) {
      throw new TypeError("Bot 必须通过容器接收已注册的 SnakeGameOutput 实例。");
    }

    this._playerNumber = playerNumber;
    this._output = output;
  }

  /**
   * 清除容器注册的玩家编号和输出对象。
   * @returns {void}
   */
  unregister() {
    this._playerNumber = null;
    this._output = null;
  }

  /**
   * 根据注册的玩家编号和输出对象返回下一步方向。
   * @returns {number} SnakeDirection 中定义的有效方向值。
   */
  getDirection() {
    throw new Error("必须由具体 Bot 类实现 getDirection。");
  }

  /**
   * 确认当前 Bot 已完成容器注册。
   * @returns {void}
   */
  _ensureRegistered() {
    if (!this.isRegistered) {
      throw new Error("Bot 尚未由容器注册。");
    }
  }
}
