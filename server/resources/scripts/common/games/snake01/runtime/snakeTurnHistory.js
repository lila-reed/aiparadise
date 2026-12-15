"use strict";

import { SnakePlayerTurnRecord } from "../dataStructures/snakePlayerTurnRecord.js";
import { SnakeReplayTurn } from "../dataStructures/snakeReplayTurn.js";
import { SnakeTurnRecord } from "../dataStructures/snakeTurnRecord.js";

/**
 * 保存并隔离完整回合记录和可重建的录像快照。
 */
export class SnakeTurnHistory {
  constructor() {
    this._records = [];
    this._replayTurns = [];
  }

  add(record) {
    this._records.push(this._cloneRecord(record));
  }

  addReplayTurn(turn) {
    this._replayTurns.push(turn.clone());
  }

  createSnapshot() {
    return this._records.map((record) => this._cloneRecord(record));
  }

  getLastSnapshot() {
    if (this._records.length === 0) {
      return null;
    }
    return this._cloneRecord(this._records[this._records.length - 1]);
  }

  createReplaySnapshot() {
    return this._replayTurns.map((turn) => turn.clone());
  }

  _cloneRecord(record) {
    const clone = new SnakeTurnRecord();
    clone.turnNumber = record.turnNumber;
    clone.players = record.players.map((playerRecord) => {
      const playerClone = new SnakePlayerTurnRecord();
      playerClone.playerId = playerRecord.playerId;
      playerClone.fromPosition = playerRecord.fromPosition;
      playerClone.toPosition = playerRecord.toPosition;
      playerClone.direction = playerRecord.direction;
      playerClone.ateBean = playerRecord.ateBean;
      playerClone.wasEliminated = playerRecord.wasEliminated;
      playerClone.eliminatedPlayerIds = [...playerRecord.eliminatedPlayerIds];
      return playerClone;
    });
    return clone;
  }
}
