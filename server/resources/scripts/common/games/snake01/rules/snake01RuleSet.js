"use strict";

import { SnakeRuleSet } from "./snakeRuleSet.js";
import { SnakeEliminationReason } from "../dataStructures/snakeEliminationReason.js";
import { SnakeMoveResolution } from "./snakeMoveResolution.js";
import { SnakeTurnRuleResolution } from "./snakeTurnRuleResolution.js";

const wallThickness = 1;
const headSegmentCount = 1;

/**
 * 实现 Snake01 当前版本的墙体、身体和同格碰撞规则。
 */
export class Snake01RuleSet extends SnakeRuleSet {
  resolveTurn(context) {
    const resolutions = context.moves.map(
      (move) => new SnakeMoveResolution(move.playerId)
    );
    this._markWallEliminations(context, resolutions);
    this._resolveHeadCollisions(context.moves, resolutions);
    this._markBodyEliminations(context, resolutions);
    return new SnakeTurnRuleResolution(resolutions);
  }

  _markWallEliminations(context, resolutions) {
    for (let moveIndex = 0; moveIndex < context.moves.length; moveIndex += 1) {
      const move = context.moves[moveIndex];
      const resolution = resolutions[moveIndex];
      if (!this._isPlayableCell(move.toPosition, context.width, context.height)) {
        resolution.isEliminated = true;
        resolution.eliminationReason = SnakeEliminationReason.wallCollision;
      }
    }
  }

  _markBodyEliminations(context, resolutions) {
    const movesByPlayerId = new Map(
      context.moves.map((move, index) => [move.playerId, { move, resolution: resolutions[index] }])
    );
    const beanPositions = context.beans ?? [];
    const bodiesByPlayerId = new Map();

    for (const owner of context.players) {
      const ownerMove = movesByPlayerId.get(owner.playerId);
      if (ownerMove === undefined || ownerMove.resolution.isEliminated) {
        continue;
      }

      const nextSegments = [...owner.segments, ownerMove.move.toPosition];
      const ateBean = beanPositions.some((bean) => bean.equals(ownerMove.move.toPosition));
      if (!ateBean) {
        nextSegments.shift();
      }
      bodiesByPlayerId.set(owner.playerId, nextSegments.slice(0, -headSegmentCount));
    }

    for (let moveIndex = 0; moveIndex < context.moves.length; moveIndex += 1) {
      const move = context.moves[moveIndex];
      const resolution = resolutions[moveIndex];
      if (resolution.isEliminated) {
        continue;
      }

      for (const [ownerPlayerId, body] of bodiesByPlayerId) {
        for (const segment of body) {
          if (segment.equals(move.toPosition)) {
            resolution.isEliminated = true;
            resolution.isEliminatedByBodyCollision = true;
            resolution.eliminationReason = SnakeEliminationReason.bodyCollision;
            if (ownerPlayerId !== move.playerId) {
              this._addUnique(resolution.killerPlayerIds, ownerPlayerId);
            }
          }
        }
      }
    }
  }

  _resolveHeadCollisions(moves, resolutions) {
    for (let firstIndex = 0; firstIndex < moves.length; firstIndex += 1) {
      if (resolutions[firstIndex].isEliminated) {
        continue;
      }

      const collidingIndexes = [];
      for (let candidateIndex = firstIndex; candidateIndex < moves.length; candidateIndex += 1) {
        if (!resolutions[candidateIndex].isEliminated
          && moves[candidateIndex].toPosition.equals(moves[firstIndex].toPosition)) {
          collidingIndexes.push(candidateIndex);
        }
      }

      if (collidingIndexes.length < 2) {
        continue;
      }

      const longestIndex = this._findLongestMove(moves, collidingIndexes);
      for (const candidateIndex of collidingIndexes) {
        if (longestIndex < 0 || candidateIndex !== longestIndex) {
          resolutions[candidateIndex].isEliminated = true;
          resolutions[candidateIndex].eliminationReason = SnakeEliminationReason.headCollision;
          if (longestIndex >= 0) {
            this._addUnique(
              resolutions[candidateIndex].killerPlayerIds,
              moves[longestIndex].playerId
            );
          }
        }
      }
    }
  }

  _findLongestMove(moves, collidingIndexes) {
    let longestIndex = collidingIndexes[0];
    let longestLength = moves[longestIndex].length;
    let tiedForLongest = false;
    for (let index = 1; index < collidingIndexes.length; index += 1) {
      const candidateIndex = collidingIndexes[index];
      const candidateLength = moves[candidateIndex].length;
      if (candidateLength > longestLength) {
        longestIndex = candidateIndex;
        longestLength = candidateLength;
        tiedForLongest = false;
      } else if (candidateLength === longestLength) {
        tiedForLongest = true;
      }
    }

    return tiedForLongest ? -1 : longestIndex;
  }

  _isPlayableCell(position, width, height) {
    return position.x >= wallThickness
      && position.x < width - wallThickness
      && position.y >= wallThickness
      && position.y < height - wallThickness;
  }

  _addUnique(values, value) {
    if (!values.includes(value)) {
      values.push(value);
    }
  }
}
