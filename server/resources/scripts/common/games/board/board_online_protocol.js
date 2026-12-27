/** 棋馆联机协议。对局请求同时校验房间、局号和裁判版本。 */
export const BOARD_SOCKET_PATH = "/api/board/rooms";
export const BOARD_REQUEST = Object.freeze({
  Create: "create", Join: "join", Watch: "watch", Configure: "configure", Start: "start", Leave: "leave", Close: "close",
  Move: "move", Resign: "resign", Rematch: "rematch", Export: "export",
});
export const BOARD_EVENT = Object.freeze({
  Lobby: "lobby", Room: "room", State: "state", Replay: "replay", Error: "error", Left: "left", Ended: "ended",
});
export const BOARD_PHASE = Object.freeze({ Waiting: "waiting", Playing: "playing", Finished: "finished" });
