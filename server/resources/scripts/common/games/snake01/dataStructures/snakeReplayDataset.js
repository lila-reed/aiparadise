"use strict";

import { SnakeReplayEventRecord } from "./snakeReplayEventRecord.js";
import { SnakeReplayGridPosition } from "./snakeReplayGridPosition.js";
import { SnakeReplayPlayerDefinition } from "./snakeReplayPlayerDefinition.js";
import { SnakeReplayTurn } from "./snakeReplayTurn.js";

/**
 * 包含初始化配置、逐回合状态和有序事件的完整录像数据集。
 */
export class SnakeReplayDataset {
  static currentFormatVersion = 1;

  constructor() {
    this.formatVersion = SnakeReplayDataset.currentFormatVersion;
    this.width = 0;
    this.height = 0;
    this.minimumBeansPerGeneration = 0;
    this.maximumBeansPerGeneration = 0;
    this.beanGenerationIntervalTurns = 0;
    this.beanGenerationMaxLimit = 10;
    this.maximumHealth = 100;
    this.beanHealthRestore = 10;
    this.healthCostPerTurn = 1;
    this.isGameStarted = false;
    this.isGameOver = false;
    this.turnCount = 0;
    this.beansGenerated = 0;
    this.beansEaten = 0;
    this.initialBeansGenerated = 0;
    this.initialBeansEaten = 0;
    this.players = [];
    this.initialBeans = [];
    this.turns = [];
    this.events = [];
    this.importantEvents = [];
  }

  /**
   * 使用指定序列化器导出数据集文本。
   * @param {JsonSerializer} serializer JSON 序列化器。
   * @returns {string} JSON 文本。
   */
  toJson(serializer) {
    if (serializer === null || typeof serializer?.serialize !== "function") {
      throw new TypeError("必须提供有效的 JSON 序列化器。");
    }

    return serializer.serialize(this);
  }

  /**
   * 使用指定序列化器从 JSON 文本载入数据集。
   * @param {string} json JSON 文本。
   * @param {JsonSerializer} serializer JSON 序列化器。
   * @returns {SnakeReplayDataset} 恢复的数据集实例。
   */
  static fromJson(json, serializer) {
    if (serializer === null || typeof serializer?.deserialize !== "function") {
      throw new TypeError("必须提供有效的 JSON 序列化器。");
    }

    return serializer.deserialize(json, SnakeReplayDataset);
  }

  static fromObject(value) {
    // 实验台早期下载的 JSON 将录像数据集封装在 replay 字段中。
    if (!Object.hasOwn(value, "formatVersion") && value.replay !== null
      && typeof value.replay === "object" && !Array.isArray(value.replay)) {
      value = value.replay;
    }
    const dataset = new SnakeReplayDataset();
    dataset.formatVersion = value.formatVersion;
    dataset.width = value.width;
    dataset.height = value.height;
    dataset.minimumBeansPerGeneration = value.minimumBeansPerGeneration;
    dataset.maximumBeansPerGeneration = value.maximumBeansPerGeneration;
    dataset.beanGenerationIntervalTurns = value.beanGenerationIntervalTurns;
    dataset.beanGenerationMaxLimit = value.beanGenerationMaxLimit;
    dataset.maximumHealth = value.maximumHealth ?? dataset.maximumHealth;
    dataset.beanHealthRestore = value.beanHealthRestore ?? dataset.beanHealthRestore;
    dataset.healthCostPerTurn = value.healthCostPerTurn ?? dataset.healthCostPerTurn;
    if (value.maxTurns !== undefined) dataset.maxTurns = value.maxTurns;
    dataset.isGameStarted = value.isGameStarted;
    dataset.isGameOver = value.isGameOver;
    dataset.turnCount = value.turnCount;
    dataset.beansGenerated = value.beansGenerated;
    dataset.beansEaten = value.beansEaten;
    dataset.initialBeansGenerated = value.initialBeansGenerated;
    dataset.initialBeansEaten = value.initialBeansEaten;
    dataset.players = Array.isArray(value.players)
      ? value.players.map(SnakeReplayPlayerDefinition.fromObject)
      : value.players;
    dataset.initialBeans = Array.isArray(value.initialBeans)
      ? value.initialBeans.map(SnakeReplayGridPosition.fromObject)
      : value.initialBeans;
    dataset.turns = Array.isArray(value.turns)
      ? value.turns.map(SnakeReplayTurn.fromObject)
      : value.turns;
    dataset.events = Array.isArray(value.events)
      ? value.events.map(SnakeReplayEventRecord.fromObject)
      : value.events;
    dataset.importantEvents = value.importantEvents ?? dataset.importantEvents;
    return dataset;
  }
}

Object.freeze(SnakeReplayDataset);
