"use strict";

import { Subscription } from "../shared/subscription.js";

const UNREGISTERED_ERROR_MESSAGE = "输出对象尚未注册到游戏。";

/**
 * 定义游戏状态读取和生命周期事件订阅的输出接口；注册到 SnakeGame 后可获取只读状态。
 */
export class SnakeGameOutput {
  #source = null;
  #subscriptions = new Set();

  /**
   * 获取当前输出对象是否已注册到游戏。
   * @returns {boolean} 是否已注册。
   */
  get isRegistered() {
    return this.#source !== null;
  }

  /**
   * 绑定游戏只读数据源（由 SnakeGame 在注册时调用）。
   * @param {object} source 仅暴露只读状态和订阅接口的对象。
   * @returns {void}
   */
  _attach(source) {
    if (this.#source !== null) {
      throw new Error("输出对象已经注册到游戏。");
    }
    this.#source = source;
  }

  /**
   * 解除游戏绑定并取消通过本输出对象创建的事件订阅（由 SnakeGame 在取消注册时调用）。
   * @returns {void}
   */
  _detach() {
    for (const subscription of [...this.#subscriptions]) {
      subscription.cancel();
    }
    this.#subscriptions.clear();
    this.#source = null;
  }

  /**
   * 订阅指定生命周期事件。
   * @param {string} eventType SnakeReplayEventType 中定义的事件类型。
   * @param {Function} handler 接收对应事件数据的处理函数。
   * @returns {Subscription} 可用于取消订阅的句柄。
   */
  subscribe(eventType, handler) {
    const source = this._requireSource();
    const innerSubscription = source.subscribe(eventType, handler);
    const trackedSubscription = new Subscription(() => {
      this.#subscriptions.delete(trackedSubscription);
      innerSubscription.cancel();
    });
    this.#subscriptions.add(trackedSubscription);
    return trackedSubscription;
  }

  /** @returns {boolean} 是否为回放模式。 */
  get isReplay() {
    return this._requireSource().isReplay;
  }

  /** @returns {boolean} 游戏是否已启动。 */
  get isGameStarted() {
    return this._requireSource().isGameStarted;
  }

  /** @returns {number} 棋盘宽度。 */
  get width() {
    return this._requireSource().width;
  }

  /** @returns {number} 棋盘高度。 */
  get height() {
    return this._requireSource().height;
  }

  /** @returns {boolean} 游戏是否已结束。 */
  get isGameOver() {
    return this._requireSource().isGameOver;
  }

  /** @returns {number} 当前已进行的回合数。 */
  get turnCount() {
    return this._requireSource().turnCount;
  }

  /** @returns {number} 累计生成的豆子总数。 */
  get beansGenerated() {
    return this._requireSource().beansGenerated;
  }

  /** @returns {number} 累计被吃掉的豆子总数。 */
  get beansEaten() {
    return this._requireSource().beansEaten;
  }

  /** @returns {Array<import("./dataStructures/snakePlayerSnapshot.js").SnakePlayerSnapshot>} 玩家状态快照列表。 */
  get players() {
    return this._requireSource().players;
  }

  /** @returns {Array<import("./dataStructures/gridPosition.js").GridPosition>} 当前场上豆子位置列表。 */
  get beans() {
    return this._requireSource().beans;
  }

  /** @returns {Array<import("./dataStructures/snakeTurnRecord.js").SnakeTurnRecord>} 回合历史快照。 */
  get turnHistory() {
    return this._requireSource().turnHistory;
  }

  /** @returns {import("./dataStructures/snakeTurnRecord.js").SnakeTurnRecord | null} 最近一回合记录快照。 */
  get lastTurn() {
    return this._requireSource().lastTurn;
  }

  _requireSource() {
    if (this.#source === null) {
      throw new Error(UNREGISTERED_ERROR_MESSAGE);
    }
    return this.#source;
  }
}
