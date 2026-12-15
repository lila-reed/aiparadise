"use strict";

import { ISnakeGameBot } from "./iSnakeGameBot.js";
import { SnakeDirection } from "./dataStructures/snakeDirection.js";

const wallThickness = 1;
const directions = [
  SnakeDirection.up,
  SnakeDirection.right,
  SnakeDirection.down,
  SnakeDirection.left,
];

/**
 * 示例 Bot：避开墙和蛇身，并优先选择更接近豆子的安全方向。
 */
export class SnakeGameBotExample extends ISnakeGameBot {
  /**
   * 根据容器注册的玩家编号和输出快照选择方向。
   * @returns {number} 下一步移动方向。
   */
  getDirection() {
    const output = this.output;
    const player = output.players[this.playerNumber - 1];
    if (player === undefined || !player.isAlive) {
      throw new Error("示例 Bot 对应的玩家当前不可用。");
    }

    const occupiedPositionKeys = new Set();
    for (const otherPlayer of output.players) {
      if (!otherPlayer.isAlive) {
        continue;
      }
      for (const segment of otherPlayer.segments) {
        if (otherPlayer.playerId === player.playerId
          && segment.equals(player.position)) {
          continue;
        }
        occupiedPositionKeys.add(segment.toKey());
      }
    }

    const orderedDirections = [
      player.direction,
      ...directions.filter((direction) => direction !== player.direction),
    ];
    const safeDirections = orderedDirections.filter((direction) => {
      const destination = this._getNextPosition(player.position, direction);
      return destination.x >= wallThickness
        && destination.x < output.width - wallThickness
        && destination.y >= wallThickness
        && destination.y < output.height - wallThickness
        && !occupiedPositionKeys.has(`${destination.x},${destination.y}`);
    });
    if (safeDirections.length === 0 || output.beans.length === 0) {
      return safeDirections[0] ?? player.direction;
    }

    let bestDirection = safeDirections[0];
    let bestDistance = this._getNearestBeanDistance(
      player.position,
      bestDirection,
      output.beans
    );
    for (const direction of safeDirections.slice(1)) {
      const distance = this._getNearestBeanDistance(
        player.position,
        direction,
        output.beans
      );
      if (distance < bestDistance) {
        bestDirection = direction;
        bestDistance = distance;
      }
    }
    return bestDirection;
  }

  /**
   * 计算指定方向的相邻格坐标。
   * @param {import("./dataStructures/gridPosition.js").GridPosition} position 玩家当前坐标。
   * @param {number} direction SnakeDirection 中定义的方向值。
   * @returns {{x: number, y: number}} 目标坐标。
   */
  _getNextPosition(position, direction) {
    switch (direction) {
      case SnakeDirection.up:
        return { x: position.x, y: position.y + 1 };
      case SnakeDirection.right:
        return { x: position.x + 1, y: position.y };
      case SnakeDirection.down:
        return { x: position.x, y: position.y - 1 };
      case SnakeDirection.left:
        return { x: position.x - 1, y: position.y };
      default:
        throw new RangeError("玩家快照包含无效移动方向。");
    }
  }

  /**
   * 计算沿指定方向移动后到最近豆子的曼哈顿距离。
   * @param {import("./dataStructures/gridPosition.js").GridPosition} position 玩家当前坐标。
   * @param {number} direction SnakeDirection 中定义的方向值。
   * @param {Array<import("./dataStructures/gridPosition.js").GridPosition>} beans 当前豆子位置。
   * @returns {number} 到最近豆子的距离。
   */
  _getNearestBeanDistance(position, direction, beans) {
    const destination = this._getNextPosition(position, direction);
    return beans.reduce(
      (nearest, bean) => Math.min(
        nearest,
        Math.abs(destination.x - bean.x) + Math.abs(destination.y - bean.y)
      ),
      Number.POSITIVE_INFINITY
    );
  }
}
