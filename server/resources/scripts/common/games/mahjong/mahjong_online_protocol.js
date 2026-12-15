/** 同源麻将房间联机协议。 */
export const MAHJONG_SOCKET_PATH = "/api/mahjong/rooms";
export const MAHJONG_REQUEST = Object.freeze({
  Create: "create", Join: "join", Leave: "leave", Start: "start", NextRound: "nextRound",
  Move: "move", Export: "export",
});
export const MAHJONG_EVENT = Object.freeze({
  Lobby: "lobby", Room: "room", State: "state", Replay: "replay", Error: "error", Left: "left", Ended: "ended",
});
export const MAHJONG_ROOM_PHASE = Object.freeze({ Waiting: "waiting", Playing: "playing", RoundEnded: "roundEnded", Finished: "finished" });
export const MAHJONG_SEAT_COUNT = 4;
