/** 同源推理房间的长连接入口。 */
export const DEDUCTION_SOCKET_PATH = "/api/deduction/rooms";

/** 客户端的房间和对局操作。 */
export const DEDUCTION_REQUEST = Object.freeze({
  Watch: "watch",
  Voice: "voice", ReplayVoice: "replay_voice",
  AIUsers: "ai_users",
  Create: "create", Join: "join", Leave: "leave", Configure: "configure", Start: "start", Move: "move", Export: "export",
});

/** 服务端向大厅或指定房间成员发送的事件。 */
export const DEDUCTION_EVENT = Object.freeze({
  Voice: "voice",
  AIUsers: "ai_users",
  Lobby: "lobby", Room: "room", State: "state", Left: "left", Ended: "ended", Replay: "replay", Error: "error",
});

/** 联机设置与回放共用的玩法标识。 */
export const DEDUCTION_MODE = Object.freeze({ Werewolf: "werewolf", Avalon: "avalon" });

/**
 * @param {number} count 总座位数。
 * @returns {string[]} 从首座开始的有序座位标识。
 */
export function deductionPlayerIds(count) {
  return Array.from({ length: count }, (_, index) => `player-${index + 1}`);
}
