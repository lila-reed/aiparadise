"use strict";

import { Subscription } from "../shared/subscription.js";
import { ISnakeGameBot } from "./iSnakeGameBot.js";
import { SnakeGameInput } from "./snakeGameInput.js";
import { SnakeGameOutput } from "./snakeGameOutput.js";

const firstPlayerNumber = 1;

/**
 * 将一个 ISnakeGameBot 封装为可注册到 SnakeGame 的输入和输出容器。
 */
export class SnakeGameBotContainer extends SnakeGameInput {
  /**
   * 创建必须绑定一个 Bot 的容器。
   * @param {ISnakeGameBot} bot 负责方向决策的 Bot 实例。
   * @param {SnakeGameOutput} [output] 供 Bot 读取游戏状态的输出实例。
   */
  constructor(bot, output = new SnakeGameOutput()) {
    super();
    if (!(bot instanceof ISnakeGameBot)) {
      throw new TypeError("容器必须提供 ISnakeGameBot 实例。");
    }
    if (!(output instanceof SnakeGameOutput)) {
      throw new TypeError("Bot 的输出成员必须是 SnakeGameOutput 实例。");
    }

    this._bot = bot;
    this._output = output;
    this._registration = null;
    this._playerNumber = null;
  }

  /**
   * 获取 Bot 使用的只读游戏输出对象。
   * @returns {SnakeGameOutput} 输出对象实例。
   */
  get output() {
    return this._output;
  }

  /**
   * 获取当前容器是否已注册到游戏。
   * @returns {boolean} 是否已注册。
   */
  get isRegistered() {
    return this._registration !== null;
  }

  /**
   * 同时注册 Bot、输入容器和输出对象。
   * @param {import("./snakeGame.js").SnakeGame} game 目标游戏实例。
   * @param {string|number} targetPlayer 玩家标识或从 0 开始的玩家索引。
   * @returns {Subscription} 可同时取消 Bot、Input 与 Output 注册的句柄。
   */
  registerToGame(game, targetPlayer) {
    if (game === null
      || typeof game?.registerInput !== "function"
      || typeof game?.registerOutput !== "function"
      || !Array.isArray(game.players)) {
      throw new TypeError("必须提供有效的 SnakeGame 实例。");
    }
    if (this._registration !== null) {
      throw new Error("Bot 容器已经注册到游戏。");
    }
    if (this._bot.isRegistered) {
      throw new Error("Bot 已经注册到其他容器。");
    }

    const playerIndex = typeof targetPlayer === "number"
      ? targetPlayer
      : game.players.findIndex((player) => player.playerId === targetPlayer);
    const inputSubscription = game.registerInput(targetPlayer, this);
    let outputSubscription;
    try {
      outputSubscription = game.registerOutput(this._output);
      this._bot.register(playerIndex + firstPlayerNumber, this._output);
    } catch (error) {
      if (this._bot.isRegistered) {
        this._bot.unregister();
      }
      if (outputSubscription !== undefined) {
        outputSubscription.cancel();
      }
      inputSubscription.cancel();
      throw error;
    }

    this._playerNumber = playerIndex + firstPlayerNumber;
    const registration = new Subscription(() => {
      if (this._registration === registration) {
        this._registration = null;
        this._playerNumber = null;
      }
      try {
        this._bot.unregister();
      } finally {
        inputSubscription.cancel();
        outputSubscription.cancel();
      }
    });
    this._registration = registration;
    return registration;
  }

  /**
   * 取消当前容器在游戏中的 Bot、Input 与 Output 注册。
   * @returns {void}
   */
  unregister() {
    if (this._registration !== null) {
      this._registration.cancel();
    }
  }

  /**
   * 将当前方向请求委托给已注册的 Bot。
   * @param {string} playerId 分配给该容器的玩家标识。
   * @param {number} currentDirection 当前移动方向。
   * @returns {number} Bot 决策出的移动方向。
   */
  getDirection(playerId, currentDirection) {
    if (!this.isRegistered || this._playerNumber === null) {
      throw new Error("Bot 容器尚未为该玩家注册。");
    }
    const player = this._output.players[this._playerNumber - firstPlayerNumber];
    if (player?.playerId !== playerId) {
      throw new Error("Bot 容器尚未为该玩家注册。");
    }
    if (typeof currentDirection !== "number") {
      throw new TypeError("当前移动方向无效。");
    }
    return this._bot.getDirection();
  }
}
