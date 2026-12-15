import { GameInput } from "../shared/game_ports.js";
import { Subscription } from "../shared/subscription.js";

const INPUT_NOT_BOUND = "请先注册麻将状态读取接口。";
const INVALID_LISTENER = "麻将状态监听器必须是函数。";
const LISTENER_FAILED = "麻将状态监听器执行失败。";

/** @typedef {import("./mahjong_game.js").MahjongState} MahjongState */

/**
 * 按注册座位读取状态和订阅通知。无座位的旁观者仅能收到桌面公开信息。
 * @extends {GameInput<MahjongState>}
 */
export class MahjongGameInput extends GameInput {
  /** @type {Set<{listener: (state: MahjongState) => void}>} 本次绑定的监听器及各自的取消标识。 */
  #listeners = new Set();
  /** @type {(() => void)|null} 等待发送的通知，解绑时作废。 */
  #scheduled = null;

  /**
   * 订阅后续状态变更，同一同步批次内的操作合并发送该座位的最新状态。
   * @param {(state: MahjongState) => void} listener 接收独立快照的函数。
   * @returns {Subscription} 取消此监听的句柄，游戏解绑时也会自动取消。
   */
  onStateChanged(listener) {
    if (!this.isRegistered) throw new Error(INPUT_NOT_BOUND);
    if (typeof listener !== "function") throw new TypeError(INVALID_LISTENER);
    const entry = { listener };
    this.#listeners.add(entry);
    return new Subscription(() => this.#listeners.delete(entry));
  }

  /** @internal 由游戏绑定视角，解绑时同时清除该场游戏的通知。 */
  _attach(readState) {
    const binding = super._attach(readState);
    return new Subscription(() => {
      this.#listeners.clear();
      this.#scheduled = null;
      binding.cancel();
    });
  }

  /** @internal 由游戏在操作记录写入后通知，回调中的错误不会影响裁判和其他订阅者。 */
  _notifyStateChanged() {
    if (!this.#listeners.size || this.#scheduled) return;
    const notify = () => {
      if (this.#scheduled !== notify) return;
      this.#scheduled = null;
      const state = this.getState();
      for (const entry of [...this.#listeners]) {
        if (!this.#listeners.has(entry)) continue;
        try {
          entry.listener(structuredClone(state));
        } catch (error) {
          console.error(LISTENER_FAILED, error);
        }
      }
    };
    this.#scheduled = notify;
    queueMicrotask(notify);
  }
}
