"use strict";

/**
 * 提供规则判定所需的棋盘、存活玩家快照及本回合移动。
 */
export class SnakeTurnRuleContext {
  constructor(width, height, players, moves, beans = []) {
    this.width = width;
    this.height = height;
    this.players = players;
    this.moves = moves;
    this.beans = beans;
  }
}
