/** 同源互动社交游戏房间的 WebSocket 入口。 */
export const INTERACTION_SOCKET_PATH = "/api/interaction/rooms";

/** 前后端共用的互动社交玩法标识。 */
export const INTERACTION_MODE = Object.freeze({
  Undercover: "undercover",
  Hedbanz: "hedbanz",
});

/** 联机座位控制方式。 */
export const INTERACTION_SEAT_TYPE = Object.freeze({
  Human: "human",
  Bot: "bot",
  AI: "ai",
});

/** 支持的房间人数参考上限及 Bot 响应延时选项。 */
export const INTERACTION_MAX_ROOM_PLAYERS = 24;
export const INTERACTION_BOT_DELAYS = Object.freeze([0, 200, 450, 1000, 2000]);
export const INTERACTION_DEFAULT_BOT_DELAY = 450;

/** 浏览器向大厅或当前房间发送的消息类型。 */
export const INTERACTION_REQUEST = Object.freeze({
  AIUsers: "ai_users",
  Create: "create",
  Join: "join",
  Watch: "watch",
  Leave: "leave",
  Configure: "configure",
  Start: "start",
  Restart: "restart",
  ReturnSetup: "return_setup",
  Move: "move",
  Voice: "voice",
  ReplayVoice: "replay_voice",
  Export: "export",
});

/** 服务器发往大厅或单个座位的消息类型。 */
export const INTERACTION_EVENT = Object.freeze({
  AIUsers: "ai_users",
  Lobby: "lobby",
  Room: "room",
  State: "state",
  Voice: "voice",
  Left: "left",
  Ended: "ended",
  Error: "error",
  Replay: "replay",
});

