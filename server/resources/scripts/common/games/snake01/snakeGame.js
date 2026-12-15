"use strict";

import { RandomBeanGenerator } from "./beanGeneration/randomBeanGenerator.js";
import { SnakeBeanGenerationService } from "./beanGeneration/snakeBeanGenerationService.js";
import { SnakeGameConfiguration } from "./dataStructures/snakeGameConfiguration.js";
import { SnakeReplayDataset } from "./dataStructures/snakeReplayDataset.js";
import { SnakeReplayTurn } from "./dataStructures/snakeReplayTurn.js";
import { Snake01RuleSet } from "./rules/snake01RuleSet.js";
import { SnakeGameConfigurationValidator } from "./runtime/snakeGameConfigurationValidator.js";
import { SnakeGameEventDispatcher } from "./runtime/snakeGameEventDispatcher.js";
import { SnakeGameState } from "./runtime/snakeGameState.js";
import { SnakeReplayDatasetFactory } from "./runtime/snakeReplayDatasetFactory.js";
import { SnakeTurnProcessor } from "./runtime/snakeTurnProcessor.js";
import { Subscription } from "../shared/subscription.js";
import { SnakeGameOutput } from "./snakeGameOutput.js";

/**
 * 提供 Snake01 的公开游戏入口，并将具体逻辑委托给专用组件。
 */
export class SnakeGame {
  constructor(configuration, ruleSet = null, beanGenerator = null, replayDataset = null) {
    SnakeGameConfigurationValidator.validate(configuration);
    if (typeof ruleSet === "number" && beanGenerator === null) {
      beanGenerator = new RandomBeanGenerator(ruleSet);
      ruleSet = null;
    }
    if (ruleSet === null) {
      ruleSet = new Snake01RuleSet();
    }
    if (beanGenerator === null) {
      beanGenerator = new RandomBeanGenerator();
    }

    this._state = new SnakeGameState(configuration);
    this._eventDispatcher = new SnakeGameEventDispatcher();
    this._beanGeneration = new SnakeBeanGenerationService(beanGenerator);
    this._replayDataset = replayDataset;
    this._replayEventIndex = 0;
    this._isStarting = false;
    this._isProcessingTurn = false;
    this._inputs = new Map();
    this._outputs = new Set();
    this._outputSource = this._createOutputSource();
    this._turnProcessor = new SnakeTurnProcessor(
      ruleSet,
      this._beanGeneration,
      this._eventDispatcher
    );
  }

  get isReplay() {
    return this._replayDataset !== null;
  }

  /** @returns {boolean} 回放是否已播完所有录制回合。 */
  get isReplayFinished() {
    return this.isReplay && this.isGameStarted && this.turnCount === this._replayDataset.turnCount;
  }

  get isGameStarted() {
    return this._state.isGameStarted;
  }

  get width() {
    return this._state.width;
  }

  get height() {
    return this._state.height;
  }

  get isGameOver() {
    return this._state.isGameOver;
  }

  get turnCount() {
    return this._state.turnCount;
  }

  get beansGenerated() {
    return this._state.beansGenerated;
  }

  get beansEaten() {
    return this._state.beansEaten;
  }

  get players() {
    return this._state.createPlayerSnapshots();
  }

  get beans() {
    return this._state.createBeanSnapshot();
  }

  get turnHistory() {
    return this._state.turnHistory.createSnapshot();
  }

  get lastTurn() {
    return this._state.turnHistory.getLastSnapshot();
  }

  /**
   * 订阅指定生命周期事件。
   * @param {string} eventType SnakeReplayEventType 中定义的事件类型。
   * @param {Function} handler 接收对应事件数据的处理函数。
   * @returns {Subscription} 可用于取消订阅的句柄。
   */
  subscribe(eventType, handler) {
    return this._eventDispatcher.subscribe(eventType, handler);
  }

  /**
   * 为指定玩家位置注册输入控制器。
   * @param {string|number} targetPlayer 玩家标识或玩家位置索引。
   * @param {import("./snakeGameInput.js").SnakeGameInput} input 提供玩家移动方向的输入对象。
   * @returns {Subscription} 可用于取消注册的句柄。
   */
  registerInput(targetPlayer, input) {
    if (input === null || typeof input?.getDirection !== "function") {
      throw new TypeError("必须提供有效的游戏输入对象。");
    }
    const player = this._resolveTargetPlayer(targetPlayer);
    if (player === null) {
      throw new RangeError("目标玩家位置不存在。");
    }
    this._inputs.set(player.playerId, input);
    return new Subscription(() => {
      if (this._inputs.get(player.playerId) === input) {
        this._inputs.delete(player.playerId);
      }
    });
  }

  /**
   * 取消指定玩家位置的输入控制器注册。
   * @param {string|number} targetPlayer 玩家标识或玩家位置索引。
   * @returns {boolean} 是否移除了已注册的输入控制器。
   */
  unregisterInput(targetPlayer) {
    const player = this._resolveTargetPlayer(targetPlayer);
    if (player === null) {
      throw new RangeError("目标玩家位置不存在。");
    }
    return this._inputs.delete(player.playerId);
  }

  /**
   * 判断指定玩家位置是否已注册输入控制器。
   * @param {string|number} targetPlayer 玩家标识或玩家位置索引。
   * @returns {boolean} 是否已注册输入控制器。
   */
  hasRegisteredInput(targetPlayer) {
    const player = this._resolveTargetPlayer(targetPlayer);
    if (player === null) {
      throw new RangeError("目标玩家位置不存在。");
    }
    return this._inputs.has(player.playerId);
  }

  /**
   * 注册一个输出对象以获取只读游戏状态和事件订阅；输出注册不限制数量或时机。
   * @param {SnakeGameOutput} output 输出对象实例。
   * @returns {Subscription} 可用于取消注册的句柄。
   */
  registerOutput(output) {
    if (!(output instanceof SnakeGameOutput)) {
      throw new TypeError("必须提供有效的 SnakeGameOutput 实例。");
    }
    if (!this._outputs.has(output)) {
      output._attach(this._outputSource);
      this._outputs.add(output);
    }
    return new Subscription(() => {
      this.unregisterOutput(output);
    });
  }

  /**
   * 取消指定输出对象的注册。
   * @param {SnakeGameOutput} output 已注册的输出对象实例。
   * @returns {boolean} 是否成功取消注册。
   */
  unregisterOutput(output) {
    if (!this._outputs.delete(output)) {
      return false;
    }
    output._detach();
    return true;
  }

  /**
   * 根据已导出的录像数据集创建回放游戏。
   * @param {SnakeReplayDataset} dataset 包含初始化信息和逐回合状态的数据集。
   * @returns {SnakeGame} 回放模式游戏实例。
   */
  static createReplay(dataset) {
    SnakeReplayDatasetFactory.validateDataset(dataset);
    const replayCopy = SnakeReplayDatasetFactory.cloneDataset(dataset);
    const configuration = SnakeReplayDatasetFactory.createConfiguration(replayCopy);
    return new SnakeGame(
      configuration,
      new Snake01RuleSet(),
      new RandomBeanGenerator(0),
      replayCopy
    );
  }

  /**
   * 导出当前已记录的对局历史；数据集可通过 JSON 序列化器转换为文本。
   * @returns {SnakeReplayDataset} 与当前游戏状态隔离的数据集副本。
   */
  exportReplayDataset() {
    return SnakeReplayDatasetFactory.createDataset(
      this._state,
      this._eventDispatcher.createHistorySnapshot()
    );
  }

  /**
   * 启动游戏，通知订阅者并生成初始豆子。
   * @returns {void}
   */
  start() {
    if (this._state.isGameStarted) {
      throw new Error("游戏已经启动。");
    }

    this._state.isGameStarted = true;
    this._isStarting = true;
    try {
      if (this.isReplay) {
        this._state.restoreReplayStart(this._replayDataset);
        this._replayEventIndex = this._eventDispatcher.replayTurn(
          this._replayDataset.events,
          this._replayEventIndex,
          0
        );
      } else {
        const generatedBeans = this._beanGeneration.generateAndApply(this._state);
        this._state.setInitialBeans(generatedBeans);
        this._eventDispatcher.publishGameStarted(this._state);
        this._eventDispatcher.publishBeansGenerated(this._state.turnCount, generatedBeans);
      }
    } finally {
      this._isStarting = false;
    }
  }

  /**
   * 为所有存活玩家同步处理一个移动回合。
   * @returns {void}
   */
  advanceTurn() {
    if (!this._state.isGameStarted) {
      throw new Error("游戏尚未启动。");
    }
    if (this._state.isGameOver) {
      throw new Error("游戏已经结束。");
    }
    if (this._isStarting || this._isProcessingTurn) {
      throw new Error("游戏操作正在进行中。");
    }

    this._isProcessingTurn = true;
    try {
      if (this.isReplay) {
        this._advanceReplayTurn();
      } else {
        this._turnProcessor.processTurn(this._state, this._inputs);
      }
    } finally {
      this._isProcessingTurn = false;
    }
  }

  _resolveTargetPlayer(targetPlayer) {
    if (typeof targetPlayer === "string") {
      return this._state.findPlayer(targetPlayer);
    }
    if (Number.isInteger(targetPlayer)) {
      if (targetPlayer < 0 || targetPlayer >= this._state.players.length) {
        return null;
      }
      return this._state.players[targetPlayer];
    }
    throw new TypeError("目标玩家位置必须是玩家标识或玩家索引。");
  }

  _createOutputSource() {
    const game = this;
    return Object.freeze({
      get isReplay() {
        return game.isReplay;
      },
      get isGameStarted() {
        return game.isGameStarted;
      },
      get width() {
        return game.width;
      },
      get height() {
        return game.height;
      },
      get isGameOver() {
        return game.isGameOver;
      },
      get turnCount() {
        return game.turnCount;
      },
      get beansGenerated() {
        return game.beansGenerated;
      },
      get beansEaten() {
        return game.beansEaten;
      },
      get players() {
        return game.players;
      },
      get beans() {
        return game.beans;
      },
      get turnHistory() {
        return game.turnHistory;
      },
      get lastTurn() {
        return game.lastTurn;
      },
      subscribe(eventType, handler) {
        return game.subscribe(eventType, handler);
      },
    });
  }

  _advanceReplayTurn() {
    if (this._state.turnCount >= this._replayDataset.turns.length) {
      throw new Error("录像数据集没有更多回合。");
    }

    const replayTurn = this._replayDataset.turns[this._state.turnCount];
    if (!(replayTurn instanceof SnakeReplayTurn)
      || replayTurn.turnNumber !== this._state.turnCount + 1) {
      throw new Error("录像回合序列无效。");
    }
    this._state.restoreReplayTurn(replayTurn);
    const turnRecord = SnakeReplayDatasetFactory.createTurnRecord(replayTurn);
    this._state.turnHistory.add(turnRecord);
    this._state.turnHistory.addReplayTurn(replayTurn);
    this._replayEventIndex = this._eventDispatcher.replayTurn(
      this._replayDataset.events,
      this._replayEventIndex,
      replayTurn.turnNumber
    );
  }
}
