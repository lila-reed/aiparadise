import {
  MAHJONG_EVENT as Event, MAHJONG_REQUEST as Request, MAHJONG_SOCKET_PATH,
} from "../../../common/games/mahjong/mahjong_online_protocol.js";
import { GameRoomInvite } from "../game_room_invite.js";

const RECONNECT_DELAY_MS = 2200;

/** 管理同源连接和服务端承认的房间、对局快照。 */
export class MahjongOnline {
  room = null;
  lobby = null;
  snapshot = null;
  pending = false;
  #socket = null;
  #retry = null;
  #callbacks;
  /** 处理麻将的邀请入房与分享状态。 */
  #invite = new GameRoomInvite(roomId => this.send(Request.Join, { roomId }));

  /** 页面只接收当前房间的状态和回放。 */
  constructor(callbacks) {
    this.#callbacks = callbacks;
    window.addEventListener("pagehide", () => {
      clearTimeout(this.#retry);
      const socket = this.#socket;
      this.#socket = null;
      socket?.close();
    });
    window.addEventListener("pageshow", event => {
      if (!event.persisted) return;
      this.#clear();
      this.connect();
    });
  }

  /** 创建连接，登录 Cookie 随同源请求传输。 */
  connect() {
    if (this.#socket) return;
    const url = new URL(MAHJONG_SOCKET_PATH, location.href);
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    this.#socket = socket;
    socket.addEventListener("message", event => {
      if (socket !== this.#socket) return;
      try {
        this.#receive(JSON.parse(event.data));
      } catch (error) {
        this.#callbacks.error(error);
      }
    });
    socket.addEventListener("close", ({ code }) => {
      if (socket !== this.#socket) return;
      this.#socket = null;
      this.#clear(code);
      this.#retry = setTimeout(() => this.connect(), RECONNECT_DELAY_MS);
    });
  }

  /** 新登录的 Cookie 需要通过新连接发送给房间服务。 */
  refreshAuthentication() {
    clearTimeout(this.#retry);
    const socket = this.#socket;
    this.#socket = null;
    socket?.close();
    this.#clear();
    this.connect();
  }

  /** @returns {boolean} WebSocket 连接当前是否可发送请求。 */
  get connected() {
    return this.#socket?.readyState === WebSocket.OPEN;
  }

  /** 页面提交请求，离开房间前自动带上该房间 ID。 */
  send(type, payload = {}) {
    if (!this.connected) throw new Error("联机连接已断开。");
    if (type === Request.Leave) this.#invite.requestLeave();
    this.#socket.send(JSON.stringify({ type, roomId: this.room?.id, ...payload }));
  }

  /** 防止同一帧多次提交同一个裁判请求。 */
  move(type, decision) {
    if (!this.snapshot || this.pending) return;
    const { matchId, revision, state } = this.snapshot;
    this.send(type, { matchId, revision: revision ?? state.actionCount, decision });
    this.pending = true;
    this.#callbacks.change();
  }

  /** 清除断线时的房间和公开大厅列表。 */
  #clear(code) {
    this.room = null;
    const message = this.#invite.disconnect(code);
    if (message) this.#callbacks.error(message);
    this.lobby = null;
    this.snapshot = null;
    this.pending = false;
    this.#callbacks.change();
  }

  /** 验证房间和对局身份，避免迟到的消息覆盖当前牌桌。 */
  #receive(message) {
    switch (message.type) {
      case Event.Lobby:
        this.lobby = message;
        this.#invite.receiveLobby(message.authenticated);
        break;
      case Event.Room: {
        const prior = this.room;
        this.room = message.room;
        this.#invite.enterRoom(this.room.id, this.room.host);
        if (prior?.id !== this.room.id || prior?.matchId !== this.room.matchId) {
          this.snapshot = null;
          this.pending = false;
        }
        if (prior?.id !== this.room.id) this.#callbacks.joined(this.room);
        break;
      }
      case Event.State:
        if (this.room?.id !== message.roomId || this.room.matchId !== message.matchId) return;
        this.snapshot = message;
        this.pending = false;
        break;
      case Event.Replay:
        if (this.room?.id === message.roomId) this.#callbacks.replay(message.dataset);
        return;
      case Event.Left:
      case Event.Ended:
        if (message.roomId && message.roomId !== this.room?.id) return;
        this.room = null;
        this.#invite.leaveRoom();
        this.snapshot = null;
        this.pending = false;
        if (message.type === Event.Ended && message.message) this.#callbacks.error(message.message);
        break;
      case Event.Error:
        this.pending = false;
        if (!this.#invite.receiveError(message.message)) this.#callbacks.error(message.message);
        break;
      default:
        return;
    }
    this.#callbacks.change();
  }
}
