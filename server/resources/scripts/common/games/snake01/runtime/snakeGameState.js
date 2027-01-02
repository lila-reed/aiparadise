"use strict";

import { GridPosition } from "../dataStructures/gridPosition.js";
import { SnakePlayerDefinition } from "../dataStructures/snakePlayerDefinition.js";
import { SnakePlayerSnapshot } from "../dataStructures/snakePlayerSnapshot.js";
import { SnakePlayerState } from "./snakePlayerState.js";
import { SnakeTurnHistory } from "./snakeTurnHistory.js";

const wallThickness = 1;

/**
 * 保存单局游戏运行时状态，并提供只读快照和空格查询。
 */
export class SnakeGameState {
  constructor(configuration) {
    this.width = configuration.width;
    this.height = configuration.height;
    this.minimumBeansPerGeneration = configuration.minimumBeansPerGeneration;
    this.maximumBeansPerGeneration = configuration.maximumBeansPerGeneration;
    this.beanGenerationIntervalTurns = configuration.beanGenerationIntervalTurns;
    this.beanGenerationMaxLimit = configuration.beanGenerationMaxLimit;
    this.maximumHealth = configuration.maximumHealth;
    this.beanHealthRestore = configuration.beanHealthRestore;
    this.healthCostPerTurn = configuration.healthCostPerTurn;
    this.maxTurns = configuration.maxTurns;
    this.teamIds = configuration.teamIds === null ? null : [...configuration.teamIds];
    this.players = [];
    this.initialPlayers = [];
    this.beans = [];
    this.initialBeans = [];
    this.previousTurnBodyPositionKeys = new Set();
    this.turnHistory = new SnakeTurnHistory();
    this.isGameStarted = false;
    this.isGameOver = false;
    this.turnCount = 0;
    this.beansGenerated = 0;
    this.beansEaten = 0;
    this.lastBeanGenerationTurn = 0;

    for (const definition of configuration.players) {
      const playerCopy = new SnakePlayerDefinition(
        definition.playerId,
        new GridPosition(definition.initialPosition.x, definition.initialPosition.y),
        definition.initialDirection,
        definition.username,
        definition.nickname
      );
      this.initialPlayers.push(playerCopy);
      this.players.push(new SnakePlayerState(playerCopy, this.maximumHealth));
    }
  }

  setInitialBeans(positions) {
    this.initialBeans = [...positions];
    this.beans = [...positions];
  }

  restoreReplayStart(dataset) {
    this.setInitialBeans(dataset.initialBeans.map((position) => position.toGridPosition()));
    this.beansGenerated = dataset.initialBeansGenerated;
    this.beansEaten = dataset.initialBeansEaten;
    this.lastBeanGenerationTurn = 0;
    this.isGameStarted = true;
  }

  restoreReplayTurn(turn) {
    if (!Array.isArray(turn.players) || !Array.isArray(turn.beans)) {
      throw new TypeError("回放回合缺少玩家或豆子状态。");
    }
    if (turn.players.length !== this.players.length) {
      throw new RangeError("回放回合玩家数量与游戏配置不一致。");
    }

    for (const playerSnapshot of turn.players) {
      if (playerSnapshot === null || !Array.isArray(playerSnapshot.segments)) {
        throw new TypeError("回放回合包含无效玩家快照。");
      }
      const player = this.findPlayer(playerSnapshot.playerId);
      if (player === null) {
        throw new TypeError("回放回合包含未知玩家。");
      }
      player.restore(playerSnapshot);
    }

    this.beans = turn.beans.map((position) => position.toGridPosition());
    this.turnCount = turn.turnNumber;
    this.beansGenerated = turn.beansGenerated;
    this.beansEaten = turn.beansEaten;
    this.isGameOver = turn.isGameOver;
  }

  findPlayer(playerId) {
    return this.players.find((player) => player.playerId === playerId) ?? null;
  }

  countLivingPlayers() {
    return this.players.reduce((count, player) => count + Number(player.isAlive), 0);
  }

  /** 获取仍有成员存活的竞技队伍。普通游戏返回空集合。 */
  livingTeams() {
    return new Set(this.teamIds === null ? [] : this.players.flatMap((player, index) =>
      player.isAlive ? [this.teamIds[index]] : []));
  }

  createPlayerSnapshots() {
    return this.players.map((player, index) => {
      const snapshot = new SnakePlayerSnapshot();
      snapshot.playerId = player.playerId;
      snapshot.isAlive = player.isAlive;
      snapshot.isWinner = this.isGameOver && player.isAlive;
      snapshot.position = player.position;
      snapshot.direction = player.direction;
      snapshot.length = player.length;
      snapshot.segments = [...player.segments];
      snapshot.health = player.health;
      snapshot.survivalTurns = player.survivalTurns;
      snapshot.beansEaten = player.beansEaten;
      snapshot.eliminatedPlayers = player.eliminatedPlayers;
      if (this.teamIds !== null) snapshot.teamId = this.teamIds[index];
      return snapshot;
    });
  }

  createBeanSnapshot() {
    return [...this.beans];
  }

  findEmptyCells() {
    const occupied = new Set(this.beans.map((position) => position.toKey()));
    for (const player of this.players) {
      if (!player.isAlive) {
        continue;
      }
      for (const segment of player.segments) {
        occupied.add(segment.toKey());
      }
      const head = player.position;
      occupied.add(new GridPosition(head.x - 1, head.y).toKey());
      occupied.add(new GridPosition(head.x + 1, head.y).toKey());
      occupied.add(new GridPosition(head.x, head.y - 1).toKey());
      occupied.add(new GridPosition(head.x, head.y + 1).toKey());
    }
    for (const key of this.previousTurnBodyPositionKeys) {
      occupied.add(key);
    }

    const emptyCells = [];
    for (let y = wallThickness; y < this.height - wallThickness; y += 1) {
      for (let x = wallThickness; x < this.width - wallThickness; x += 1) {
        const position = new GridPosition(x, y);
        if (!occupied.has(position.toKey())) {
          emptyCells.push(position);
        }
      }
    }
    return emptyCells;
  }
}
