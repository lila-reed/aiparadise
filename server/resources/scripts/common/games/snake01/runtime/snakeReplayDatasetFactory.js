"use strict";

import { GridPosition } from "../dataStructures/gridPosition.js";
import { SnakeDirection } from "../dataStructures/snakeDirection.js";
import { SnakeEliminationReason } from "../dataStructures/snakeEliminationReason.js";
import { SnakeImportantEventRecord } from "../dataStructures/snakeImportantEventRecord.js";
import { SnakeGameConfiguration } from "../dataStructures/snakeGameConfiguration.js";
import { SnakePlayerDefinition } from "../dataStructures/snakePlayerDefinition.js";
import { SnakePlayerTurnRecord } from "../dataStructures/snakePlayerTurnRecord.js";
import { SnakeReplayDataset } from "../dataStructures/snakeReplayDataset.js";
import { SnakeReplayEventRecord } from "../dataStructures/snakeReplayEventRecord.js";
import { SnakeReplayEventType } from "../dataStructures/snakeReplayEventType.js";
import { SnakeReplayGridPosition } from "../dataStructures/snakeReplayGridPosition.js";
import { SnakeReplayPlayerDefinition } from "../dataStructures/snakeReplayPlayerDefinition.js";
import { SnakeReplayPlayerState } from "../dataStructures/snakeReplayPlayerState.js";
import { SnakeReplayPlayerTurn } from "../dataStructures/snakeReplayPlayerTurn.js";
import { SnakeReplayTurn } from "../dataStructures/snakeReplayTurn.js";
import { SnakeTurnRecord } from "../dataStructures/snakeTurnRecord.js";
import { SnakeGameConfigurationValidator } from "./snakeGameConfigurationValidator.js";

const wallThickness = 1;

/**
 * 在运行时状态和公开录像 DTO 之间转换，并校验导入的录像数据。
 */
export class SnakeReplayDatasetFactory {
  static createDataset(state, events) {
    const dataset = new SnakeReplayDataset();
    dataset.width = state.width;
    dataset.height = state.height;
    dataset.minimumBeansPerGeneration = state.minimumBeansPerGeneration;
    dataset.maximumBeansPerGeneration = state.maximumBeansPerGeneration;
    dataset.beanGenerationIntervalTurns = state.beanGenerationIntervalTurns;
    dataset.beanGenerationMaxLimit = state.beanGenerationMaxLimit;
    dataset.maximumHealth = state.maximumHealth;
    dataset.beanHealthRestore = state.beanHealthRestore;
    dataset.healthCostPerTurn = state.healthCostPerTurn;
    if (state.maxTurns !== null) dataset.maxTurns = state.maxTurns;
    dataset.isGameStarted = state.isGameStarted;
    dataset.isGameOver = state.isGameOver;
    dataset.turnCount = state.turnCount;
    dataset.beansGenerated = state.beansGenerated;
    dataset.beansEaten = state.beansEaten;
    dataset.initialBeansGenerated = state.initialBeans.length;
    dataset.initialBeansEaten = 0;
    dataset.turns = state.turnHistory.createReplaySnapshot();
    dataset.events = events.map((gameEvent) => gameEvent.clone());
    dataset.importantEvents = events
      .filter((gameEvent) => (
        gameEvent.type === SnakeReplayEventType.playerAteBean
          || gameEvent.type === SnakeReplayEventType.playerEliminated
          || gameEvent.type === SnakeReplayEventType.gameEnded
      ))
      .map(SnakeImportantEventRecord.fromReplayEvent);

    for (const player of state.initialPlayers) {
      const definition = new SnakeReplayPlayerDefinition();
      definition.playerId = player.playerId;
      definition.username = player.username;
      definition.nickname = player.nickname;
      definition.initialX = player.initialPosition.x;
      definition.initialY = player.initialPosition.y;
      definition.initialDirection = player.initialDirection;
      if (state.teamIds !== null) definition.teamId = state.teamIds[dataset.players.length];
      dataset.players.push(definition);
    }
    dataset.initialBeans = state.initialBeans.map(
      (position) => new SnakeReplayGridPosition(position.x, position.y)
    );
    return dataset;
  }

  static createTurn(state, record) {
    const replayTurn = new SnakeReplayTurn();
    replayTurn.turnNumber = state.turnCount;
    replayTurn.beansGenerated = state.beansGenerated;
    replayTurn.beansEaten = state.beansEaten;
    replayTurn.isGameOver = state.isGameOver;

    for (const snapshot of state.createPlayerSnapshots()) {
      const playerState = new SnakeReplayPlayerState();
      playerState.playerId = snapshot.playerId;
      playerState.isAlive = snapshot.isAlive;
      playerState.isWinner = snapshot.isWinner;
      playerState.x = snapshot.position.x;
      playerState.y = snapshot.position.y;
      playerState.direction = snapshot.direction;
      playerState.length = snapshot.length;
      playerState.segments = snapshot.segments.map(
        (segment) => new SnakeReplayGridPosition(segment.x, segment.y)
      );
      playerState.health = snapshot.health;
      playerState.survivalTurns = snapshot.survivalTurns;
      playerState.beansEaten = snapshot.beansEaten;
      playerState.eliminatedPlayers = snapshot.eliminatedPlayers;
      replayTurn.players.push(playerState);
    }

    replayTurn.beans = state.beans.map(
      (position) => new SnakeReplayGridPosition(position.x, position.y)
    );
    for (const playerTurn of record.players) {
      const replayPlayerTurn = new SnakeReplayPlayerTurn();
      replayPlayerTurn.playerId = playerTurn.playerId;
      replayPlayerTurn.fromX = playerTurn.fromPosition.x;
      replayPlayerTurn.fromY = playerTurn.fromPosition.y;
      replayPlayerTurn.toX = playerTurn.toPosition.x;
      replayPlayerTurn.toY = playerTurn.toPosition.y;
      replayPlayerTurn.direction = playerTurn.direction;
      replayPlayerTurn.ateBean = playerTurn.ateBean;
      replayPlayerTurn.healthRestored = playerTurn.healthRestored;
      replayPlayerTurn.wasEliminated = playerTurn.wasEliminated;
      replayPlayerTurn.eliminationReason = playerTurn.eliminationReason;
      replayPlayerTurn.eliminatedPlayerIds = [...playerTurn.eliminatedPlayerIds];
      replayTurn.playerTurns.push(replayPlayerTurn);
    }
    return replayTurn;
  }

  static createTurnRecord(replayTurn) {
    const record = new SnakeTurnRecord();
    record.turnNumber = replayTurn.turnNumber;
    record.players = replayTurn.playerTurns.map((playerTurn) => {
      const turnRecord = new SnakePlayerTurnRecord();
      turnRecord.playerId = playerTurn.playerId;
      turnRecord.fromPosition = new GridPosition(playerTurn.fromX, playerTurn.fromY);
      turnRecord.toPosition = new GridPosition(playerTurn.toX, playerTurn.toY);
      turnRecord.direction = playerTurn.direction;
      turnRecord.ateBean = playerTurn.ateBean;
      turnRecord.healthRestored = playerTurn.healthRestored;
      turnRecord.wasEliminated = playerTurn.wasEliminated;
      turnRecord.eliminationReason = playerTurn.eliminationReason;
      turnRecord.eliminatedPlayerIds = [...playerTurn.eliminatedPlayerIds];
      return turnRecord;
    });
    return record;
  }

  static createConfiguration(dataset) {
    if (!Array.isArray(dataset.players)) {
      throw new TypeError("录像数据集缺少玩家定义。");
    }

    const configuration = new SnakeGameConfiguration();
    configuration.width = dataset.width;
    configuration.height = dataset.height;
    configuration.minimumBeansPerGeneration = dataset.minimumBeansPerGeneration;
    configuration.maximumBeansPerGeneration = dataset.maximumBeansPerGeneration;
    configuration.beanGenerationIntervalTurns = dataset.beanGenerationIntervalTurns;
    configuration.beanGenerationMaxLimit = dataset.beanGenerationMaxLimit;
    configuration.maximumHealth = dataset.maximumHealth;
    configuration.beanHealthRestore = dataset.beanHealthRestore;
    configuration.healthCostPerTurn = dataset.healthCostPerTurn;
    configuration.maxTurns = dataset.maxTurns ?? null;
    if (dataset.players.some(player => player?.teamId !== undefined)) {
      configuration.teamIds = dataset.players.map(player => player?.teamId);
    }
    configuration.players = dataset.players.map((player) => {
      if (player === null) {
        throw new TypeError("录像数据集包含空玩家定义。");
      }
      return new SnakePlayerDefinition(
        player.playerId,
        new GridPosition(player.initialX, player.initialY),
        player.initialDirection,
        player.username,
        player.nickname
      );
    });
    return configuration;
  }

  static validateDataset(dataset) {
    if (!(dataset instanceof SnakeReplayDataset)) {
      throw new TypeError("录像数据集类型无效。");
    }
    if (dataset.formatVersion !== SnakeReplayDataset.currentFormatVersion) {
      throw new RangeError("不支持此录像数据集版本。");
    }
    if (typeof dataset.isGameStarted !== "boolean"
      || typeof dataset.isGameOver !== "boolean") {
      throw new TypeError("录像数据集的游戏状态标记无效。");
    }

    const configuration = SnakeReplayDatasetFactory.createConfiguration(dataset);
    SnakeGameConfigurationValidator.validate(configuration);
    if (!Array.isArray(dataset.initialBeans)
      || !Array.isArray(dataset.turns)
      || !Array.isArray(dataset.events)) {
      throw new TypeError("录像数据集缺少初始豆子、回合或事件记录。");
    }

    SnakeReplayDatasetFactory._validateBeanPositions(
      dataset.initialBeans,
      dataset.width,
      dataset.height,
      configuration.players
    );
    if (dataset.initialBeansGenerated !== dataset.initialBeans.length
      || dataset.initialBeansEaten !== 0
      || !Number.isSafeInteger(dataset.turnCount)
      || dataset.turnCount < 0
      || !Number.isSafeInteger(dataset.beansGenerated)
      || dataset.beansGenerated < dataset.initialBeansGenerated
      || !Number.isSafeInteger(dataset.beansEaten)
      || dataset.beansEaten < 0) {
      throw new RangeError("录像数据集的初始统计数据不一致。");
    }
    if (dataset.turns.length !== dataset.turnCount) {
      throw new RangeError("录像回合数量与回合计数不一致。");
    }

    const configuredPlayerIds = new Set(dataset.players.map((player) => player.playerId));
    let previousTurn = null;
    for (let index = 0; index < dataset.turns.length; index += 1) {
      const turn = dataset.turns[index];
      SnakeReplayDatasetFactory._validateTurn(
        turn,
        index + 1,
        dataset,
        configuredPlayerIds,
        configuration.players,
        previousTurn
      );
      previousTurn = turn;
    }

    if (previousTurn === null) {
      if (dataset.isGameOver
        || dataset.beansGenerated !== dataset.initialBeansGenerated
        || dataset.beansEaten !== dataset.initialBeansEaten) {
        throw new RangeError("无回合记录时录像的最终统计数据不一致。");
      }
    } else if (dataset.isGameOver !== previousTurn.isGameOver
      || dataset.beansGenerated !== previousTurn.beansGenerated
      || dataset.beansEaten !== previousTurn.beansEaten) {
      throw new RangeError("录像最终状态与最后一个回合不一致。");
    }

    SnakeReplayDatasetFactory._validateEvents(dataset, configuredPlayerIds, previousTurn);
  }

  static cloneDataset(source) {
    if (!(source instanceof SnakeReplayDataset)) {
      throw new TypeError("录像数据集类型无效。");
    }
    return SnakeReplayDataset.fromObject(source);
  }

  static cloneTurn(source) {
    return SnakeReplayTurn.fromObject(source);
  }

  static _validateEvents(dataset, configuredPlayerIds, previousTurn) {
    let previousTurnNumber = 0;
    let foundStartEvent = false;
    let endedEventCount = 0;
    let generatedBeanEventCount = 0;
    let gameEndedRecord = null;
    const initialBeanEvents = [];

    for (let index = 0; index < dataset.events.length; index += 1) {
      const gameEvent = dataset.events[index];
      if (!(gameEvent instanceof SnakeReplayEventRecord)
        || !Array.isArray(gameEvent.relatedPlayerIds)
        || !SnakeReplayEventType.isValid(gameEvent.type)
        || !Number.isSafeInteger(gameEvent.turnNumber)
        || gameEvent.turnNumber < previousTurnNumber
        || gameEvent.turnNumber > dataset.turnCount) {
        throw new TypeError("录像数据集包含无效事件记录。");
      }

      if (gameEvent.type === SnakeReplayEventType.gameStarted) {
        if (foundStartEvent
          || index !== 0
          || gameEvent.turnNumber !== 0
          || gameEvent.width !== dataset.width
          || gameEvent.height !== dataset.height
          || gameEvent.relatedPlayerIds.length !== dataset.players.length) {
          throw new RangeError("录像开局事件无效。");
        }
        const eventPlayerIds = new Set(gameEvent.relatedPlayerIds);
        if (eventPlayerIds.size !== configuredPlayerIds.size
          || !SnakeReplayDatasetFactory._setsEqual(eventPlayerIds, configuredPlayerIds)) {
          throw new RangeError("录像开局事件的玩家列表与数据集不一致。");
        }
        foundStartEvent = true;
      }

      if (gameEvent.type === SnakeReplayEventType.gameEnded) {
        endedEventCount += 1;
        gameEndedRecord = gameEvent;
        if (!dataset.isGameOver || gameEvent.turnNumber !== dataset.turnCount) {
          throw new RangeError("录像中出现了意外的游戏结束事件。");
        }
      }

      if (gameEvent.type === SnakeReplayEventType.beanGenerated) {
        SnakeReplayDatasetFactory._validatePlayablePosition(
          new SnakeReplayGridPosition(gameEvent.x, gameEvent.y),
          dataset.width,
          dataset.height
        );
        generatedBeanEventCount += 1;
        if (gameEvent.turnNumber === 0) {
          initialBeanEvents.push(new GridPosition(gameEvent.x, gameEvent.y));
        }
      }

      if (gameEvent.type === SnakeReplayEventType.playerAteBean
        || gameEvent.type === SnakeReplayEventType.playerEliminated) {
        if (gameEvent.turnNumber === 0 || !configuredPlayerIds.has(gameEvent.playerId)) {
          throw new RangeError("录像玩家事件引用了无效回合或玩家。");
        }
      }
      if (gameEvent.type === SnakeReplayEventType.playerAteBean
        && (!Number.isSafeInteger(gameEvent.healthRestored)
          || gameEvent.healthRestored < 0
          || gameEvent.healthRestored > dataset.beanHealthRestore)) {
        throw new RangeError("录像吃豆事件包含无效生命值回复。");
      }
      if (gameEvent.type === SnakeReplayEventType.playerEliminated
        && !SnakeEliminationReason.isValid(gameEvent.eliminationReason)) {
        throw new RangeError("录像淘汰事件包含无效淘汰原因。");
      }
      previousTurnNumber = gameEvent.turnNumber;
    }

    if (!dataset.isGameStarted || !foundStartEvent) {
      throw new RangeError("已开始的录像数据集缺少开局事件。");
    }
    if (endedEventCount !== Number(dataset.isGameOver)) {
      throw new RangeError("录像结束事件与游戏最终状态不匹配。");
    }
    if (generatedBeanEventCount !== dataset.beansGenerated
      || initialBeanEvents.length !== dataset.initialBeans.length) {
      throw new RangeError("录像豆子生成事件与统计数据不匹配。");
    }
    for (let index = 0; index < initialBeanEvents.length; index += 1) {
      if (!initialBeanEvents[index].equals(dataset.initialBeans[index].toGridPosition())) {
        throw new RangeError("初始豆子事件与棋盘数据不匹配。");
      }
    }

    if (gameEndedRecord !== null && previousTurn !== null) {
      const expectedWinners = new Set(
        previousTurn.players
          .filter((player) => player.isAlive)
          .map((player) => player.playerId)
      );
      const actualWinners = new Set(gameEndedRecord.relatedPlayerIds);
      if (actualWinners.size !== expectedWinners.size
        || !SnakeReplayDatasetFactory._setsEqual(actualWinners, expectedWinners)) {
        throw new RangeError("录像胜者列表与最后回合状态不匹配。");
      }
    }
  }

  static _validateTurn(turn, expectedTurnNumber, dataset, configuredPlayerIds, playerDefinitions, previousTurn) {
    if (!(turn instanceof SnakeReplayTurn)
      || turn.turnNumber !== expectedTurnNumber
      || !Array.isArray(turn.players)
      || !Array.isArray(turn.beans)
      || !Array.isArray(turn.playerTurns)
      || typeof turn.isGameOver !== "boolean"
      || turn.playerTurns.length > dataset.players.length
      || turn.players.length !== dataset.players.length
      || !Number.isSafeInteger(turn.beansGenerated)
      || !Number.isSafeInteger(turn.beansEaten)
      || turn.beansGenerated < 0
      || turn.beansEaten < 0
      || (previousTurn !== null && previousTurn.isGameOver)) {
      throw new RangeError("录像回合不完整或顺序错误。");
    }

    const playerIds = new Set();
    for (const player of turn.players) {
      if (!(player instanceof SnakeReplayPlayerState)
        || !Array.isArray(player.segments)
        || typeof player.playerId !== "string"
        || player.playerId.length === 0
        || playerIds.has(player.playerId)
        || !configuredPlayerIds.has(player.playerId)
        || !SnakeDirection.isValid(player.direction)
        || !Number.isSafeInteger(player.x)
        || !Number.isSafeInteger(player.y)
        || !Number.isSafeInteger(player.length)
        || player.length < 1
        || !Number.isSafeInteger(player.health)
        || player.health < 0
        || player.health > dataset.maximumHealth
        || (player.isAlive && player.health === 0)
        || typeof player.isAlive !== "boolean"
        || typeof player.isWinner !== "boolean"
        || !Number.isSafeInteger(player.survivalTurns)
        || !Number.isSafeInteger(player.beansEaten)
        || !Number.isSafeInteger(player.eliminatedPlayers)
        || player.survivalTurns < 0
        || player.beansEaten < 0
        || player.eliminatedPlayers < 0) {
        throw new TypeError("录像包含无效玩家快照。");
      }
      playerIds.add(player.playerId);
      if ((player.isAlive && player.segments.length !== player.length)
        || (!player.isAlive && player.segments.length !== 0)
        || player.isWinner !== (turn.isGameOver && player.isAlive)) {
        throw new RangeError("录像玩家身体或胜者状态不一致。");
      }
      for (const segment of player.segments) {
        SnakeReplayDatasetFactory._validatePlayablePosition(
          segment,
          dataset.width,
          dataset.height
        );
      }
    }

    if (previousTurn !== null
      && (turn.beansGenerated < previousTurn.beansGenerated
        || turn.beansEaten < previousTurn.beansEaten)) {
      throw new RangeError("录像统计数据不能随回合递减。");
    }
    SnakeReplayDatasetFactory._validateBeanPositions(
      turn.beans,
      dataset.width,
      dataset.height,
      null
    );

    const movedPlayerIds = new Set();
    for (const playerTurn of turn.playerTurns) {
      if (!(playerTurn instanceof SnakeReplayPlayerTurn)
        || !Array.isArray(playerTurn.eliminatedPlayerIds)
        || typeof playerTurn.playerId !== "string"
        || playerTurn.playerId.length === 0
        || !configuredPlayerIds.has(playerTurn.playerId)
        || movedPlayerIds.has(playerTurn.playerId)
        || typeof playerTurn.ateBean !== "boolean"
        || typeof playerTurn.wasEliminated !== "boolean"
        || !Number.isSafeInteger(playerTurn.healthRestored)
        || playerTurn.healthRestored < 0
        || playerTurn.healthRestored > dataset.beanHealthRestore
        || (!playerTurn.ateBean && playerTurn.healthRestored !== 0)
        || !SnakeEliminationReason.isValid(playerTurn.eliminationReason)
        || !SnakeDirection.isValid(playerTurn.direction)
        || !Number.isSafeInteger(playerTurn.fromX)
        || !Number.isSafeInteger(playerTurn.fromY)
        || !Number.isSafeInteger(playerTurn.toX)
        || !Number.isSafeInteger(playerTurn.toY)) {
        throw new TypeError("录像包含无效玩家回合记录。");
      }
      movedPlayerIds.add(playerTurn.playerId);
    }

    if (previousTurn === null) {
      if (turn.playerTurns.length !== dataset.players.length) {
        throw new RangeError("第一个录像回合必须包含每个玩家的移动。");
      }
    } else {
      const livingPlayers = previousTurn.players.filter((player) => player.isAlive);
      for (const previousPlayer of livingPlayers) {
        if (!movedPlayerIds.has(previousPlayer.playerId)) {
          throw new RangeError("录像回合缺少存活玩家的移动。");
        }
      }
      if (turn.playerTurns.length !== livingPlayers.length) {
        throw new RangeError("录像回合包含已出局玩家的移动。");
      }
    }

    for (const playerTurn of turn.playerTurns) {
      const playerState = turn.players.find((player) => player.playerId === playerTurn.playerId);
      const expectedFromPosition = SnakeReplayDatasetFactory._getPreviousPosition(
        playerTurn.playerId,
        playerDefinitions,
        previousTurn
      );
      if (playerState === undefined
        || playerState.x !== playerTurn.toX
        || playerState.y !== playerTurn.toY
        || (playerState.isAlive && playerState.direction !== playerTurn.direction)
        || playerTurn.wasEliminated === playerState.isAlive) {
        throw new RangeError("录像玩家移动与最终快照不一致。");
      }
      if (playerTurn.fromX !== expectedFromPosition.x
        || playerTurn.fromY !== expectedFromPosition.y
        || !SnakeReplayDatasetFactory._isDirectionConsistent(playerTurn)) {
        throw new RangeError("录像玩家移动方向或结果不一致。");
      }
    }
  }

  static _validateBeanPositions(positions, width, height, initialPlayers) {
    const uniquePositions = new Set();
    for (const position of positions) {
      SnakeReplayDatasetFactory._validatePlayablePosition(position, width, height);
      const positionKey = position.toGridPosition().toKey();
      if (uniquePositions.has(positionKey)) {
        throw new RangeError("录像数据集包含重复豆子位置。");
      }
      uniquePositions.add(positionKey);

      if (initialPlayers !== null) {
        for (const player of initialPlayers) {
          if (player.initialPosition.toKey() === positionKey) {
            throw new RangeError("初始豆子与玩家起始位置重叠。");
          }
        }
      }
    }
  }

  static _validatePlayablePosition(position, width, height) {
    if (!(position instanceof SnakeReplayGridPosition)
      || !Number.isSafeInteger(position.x)
      || !Number.isSafeInteger(position.y)
      || position.x < wallThickness
      || position.x >= width - wallThickness
      || position.y < wallThickness
      || position.y >= height - wallThickness) {
      throw new RangeError("录像位置无效或位于棋盘墙体之外。");
    }
  }

  static _getPreviousPosition(playerId, initialPlayers, previousTurn) {
    if (previousTurn !== null) {
      const previousState = previousTurn.players.find((player) => player.playerId === playerId);
      if (previousState === undefined) {
        throw new RangeError("录像回合引用未知玩家。");
      }
      return new GridPosition(previousState.x, previousState.y);
    }

    const definition = initialPlayers.find((player) => player.playerId === playerId);
    if (definition === undefined) {
      throw new RangeError("录像回合引用未知玩家。");
    }
    return definition.initialPosition;
  }

  static _isDirectionConsistent(playerTurn) {
    const deltaX = playerTurn.toX - playerTurn.fromX;
    const deltaY = playerTurn.toY - playerTurn.fromY;
    switch (playerTurn.direction) {
      case SnakeDirection.up:
        return deltaX === 0 && deltaY === 1;
      case SnakeDirection.right:
        return deltaX === 1 && deltaY === 0;
      case SnakeDirection.down:
        return deltaX === 0 && deltaY === -1;
      case SnakeDirection.left:
        return deltaX === -1 && deltaY === 0;
      default:
        return false;
    }
  }

  static _setsEqual(left, right) {
    if (left.size !== right.size) {
      return false;
    }
    for (const value of left) {
      if (!right.has(value)) {
        return false;
      }
    }
    return true;
  }
}
