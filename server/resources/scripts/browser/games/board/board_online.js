import { BOARD_SOCKET_PATH, BOARD_PHASE as Phase, BOARD_EVENT as Event, BOARD_REQUEST as Request } from "../../../common/games/board/board_online_protocol.js";
import { GameRoomInvite } from "../game_room_invite.js";

const RETRY_MS = 2200;

/** 独立维护大厅、房间与权威局面。分享链接和账号接管沿用游戏大厅协议。 */
export class BoardOnline {
  lobby = null;
  room = null;
  snapshot = null;
  pending = false;
  #handlers;
  #socket;
  #timer;
  #invite = new GameRoomInvite((roomId, spectator) => {
    const entry = this.lobby.rooms.find(item => item.id === roomId);
    const full = entry && !entry.canResume && (entry.players === entry.capacity || entry.matchId || entry.phase !== Phase.Waiting);
    this.send(Request.Join, { roomId, spectator: entry?.canResume ? entry.resumeSpectator : !!(spectator || full) });
  });

  constructor(handlers) {
    this.#handlers = handlers;
    window.addEventListener("pagehide", () => this.#close());
    window.addEventListener("pageshow", e => { if (e.persisted) this.connect(); });
  }

  /** 每次登录更新都建立新的同源连接，请求自带最新的会话 Cookie。 */
  connect() {
    this.#close();
    const url = new URL(BOARD_SOCKET_PATH, location.href);
    if (!["http:", "https:"].includes(url.protocol)) return;
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = this.#socket = new WebSocket(url);
    socket.onmessage = event => {
      if (socket !== this.#socket) return;
      try { this.#receive(JSON.parse(event.data)); }
      catch (error) { this.#handlers.error(error); }
    };
    socket.onclose = ({ code }) => {
      if (socket !== this.#socket) return;
      this.#close(code);
      this.#timer = setTimeout(() => this.connect(), RETRY_MS);
    };
  }

  #close(code) {
    clearTimeout(this.#timer);
    const old = this.#socket;
    this.#socket = null;
    old?.close();
    this.lobby = null;
    if (old) {
      const message = this.#invite.disconnect(code);
      if (message && code) this.#handlers.error(message);
    }
    this.#reset();
  }

  #reset() {
    const joined = !!this.room;
    this.room = this.snapshot = null;
    this.pending = false;
    if (joined) this.#handlers.left();
    this.#handlers.lobby();
  }

  /** @returns {boolean} 是否已提交给当前连接。 */
  send(type, fields = {}) {
    if (this.#socket?.readyState !== WebSocket.OPEN) {
      this.#handlers.error("尚未连接到联机大厅。");
      return false;
    }
    if (type === Request.Leave || type === Request.Close) this.#invite.requestLeave();
    this.#socket.send(JSON.stringify({ type, roomId: this.room?.id, matchId: this.room?.matchId, ...fields }));
    return true;
  }

  /** 在服务器返回新版本或拒绝请求前不接受重复点击。 */
  act(type, decision) {
    if (this.pending || !this.snapshot) return;
    this.pending = this.send(type, { revision: this.snapshot.revision, decision });
    this.#handlers.change();
  }

  #receive(message) {
    switch (message.type) {
      case Event.Lobby:
        this.lobby = message;
        this.#invite.receiveLobby(message.authenticated);
        this.#handlers.lobby();
        return;
      case Event.Room: {
        const prior = this.room;
        this.room = message.room;
        this.#invite.enterRoom(this.room.id, this.room.host, this.room.seat === null);
        if (prior?.id !== this.room.id || prior.matchId !== this.room.matchId || prior.seat !== this.room.seat
          || ["variant", "playerCount", "forbidden", "warnThree", "warnFour"].some(key => prior[key] !== this.room[key])) {
          this.snapshot = null;
          this.pending = false;
          this.#handlers.joined(this.room);
        }
        break;
      }
      case Event.State:
        if (message.roomId !== this.room?.id || message.matchId !== this.room.matchId
          || message.revision < (this.snapshot?.revision ?? 0)) return;
        this.snapshot = message;
        this.pending = false;
        this.#handlers.change(message.revision > 0);
        return;
      case Event.Left:
      case Event.Ended:
        if (message.roomId !== this.room?.id) return;
        this.#invite.leaveRoom();
        this.#reset();
        if (message.message) this.#handlers.error(message.message);
        return;
      case Event.Error:
        this.pending = false;
        if (!this.#invite.receiveError(message.message)) this.#handlers.error(message.message);
        break;
      case Event.Replay:
        if (message.roomId === this.room?.id && message.matchId === this.room.matchId) this.#handlers.replay(message.dataset);
        return;
      default: return;
    }
    this.#handlers.change();
  }
}
