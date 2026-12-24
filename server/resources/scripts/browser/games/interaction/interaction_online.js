import {
  INTERACTION_EVENT, INTERACTION_REQUEST,
  INTERACTION_SOCKET_PATH,
} from "../../../common/games/interaction/interaction_online_protocol.js";
import { GameRoomInvite } from "../game_room_invite.js";

const RECONNECT_DELAY_MS = 2000;

/** 封装同源 WebSocket 联机通信，只负责连接维护、收发消息与事件分发。 */
export class InteractionOnline {
  /** 当前已加入的联机房间信息（由服务端确认下发）。 */
  room = null;
  /** 最新收到的大厅状态及公开房间列表。 */
  lobby = null;
  /** 当前连接可选的 AI 账号公开资料。 */
  aiUsers = [];
  /** 仅含名称、模型和编号的语音识别连接。 */
  asrEntries = [];
  /** 当前连接和重连计时器。 */
  #socket = null;
  #retry = null;
  /** @type {Set<(event: object) => void>} 订阅服务端事件的输出监听者。 */
  #listeners = new Set();
  /** 在页面完成登录后处理互动派对邀请。 */
  #invite = new GameRoomInvite((roomId, watching) => {
    const room = this.lobby.rooms.find(item => item.id === roomId);
    const watch = watching || (room && !room.canResume && !room.openSeats.length);
    this.send(watch ? INTERACTION_REQUEST.Watch : INTERACTION_REQUEST.Join, { roomId });
  });

  constructor() {
    window.addEventListener("pagehide", () => {
      clearTimeout(this.#retry);
      const socket = this.#socket;
      this.#socket = null;
      socket?.close();
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) {
      this.refreshAuthentication();
      }
    });
  }

  /** 注册服务端消息接收方（Output 模块）。 */
  subscribe(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** 建立同源 WebSocket 长连接，由浏览器自动携带登录 Cookie。 */
  connect() {
    if (this.#socket) return;
    const url = new URL(INTERACTION_SOCKET_PATH, location.href);
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    this.#socket = socket;
    socket.addEventListener("message", ({ data }) => {
      if (this.#socket === socket) {
        this.#receive(JSON.parse(data));
      }
    });
    socket.addEventListener("close", ({ code }) => {
      if (this.#socket !== socket) return;
      this.#socket = null;
      this.#handleDisconnect(code);
      this.#retry = setTimeout(() => this.connect(), RECONNECT_DELAY_MS);
    });
  }

  /** 用浏览器当前的登录会话重新连接。 */
  refreshAuthentication() {
    clearTimeout(this.#retry);
    const socket = this.#socket;
    this.#socket = null;
    socket?.close();
    this.#handleDisconnect();
    this.connect();
  }

  /** 将玩家操作发送至后端 WebSocket 服务。 */
  send(type, data = {}) {
    if (this.#socket?.readyState !== WebSocket.OPEN) {
      throw new Error("联机连接已断开，正在重连。");
    }
    if (type === INTERACTION_REQUEST.Leave) this.#invite.requestLeave();
    this.#socket.send(JSON.stringify({ roomId: this.room?.id, ...data, type }));
  }

  /** 触发断线后的房间清理通知。 */
  #handleDisconnect(code) {
    this.lobby = null;
    this.aiUsers = [];
    this.asrEntries = [];
    const previousRoom = this.room;
    this.room = null;
    this.#emit({
      type: "disconnected",
      previousRoom,
      message: this.#invite.disconnect(code),
    });
  }

  /** 按服务端事件更新本地房间引用并通知输出模块。 */
  #receive(message) {
    switch (message.type) {
      case INTERACTION_EVENT.Lobby:
        if (message.aiEnabled && !this.lobby?.aiEnabled) this.send(INTERACTION_REQUEST.AIUsers);
        if (!message.aiEnabled) {
          this.aiUsers = [];
          this.asrEntries = [];
        }
        this.lobby = message;
        this.#invite.receiveLobby(message.authenticated);
        break;
      case INTERACTION_EVENT.AIUsers:
        this.aiUsers = message.users;
        this.asrEntries = message.asrEntries ?? [];
        break;
      case INTERACTION_EVENT.Room:
        this.room = message;
        this.#invite.enterRoom(message.id, message.hostName, message.spectator);
        break;
      case INTERACTION_EVENT.Left:
      case INTERACTION_EVENT.Ended:
        if (message.roomId !== this.room?.id) return;
        this.room = null;
        this.#invite.leaveRoom();
        break;
      case INTERACTION_EVENT.State:
      case INTERACTION_EVENT.Voice:
        if (message.roomId !== this.room?.id || message.matchId !== this.room.matchId) return;
        break;
      case INTERACTION_EVENT.Error:
        if (this.#invite.receiveError(message.message)) return;
        break;
      default:
        break;
    }
    this.#emit(message);
  }

  /** 广播服务端或连接事件给监听者。 */
  #emit(event) {
    for (const listener of this.#listeners) {
      listener(event);
    }
  }
}

