import { Subscription } from "./subscription.js";

/**
 * 绑定一个玩家或旁观者的状态视角。
 * @template State
 */
export class GameInput {
  /** @type {(() => State)|null} 当前视角的数据源。 */
  #readState = null;

  /** @returns {boolean} 是否已绑定游戏。 */
  get isRegistered() {
    return this.#readState !== null;
  }

  /** @returns {State} 当前视角的状态快照。 */
  getState() {
    if (this.#readState === null) {
      throw new Error("状态读取对象尚未注册到游戏。");
    }
    return this.#readState();
  }

  /**
   * 由游戏绑定快照函数。
   * @param {() => State} readState 读取指定视角的函数。
   * @returns {Subscription} 解除绑定的句柄。
   * @internal
   */
  _attach(readState) {
    if (this.isRegistered) {
      throw new Error("状态读取对象已注册到游戏。");
    }
    this.#readState = readState;
    return new Subscription(() => {
      this.#readState = null;
    });
  }
}

/**
 * 将玩法特定的命令绑定到单一座位。
 * @template {Record<string, (...args: any[]) => void>} Sink
 */
export class GameOutput {
  /** @type {Sink|null} 已绑定座位的命令函数。 */
  #sink = null;

  /** @returns {boolean} 是否已绑定游戏。 */
  get isRegistered() {
    return this.#sink !== null;
  }

  /**
   * 由游戏绑定命令函数。
   * @param {Sink} sink 已绑定座位的命令函数。
   * @returns {Subscription} 解除绑定的句柄。
   * @internal
   */
  _attach(sink) {
    if (this.isRegistered) {
      throw new Error("决策提交对象已注册到游戏。");
    }
    this.#sink = sink;
    return new Subscription(() => {
      this.#sink = null;
    });
  }

  /**
   * 将命令提交给当前座位。
   * @template {keyof Sink} Method
   * @param {Method} method 已绑定的命令名。
   * @param {Parameters<Sink[Method]>} args 该命令的参数。
   * @protected
   */
  _submit(method, ...args) {
    if (this.#sink === null) {
      throw new Error("决策提交对象尚未注册到游戏。");
    }
    if (!Object.hasOwn(this.#sink, method)) {
      throw new TypeError("无效的决策命令。");
    }
    this.#sink[method](...args);
  }
}

/**
 * 成对注册机器人的读取和提交接口，失败时撤销已成功的注册。
 * @param {() => Subscription} registerInput 注册读取接口。
 * @param {() => Subscription} registerOutput 注册提交接口。
 * @param {() => void} onCancel 通知容器解除绑定。
 * @returns {Subscription} 解除两项注册的句柄。
 */
export function registerBotPorts(registerInput, registerOutput, onCancel) {
  const input = registerInput();
  try {
    const output = registerOutput();
    return new Subscription(() => {
      onCancel();
      input.cancel();
      output.cancel();
    });
  } catch (error) {
    input.cancel();
    throw error;
  }
}
