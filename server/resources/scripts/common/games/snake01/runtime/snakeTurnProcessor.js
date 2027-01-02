"use strict";

import { GridPosition } from "../dataStructures/gridPosition.js";
import { SnakeDirection } from "../dataStructures/snakeDirection.js";
import { SnakePlayerTurnRecord } from "../dataStructures/snakePlayerTurnRecord.js";
import { SnakeReplayDatasetFactory } from "./snakeReplayDatasetFactory.js";
import { SnakeTurnRecord } from "../dataStructures/snakeTurnRecord.js";
import { SnakeMoveCandidate } from "../rules/snakeMoveCandidate.js";
import { SnakeMoveResolution } from "../rules/snakeMoveResolution.js";
import { SnakeTurnRuleContext } from "../rules/snakeTurnRuleContext.js";
import { SnakeTurnRuleResolution } from "../rules/snakeTurnRuleResolution.js";
import { SnakePlayerSnapshot } from "../dataStructures/snakePlayerSnapshot.js";
import { SnakePlayerAteBeanEvent } from "../events/snakePlayerAteBeanEvent.js";
import { SnakePlayerEliminatedEvent } from "../events/snakePlayerEliminatedEvent.js";
import { SnakeEliminationReason } from "../dataStructures/snakeEliminationReason.js";

/**
 * 收集方向输入、调用规则组件并提交一个完整回合。
 */
export class SnakeTurnProcessor {
  constructor(ruleSet, beanGeneration, eventDispatcher) {
    if (ruleSet === null || typeof ruleSet?.resolveTurn !== "function") {
      throw new TypeError("必须提供有效的规则集。");
    }
    if (beanGeneration === null || typeof beanGeneration?.generateAndApply !== "function") {
      throw new TypeError("必须提供有效的豆子生成服务。");
    }
    if (eventDispatcher === null || typeof eventDispatcher?.publishGameEnded !== "function") {
      throw new TypeError("必须提供有效的事件分发器。");
    }
    this._ruleSet = ruleSet;
    this._beanGeneration = beanGeneration;
    this._eventDispatcher = eventDispatcher;
  }

  processTurn(state, inputs) {
    if (!(inputs instanceof Map)) {
      throw new TypeError("必须提供有效的玩家输入映射。");
    }
    const candidates = this._createMoveCandidates(state, inputs);
    state.previousTurnBodyPositionKeys = new Set(
      state.players
        .filter((player) => player.isAlive)
        .flatMap((player) => player.segments.slice(0, -1))
        .map((position) => position.toKey())
    );
    const timedGenerationDue = state.beanGenerationIntervalTurns > 0
      && state.turnCount + 1 - state.lastBeanGenerationTurn
        >= state.beanGenerationIntervalTurns;

    state.turnCount += 1;
    const context = new SnakeTurnRuleContext(
      state.width,
      state.height,
      this._createLivingPlayerSnapshots(state),
      candidates,
      state.createBeanSnapshot()
    );
    const ruleResolution = this._ruleSet.resolveTurn(context);
    const resolutions = this._validateRuleResolution(candidates, ruleResolution);
    const turnRecord = this._applyMoves(state, candidates, resolutions);
    state.turnHistory.add(turnRecord);

    const eliminatedCount = [...resolutions.values()].reduce(
      (count, resolution) => count + Number(resolution.isEliminated),
      0
    );
    const eatenCount = turnRecord.players.reduce(
      (count, record) => count + Number(record.ateBean),
      0
    );
    const livingPlayerCount = state.countLivingPlayers();
    const isSinglePlayerGame = state.players.length === 1;
    const teamGameOver = state.teamIds !== null && state.livingTeams().size <= 1;
    const nativeGameOver = state.teamIds === null && ((isSinglePlayerGame && livingPlayerCount === 0)
      || (!isSinglePlayerGame && eliminatedCount > 0 && livingPlayerCount <= 1));
    if (teamGameOver || nativeGameOver || (state.maxTurns !== null && state.turnCount >= state.maxTurns)) {
      state.isGameOver = true;
    }

    this._publishPlayerTurnEvents(state.turnCount, candidates, resolutions, turnRecord);
    const generationWaves = state.beanGenerationIntervalTurns === 0
      ? eatenCount + eliminatedCount
      : Number(timedGenerationDue);
    try {
      for (let wave = 0;
        wave < generationWaves && state.beans.length < state.beanGenerationMaxLimit;
        wave += 1) {
        const generatedBeans = this._beanGeneration.generateAndApply(state);
        this._eventDispatcher.publishBeansGenerated(state.turnCount, generatedBeans);
      }
    } finally {
      state.previousTurnBodyPositionKeys.clear();
    }

    if (state.isGameOver) {
      this._eventDispatcher.publishGameEnded(state);
    }
    state.turnHistory.addReplayTurn(SnakeReplayDatasetFactory.createTurn(state, turnRecord));
  }

  _createMoveCandidates(state, inputs) {
    const candidates = [];
    for (const player of state.players) {
      if (!player.isAlive) {
        continue;
      }
      const input = inputs.get(player.playerId);
      if (input === undefined || input === null || typeof input?.getDirection !== "function") {
        throw new Error(`玩家 ${player.playerId} 尚未注册有效的游戏输入。`);
      }
      const direction = input.getDirection(player.playerId, player.direction);
      if (!SnakeDirection.isValid(direction)) {
        throw new RangeError("输入返回了无效移动方向。");
      }
      candidates.push(new SnakeMoveCandidate(
        player.playerId,
        player.position,
        this._getNextPosition(player.position, direction),
        direction,
        player.length
      ));
    }
    return candidates;
  }

  _createLivingPlayerSnapshots(state) {
    return state.createPlayerSnapshots()
      .filter((snapshot) => snapshot.isAlive)
      .map((snapshot) => this._cloneSnapshot(snapshot));
  }

  _cloneSnapshot(snapshot) {
    const clone = new SnakePlayerSnapshot();
    clone.playerId = snapshot.playerId;
    if (snapshot.teamId !== undefined) clone.teamId = snapshot.teamId;
    clone.isAlive = snapshot.isAlive;
    clone.isWinner = snapshot.isWinner;
    clone.position = snapshot.position;
    clone.direction = snapshot.direction;
    clone.length = snapshot.length;
    clone.segments = [...snapshot.segments];
    clone.health = snapshot.health;
    clone.survivalTurns = snapshot.survivalTurns;
    clone.beansEaten = snapshot.beansEaten;
    clone.eliminatedPlayers = snapshot.eliminatedPlayers;
    return clone;
  }

  _validateRuleResolution(candidates, ruleResolution) {
    if (!(ruleResolution instanceof SnakeTurnRuleResolution)
      || !Array.isArray(ruleResolution.moves)
      || ruleResolution.moves.length !== candidates.length) {
      throw new Error("规则集返回了不完整的回合结果。");
    }

    const resolutions = new Map();
    for (const resolution of ruleResolution.moves) {
      if (!(resolution instanceof SnakeMoveResolution)
        || typeof resolution.playerId !== "string"
        || resolution.playerId.length === 0
        || !Array.isArray(resolution.killerPlayerIds)
        || resolutions.has(resolution.playerId)) {
        throw new Error("规则集返回了无效或重复的玩家结果。");
      }
      resolutions.set(resolution.playerId, resolution);
    }

    for (const candidate of candidates) {
      if (!resolutions.has(candidate.playerId)) {
        throw new Error("规则集遗漏了玩家移动结果。");
      }
    }
    return resolutions;
  }

  _applyMoves(state, candidates, resolutions) {
    const turnRecord = new SnakeTurnRecord();
    turnRecord.turnNumber = state.turnCount;
    const recordsByPlayerId = new Map();
    for (const candidate of candidates) {
      const playerRecord = new SnakePlayerTurnRecord();
      playerRecord.playerId = candidate.playerId;
      playerRecord.fromPosition = candidate.fromPosition;
      playerRecord.toPosition = candidate.toPosition;
      playerRecord.direction = candidate.direction;
      playerRecord.eliminationReason =
        resolutions.get(candidate.playerId).eliminationReason;
      playerRecord.wasEliminated = resolutions.get(candidate.playerId).isEliminated;
      playerRecord.eliminatedPlayerIds = [];
      turnRecord.players.push(playerRecord);
      recordsByPlayerId.set(candidate.playerId, playerRecord);
    }

    for (const candidate of candidates) {
      const player = state.findPlayer(candidate.playerId);
      const resolution = resolutions.get(candidate.playerId);
      if (resolution.isEliminated && !resolution.isEliminatedByBodyCollision) {
        player.position = candidate.toPosition;
        this._applyTurnHealth(state, player, false);
        player.eliminate();
        this._creditEliminations(
          state,
          candidate.playerId,
          resolution.killerPlayerIds,
          recordsByPlayerId
        );
        continue;
      }

      player.direction = candidate.direction;
      player.position = candidate.toPosition;
      const beanIndex = state.beans.findIndex(
        (bean) => bean.equals(candidate.toPosition)
      );
      player.segments.push(candidate.toPosition);
      if (beanIndex < 0) {
        player.segments.shift();
      } else {
        state.beans.splice(beanIndex, 1);
        recordsByPlayerId.get(player.playerId).ateBean = true;
        player.beansEaten += 1;
        state.beansEaten += 1;
      }
      const healthResult = this._applyTurnHealth(
        state,
        player,
        beanIndex >= 0
      );
      const playerRecord = recordsByPlayerId.get(player.playerId);
      playerRecord.healthRestored = healthResult.healthRestored;
      if (resolution.isEliminated || healthResult.isDepleted) {
        if (healthResult.isDepleted && !resolution.isEliminated) {
          resolution.eliminationReason = SnakeEliminationReason.healthDepleted;
        }
        resolution.isEliminated = true;
        playerRecord.wasEliminated = true;
        playerRecord.eliminationReason = resolution.eliminationReason;
        player.eliminate();
        this._creditEliminations(
          state,
          candidate.playerId,
          resolution.killerPlayerIds,
          recordsByPlayerId
        );
        continue;
      }
      player.survivalTurns += 1;
    }
    return turnRecord;
  }

  /**
   * 扣除回合生命值消耗并应用吃豆回复，返回实际回复值和是否耗尽。
   * @param {import("./snakeGameState.js").SnakeGameState} state 当前游戏状态。
   * @param {import("./snakePlayerState.js").SnakePlayerState} player 当前玩家。
   * @param {boolean} ateBean 玩家本回合是否吃到豆子。
   * @returns {{isDepleted: boolean, healthRestored: number}} 生命值结算结果。
   */
  _applyTurnHealth(state, player, ateBean) {
    const healthBeforeRestore = player.health - state.healthCostPerTurn;
    const healthAfterRestore = Math.min(
      state.maximumHealth,
      healthBeforeRestore + (ateBean ? state.beanHealthRestore : 0)
    );
    const healthRestored = ateBean
      ? Math.max(0, healthAfterRestore - healthBeforeRestore)
      : 0;
    player.health = healthAfterRestore;
    if (player.health <= 0) {
      player.health = 0;
      return { isDepleted: true, healthRestored };
    }
    return { isDepleted: false, healthRestored };
  }

  _creditEliminations(state, eliminatedPlayerId, killerPlayerIds, recordsByPlayerId) {
    const creditedKillers = new Set();
    for (const killerPlayerId of killerPlayerIds) {
      if (creditedKillers.has(killerPlayerId)) {
        continue;
      }
      creditedKillers.add(killerPlayerId);
      const killer = state.findPlayer(killerPlayerId);
      if (killer === null) {
        continue;
      }
      killer.eliminatedPlayers += 1;
      const killerRecord = recordsByPlayerId.get(killerPlayerId);
      if (killerRecord !== undefined) {
        killerRecord.eliminatedPlayerIds.push(eliminatedPlayerId);
      }
    }
  }

  _publishPlayerTurnEvents(turnNumber, candidates, resolutions, turnRecord) {
    for (let index = 0; index < candidates.length; index += 1) {
      const candidate = candidates[index];
      const resolution = resolutions.get(candidate.playerId);
      const playerRecord = turnRecord.players[index];
      if (playerRecord.ateBean) {
        this._eventDispatcher.publishPlayerAteBean(
          new SnakePlayerAteBeanEvent(
            turnNumber,
            candidate.playerId,
            candidate.toPosition,
            playerRecord.healthRestored
          )
        );
      }
      if (resolution.isEliminated) {
        this._eventDispatcher.publishPlayerEliminated(
          new SnakePlayerEliminatedEvent(
            turnNumber,
            candidate.playerId,
            candidate.toPosition,
            [...resolution.killerPlayerIds],
            playerRecord.eliminationReason
          )
        );
      }
    }
  }

  _getNextPosition(current, direction) {
    switch (direction) {
      case SnakeDirection.up:
        return new GridPosition(current.x, current.y + 1);
      case SnakeDirection.right:
        return new GridPosition(current.x + 1, current.y);
      case SnakeDirection.down:
        return new GridPosition(current.x, current.y - 1);
      case SnakeDirection.left:
        return new GridPosition(current.x - 1, current.y);
      default:
        throw new RangeError("移动方向无效。");
    }
  }
}
