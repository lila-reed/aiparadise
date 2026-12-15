/** 同源扑克房间的 WebSocket 入口。 */
export const POKER_SOCKET_PATH = "/api/poker/rooms";

/** 前后端共用的玩法标识与引擎座序。 */
export const MODE = Object.freeze({ Hearts: "hearts", Landload: "landload", Huolong: "huolong" });
export const POKER_POSITIONS = Object.freeze({
  [MODE.Hearts]: Object.freeze(["south", "west", "north", "east"]),
  [MODE.Landload]: Object.freeze(["south", "east", "west"]),
  [MODE.Huolong]: Object.freeze(["south", "east", "north", "west"]),
});
/** 联机座位配置。 */
export const SEAT_TYPE = Object.freeze({ Human: "human", Bot: "bot" });
export const RANDOM_BIDDER = "random";
export const POKER_BOT_DELAYS = Object.freeze([0, 200, 450, 1000, 2000]);
export const POKER_DEFAULT_BOT_DELAY = 450;

/** 浏览器向大厅或当前座位发送的消息类型。 */
export const POKER_REQUEST = Object.freeze({
  Create: "create", Join: "join", Leave: "leave", Configure: "configure", Start: "start",
  Move: "move", Autoplay: "autoplay", Export: "export",
});

/** 服务器发往大厅或单个座位的消息类型。 */
export const POKER_EVENT = Object.freeze({
  Lobby: "lobby", Room: "room", State: "state", Left: "left", Ended: "ended", Error: "error", Replay: "replay",
});

/** 房间命令与浏览器的座位决策端口共用的操作名。 */
export const POKER_MOVE = Object.freeze({
  SubmitPass: "submitPass", PlayCard: "playCard", SubmitBid: "submitBid", PlayCards: "playCards",
  DeclareTrump: "declareTrump", SkipDeclaration: "skip-declaration", ReturnBottom: "returnBottomCards",
  PlantJokers: "plantJokers", TakeBottom: "takeBottomCards", NextRound: "next-round", Redeal: "redeal",
});
