"use strict";

import { SnakePlayerDefinition } from "./snakePlayerDefinition.js";

/**
 * 保存一局游戏的棋盘尺寸、豆子生成设置和玩家初始信息。
 */
export class SnakeGameConfiguration {
  constructor() {
    this.width = 0;
    this.height = 0;
    this.minimumBeansPerGeneration = 0;
    this.maximumBeansPerGeneration = 0;
    this.beanGenerationIntervalTurns = 0;
    this.beanGenerationMaxLimit = 10;
    this.maximumHealth = 100;
    this.beanHealthRestore = 10;
    this.healthCostPerTurn = 1;
    this.players = [];
    /** 可选的竞技队号和回合上限，省略时沿用普通游戏规则。 */
    this.teamIds = null;
    this.maxTurns = null;
  }

  static fromObject(value) {
    const configuration = new SnakeGameConfiguration();
    configuration.width = value.width;
    configuration.height = value.height;
    configuration.minimumBeansPerGeneration = value.minimumBeansPerGeneration;
    configuration.maximumBeansPerGeneration = value.maximumBeansPerGeneration;
    configuration.beanGenerationIntervalTurns = value.beanGenerationIntervalTurns;
    configuration.beanGenerationMaxLimit = value.beanGenerationMaxLimit;
    configuration.maximumHealth = value.maximumHealth ?? configuration.maximumHealth;
    configuration.beanHealthRestore = value.beanHealthRestore ?? configuration.beanHealthRestore;
    configuration.healthCostPerTurn = value.healthCostPerTurn ?? configuration.healthCostPerTurn;
    configuration.players = Array.isArray(value.players)
      ? value.players.map(SnakePlayerDefinition.fromObject)
      : value.players;
    configuration.teamIds = value.teamIds ?? null;
    configuration.maxTurns = value.maxTurns ?? null;
    return configuration;
  }
}
