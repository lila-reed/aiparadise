"use strict";

import { SnakeEliminationReason } from "./snakeEliminationReason.js";
import { SnakeReplayEventType } from "./snakeReplayEventType.js";

/**
 * 保存供用户阅读的重要游戏事件，不参与录像回放校验。
 */
export class SnakeImportantEventRecord {
  constructor() {
    this.type = "";
    this.turnNumber = 0;
    this.playerId = "";
    this.x = 0;
    this.y = 0;
    this.healthRestored = 0;
    this.eliminationReason = SnakeEliminationReason.unknown;
    this.winnerPlayerIds = [];
  }

  static fromObject(value) {
    const record = new SnakeImportantEventRecord();
    record.type = value.type;
    record.turnNumber = value.turnNumber;
    record.playerId = value.playerId;
    record.x = value.x;
    record.y = value.y;
    record.healthRestored = value.healthRestored ?? record.healthRestored;
    record.eliminationReason = value.eliminationReason ?? record.eliminationReason;
    record.winnerPlayerIds = Array.isArray(value.winnerPlayerIds)
      ? [...value.winnerPlayerIds]
      : value.winnerPlayerIds;
    return record;
  }

  static fromReplayEvent(event) {
    const record = new SnakeImportantEventRecord();
    record.type = event.type;
    record.turnNumber = event.turnNumber;
    record.playerId = event.playerId;
    record.x = event.x;
    record.y = event.y;
    record.healthRestored = event.healthRestored;
    record.eliminationReason = event.eliminationReason;
    record.winnerPlayerIds = event.type === SnakeReplayEventType.gameEnded
      ? [...event.relatedPlayerIds]
      : [];
    return record;
  }
}
