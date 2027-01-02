"use strict";

/**
 * 保存回放初始化所需的玩家信息。
 */
export class SnakeReplayPlayerDefinition {
  constructor() {
    this.playerId = "";
    /** 登录用户名，空字符串表示系统 Bot。 */
    this.username = undefined;
    /** 对局录制时的昵称，账号不可查询时用于显示。 */
    this.nickname = undefined;
    this.initialX = 0;
    this.initialY = 0;
    this.initialDirection = 0;
  }

  static fromObject(value) {
    const player = new SnakeReplayPlayerDefinition();
    player.playerId = value.playerId;
    player.username = value.username;
    player.nickname = value.nickname;
    if (value.teamId !== undefined) player.teamId = value.teamId;
    player.initialX = value.initialX;
    player.initialY = value.initialY;
    player.initialDirection = value.initialDirection;
    return player;
  }
}
