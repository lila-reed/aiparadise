"use strict";

import { SnakeDirection } from "../dataStructures/snakeDirection.js";
import { GridPosition } from "../dataStructures/gridPosition.js";
import { SnakeGameConfiguration } from "../dataStructures/snakeGameConfiguration.js";
import { SnakePlayerDefinition } from "../dataStructures/snakePlayerDefinition.js";

const minimumBoardSize = 3;
const wallThickness = 1;
const maximumBoardCellCount = 2147483647;
const maximumBeanCount = 2147483647;
const maxBeanLimit = 2147483647;
const minBeanLimit = 3;
const maximumHealthLimit = 2147483647;
const minimumHealth = 1;

/**
 * 验证游戏配置完整性、玩家标识和初始位置。
 */
export class SnakeGameConfigurationValidator {
  static validate(configuration) {
    if (!(configuration instanceof SnakeGameConfiguration)) {
      throw new TypeError("游戏配置必须是 SnakeGameConfiguration 实例。");
    }

    if (!Number.isSafeInteger(configuration.width)
      || !Number.isSafeInteger(configuration.height)
      || configuration.width < minimumBoardSize
      || configuration.height < minimumBoardSize
      || configuration.width * configuration.height > maximumBoardCellCount) {
      throw new RangeError("棋盘尺寸必须至少为 3，且不能超过支持的格子数量。");
    }

    if (!Number.isSafeInteger(configuration.minimumBeansPerGeneration)
      || !Number.isSafeInteger(configuration.maximumBeansPerGeneration)
      || configuration.minimumBeansPerGeneration < 0
      || configuration.maximumBeansPerGeneration < configuration.minimumBeansPerGeneration
      || configuration.maximumBeansPerGeneration >= maximumBeanCount) {
      throw new RangeError("豆子生成数量范围无效。");
    }

    if (!Number.isSafeInteger(configuration.beanGenerationIntervalTurns)
      || configuration.beanGenerationIntervalTurns > maximumBoardCellCount
      || configuration.beanGenerationIntervalTurns < 0) {
      throw new RangeError("豆子生成间隔不能为负数。");
    }

    if (!Number.isSafeInteger(configuration.beanGenerationMaxLimit)
      || configuration.beanGenerationMaxLimit > maxBeanLimit
      || configuration.beanGenerationMaxLimit < minBeanLimit) {
      throw new RangeError("最大豆子数量范围无效。");
    }

    if (!Number.isSafeInteger(configuration.maximumHealth)
      || configuration.maximumHealth < minimumHealth
      || configuration.maximumHealth > maximumHealthLimit
      || !Number.isSafeInteger(configuration.beanHealthRestore)
      || configuration.beanHealthRestore < 0
      || configuration.beanHealthRestore > maximumHealthLimit
      || !Number.isSafeInteger(configuration.healthCostPerTurn)
      || configuration.healthCostPerTurn < minimumHealth
      || configuration.healthCostPerTurn > maximumHealthLimit) {
      throw new RangeError("生命值配置无效。");
    }

    if (!Array.isArray(configuration.players) || configuration.players.length === 0) {
      throw new TypeError("至少需要配置一个玩家。");
    }
    if (configuration.teamIds !== null && (!Array.isArray(configuration.teamIds)
      || configuration.teamIds.length !== configuration.players.length
      || configuration.teamIds.some(team => !Number.isSafeInteger(team) || team < 1)
      || new Set(configuration.teamIds).size < 2)) {
      throw new RangeError("竞技队伍配置无效。");
    }
    if (configuration.maxTurns !== null
      && (!Number.isSafeInteger(configuration.maxTurns) || configuration.maxTurns < 1)) {
      throw new RangeError("竞技回合上限无效。");
    }

    const playerIds = new Set();
    const startingPositions = new Set();
    for (const player of configuration.players) {
      if (!(player instanceof SnakePlayerDefinition)
        || typeof player.playerId !== "string"
        || player.playerId.trim().length === 0) {
        throw new TypeError("每个玩家都必须具有非空标识。");
      }
      if (playerIds.has(player.playerId)) {
        throw new TypeError("玩家标识必须唯一。");
      }
      playerIds.add(player.playerId);

      if ((player.username !== undefined && typeof player.username !== "string")
        || (player.nickname !== undefined && typeof player.nickname !== "string")) {
        throw new TypeError("玩家的用户名和昵称必须是字符串。");
      }

      const position = player.initialPosition;
      if (!(position instanceof GridPosition)
        || !Number.isSafeInteger(position.x)
        || !Number.isSafeInteger(position.y)
        || position.x < wallThickness
        || position.x >= configuration.width - wallThickness
        || position.y < wallThickness
        || position.y >= configuration.height - wallThickness) {
        throw new RangeError("玩家初始位置必须位于棋盘内且不在墙上。");
      }
      const positionKey = position.toKey();
      if (startingPositions.has(positionKey)) {
        throw new TypeError("玩家初始位置必须唯一。");
      }
      startingPositions.add(positionKey);

      if (!SnakeDirection.isValid(player.initialDirection)) {
        throw new TypeError("玩家初始方向无效。");
      }
    }
  }
}
