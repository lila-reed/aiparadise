"use strict";

/**
 * 表示可取消的事件订阅。
 */
export class Subscription {
  /** @param {() => void} cancelAction 首次取消时执行的清理操作。 */
  constructor(cancelAction) {
    this._cancelAction = cancelAction;
    this._isCancelled = false;
  }

  /** 首次调用时解绑，后续调用保持幂等。 */
  cancel() {
    if (this._isCancelled) {
      return;
    }
    this._isCancelled = true;
    this._cancelAction();
  }
}
