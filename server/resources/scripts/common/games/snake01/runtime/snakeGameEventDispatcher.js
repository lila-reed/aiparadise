"use strict";

import { GridPosition } from "../dataStructures/gridPosition.js";
import { SnakeEliminationReason } from "../dataStructures/snakeEliminationReason.js";
import { SnakeReplayEventRecord } from "../dataStructures/snakeReplayEventRecord.js";
import { SnakeReplayEventType } from "../dataStructures/snakeReplayEventType.js";
import { SnakeBeanGeneratedEvent } from "../events/snakeBeanGeneratedEvent.js";
import { SnakeGameEndedEvent } from "../events/snakeGameEndedEvent.js";
import { SnakeGameStartedEvent } from "../events/snakeGameStartedEvent.js";
import { SnakePlayerAteBeanEvent } from "../events/snakePlayerAteBeanEvent.js";
import { SnakePlayerEliminatedEvent } from "../events/snakePlayerEliminatedEvent.js";
import { Subscription } from "../../shared/subscription.js";

/**
 * 管理生命周期订阅、事件派发和有序录像事件历史。
 */
export class SnakeGameEventDispatcher {
  constructor() {
    this._listeners = new Map();
    this._eventHistory = [];
    for (const eventType of Object.values(SnakeReplayEventType)) {
      this._listeners.set(eventType, new Set());
    }
  }

  subscribe(eventType, handler) {
    if (!this._listeners.has(eventType) || typeof handler !== "function") {
      throw new TypeError("事件类型或订阅处理函数无效。");
    }

    const handlers = this._listeners.get(eventType);
    handlers.add(handler);
    return new Subscription(() => handlers.delete(handler));
  }

  publishGameStarted(state) {
    const record = new SnakeReplayEventRecord();
    record.type = SnakeReplayEventType.gameStarted;
    record.turnNumber = state.turnCount;
    record.width = state.width;
    record.height = state.height;
    record.relatedPlayerIds = state.players.map((player) => player.playerId);
    this._publish(record);
  }

  publishBeansGenerated(turnNumber, positions) {
    for (const position of positions) {
      const record = new SnakeReplayEventRecord();
      record.type = SnakeReplayEventType.beanGenerated;
      record.turnNumber = turnNumber;
      record.x = position.x;
      record.y = position.y;
      this._publish(record);
    }
  }

  publishPlayerAteBean(gameEvent) {
    const record = new SnakeReplayEventRecord();
    record.type = SnakeReplayEventType.playerAteBean;
    record.turnNumber = gameEvent.turnNumber;
    record.playerId = gameEvent.playerId;
    record.x = gameEvent.position.x;
    record.y = gameEvent.position.y;
    record.healthRestored = gameEvent.healthRestored ?? 0;
    this._publish(record);
  }

  publishPlayerEliminated(gameEvent) {
    const record = new SnakeReplayEventRecord();
    record.type = SnakeReplayEventType.playerEliminated;
    record.turnNumber = gameEvent.turnNumber;
    record.playerId = gameEvent.playerId;
    record.x = gameEvent.position.x;
    record.y = gameEvent.position.y;
    record.eliminationReason =
      gameEvent.eliminationReason ?? SnakeEliminationReason.unknown;
    record.relatedPlayerIds = [...gameEvent.killerPlayerIds];
    this._publish(record);
  }

  publishGameEnded(state) {
    const record = new SnakeReplayEventRecord();
    record.type = SnakeReplayEventType.gameEnded;
    record.turnNumber = state.turnCount;
    record.relatedPlayerIds = state.players
      .filter((player) => player.isAlive)
      .map((player) => player.playerId);
    this._publish(record);
  }

  replay(record) {
    if (!(record instanceof SnakeReplayEventRecord)) {
      throw new TypeError("回放事件必须是有效事件记录。");
    }
    this._eventHistory.push(record.clone());
    this._dispatch(record);
  }

  replayTurn(records, eventIndex, turnNumber) {
    let nextEventIndex = eventIndex;
    while (nextEventIndex < records.length) {
      const record = records[nextEventIndex];
      if (record.turnNumber > turnNumber) {
        return nextEventIndex;
      }
      if (record.turnNumber < turnNumber) {
        throw new Error("回放事件序列落后于当前回合。");
      }
      this.replay(record);
      nextEventIndex += 1;
    }
    return nextEventIndex;
  }

  createHistorySnapshot() {
    return this._eventHistory.map((record) => record.clone());
  }

  _publish(record) {
    this._eventHistory.push(record.clone());
    this._dispatch(record);
  }

  _dispatch(record) {
    let gameEvent;
    switch (record.type) {
      case SnakeReplayEventType.gameStarted:
        gameEvent = new SnakeGameStartedEvent(
          record.width,
          record.height,
          [...record.relatedPlayerIds]
        );
        break;
      case SnakeReplayEventType.beanGenerated:
        gameEvent = new SnakeBeanGeneratedEvent(
          record.turnNumber,
          new GridPosition(record.x, record.y)
        );
        break;
      case SnakeReplayEventType.playerAteBean:
        gameEvent = new SnakePlayerAteBeanEvent(
          record.turnNumber,
          record.playerId,
          new GridPosition(record.x, record.y),
          record.healthRestored
        );
        break;
      case SnakeReplayEventType.playerEliminated:
        gameEvent = new SnakePlayerEliminatedEvent(
          record.turnNumber,
          record.playerId,
          new GridPosition(record.x, record.y),
          [...record.relatedPlayerIds],
          record.eliminationReason
        );
        break;
      case SnakeReplayEventType.gameEnded:
        gameEvent = new SnakeGameEndedEvent(
          record.turnNumber,
          [...record.relatedPlayerIds]
        );
        break;
      default:
        throw new RangeError("不支持的回放事件类型。");
    }

    for (const handler of [...this._listeners.get(record.type)]) {
      handler(gameEvent);
    }
  }
}
