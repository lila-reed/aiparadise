import {
  POKER_EVENT, POKER_REQUEST, POKER_SOCKET_PATH,
} from "../../../common/games/poker/poker_online_protocol.js";
import { MODES, SEAT_NAMES } from "./poker_page_config.js";
import { openAuthDialog } from "../../auth/auth_dialog.js";
import { GameRoomInvite } from "../game_room_invite.js";

const RECONNECT_DELAY_MS = 2000;

/** 连接联机大厅，将房间和对局事件交给页面。 */
export class PokerOnline {
  /** 当前已经加入的房间，只有服务端确认后才会赋值。 */
  room = null;
  /** 当前页面的连接与重连计时器。 */
  #socket = null;
  #retry = null;
  /** 大厅的公开房间及服务端确认的登录状态。 */
  #lobby = null;
  /** 大厅、房间及对局消息处理函数。 */
  #callbacks;
  /** 扑克邀请由服务端自动分配首个空座。 */
  #invite = new GameRoomInvite(roomId => this.send(POKER_REQUEST.Join, { roomId }));
  /** 左侧大厅的状态、房间及操作元素。 */
  #status = document.getElementById("poker-lobby-status");
  #list = document.getElementById("poker-room-list");
  #create = document.getElementById("create-poker-room");
  #leave = [document.getElementById("leave-poker-room"), document.getElementById("landscape-leave-room")];

  /** @param {object} callbacks 页面接收房间、状态、回放及错误的回调。 */
  constructor(callbacks) {
    this.#callbacks = callbacks;
    this.#create.addEventListener("click", callbacks.create);
    const leaveRoom = () => {
      try { this.send(POKER_REQUEST.Leave); } catch (error) { callbacks.error(error); }
    };
    for (const button of this.#leave) button.addEventListener("click", leaveRoom);
    window.addEventListener("pagehide", () => {
      clearTimeout(this.#retry);
      const socket = this.#socket;
      this.#socket = null;
      socket?.close();
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted) {
        this.#disconnect();
        this.connect();
      }
    });
  }

  /** 打开同源长连接，由浏览器自动带上登录 Cookie。 */
  connect() {
    if (this.#socket) return;
    const url = new URL(POKER_SOCKET_PATH, location.href);
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    this.#socket = socket;
    socket.addEventListener("message", ({ data }) => {
      if (this.#socket === socket) this.#receive(JSON.parse(data));
    });
    socket.addEventListener("close", ({ code }) => {
      if (this.#socket !== socket) return;
      this.#socket = null;
      this.#disconnect(code);
      this.#retry = setTimeout(() => this.connect(), RECONNECT_DELAY_MS);
    });
  }

  /** 用浏览器当前的登录会话重新连接，保留应恢复的房间。 */
  refreshAuthentication() {
    clearTimeout(this.#retry);
    this.#retry = null;
    const socket = this.#socket;
    this.#socket = null;
    this.#disconnect();
    socket?.close();
    this.connect();
  }

  /** 向大厅或当前所在房间发出操作。 */
  send(type, data = {}) {
    if (this.#socket?.readyState !== WebSocket.OPEN) throw new Error("联机连接已断开。");
    if (type === POKER_REQUEST.Leave) this.#invite.requestLeave();
    this.#socket.send(JSON.stringify({ roomId: this.room?.id, ...data, type }));
  }

  /** 断线后暂时清空大厅与房间，保留应恢复的游戏。 */
  #disconnect(code) {
    this.#lobby = null;
    const room = this.room;
    this.room = null;
    const message = this.#invite.disconnect(code);
    if (room) this.#callbacks.left({ message });
    else if (message) this.#callbacks.error(message);
    this.#render();
  }

  /** 按消息类型推进大厅视图或当前服务端牌桌。 */
  #receive(message) {
    switch (message.type) {
      case POKER_EVENT.Lobby:
        this.#lobby = message;
        this.#render();
        this.#invite.receiveLobby(message.authenticated);
        break;
      case POKER_EVENT.Room:
        this.room = message;
        this.#invite.enterRoom(message.id, message.hostName);
        this.#callbacks.room(message);
        this.#render();
        break;
      case POKER_EVENT.State:
        if (message.roomId === this.room?.id && message.matchId === this.room.matchId) this.#callbacks.state(message);
        break;
      case POKER_EVENT.Replay:
        this.#callbacks.replay(message);
        break;
      case POKER_EVENT.Left:
      case POKER_EVENT.Ended:
        if (message.roomId !== this.room?.id) return;
        this.room = null;
        this.#invite.leaveRoom();
        this.#callbacks.left(message);
        this.#render();
        break;
      case POKER_EVENT.Error:
        if (!this.#invite.receiveError(message.message)) this.#callbacks.error(message.message);
        break;
    }
  }

  /** 显示等待房间、正在进行的房间，以及可选的真人席位。 */
  #render() {
    const room = this.room;
    const lobby = this.#lobby;
    this.#create.hidden = Boolean(room);
    this.#create.disabled = !lobby?.authenticated;
    for (const button of this.#leave) button.hidden = !room;
    this.#list.hidden = Boolean(room);
    if (room) {
      const role = room.host ? "房主" : SEAT_NAMES[room.seat];
      this.#status.hidden = false;
      const status = room.finished ? "对局已结束" : room.matchId ? "对局中" : "等待开局";
      const online = room.seats.filter(seat => seat.online).length;
      const occupied = room.seats.filter(seat => seat.occupied).length;
      this.#status.textContent = `${room.hostName}的房间 · ${role} · ${status} · ${online}/${occupied} 在线`;
      return;
    }
    this.#status.textContent = !lobby ? "联机大厅连接中…"
      : !lobby.authenticated ? "登录后可以创建或加入房间。也可以直接点击开始游戏，与机器人对战。"
        : lobby.rooms.length ? "" : "当前没有房间。";
    this.#status.hidden = !this.#status.textContent;
    if (lobby && !lobby.authenticated) {
      const login = document.createElement("button");
      login.className = "button";
      login.type = "button";
      login.textContent = "登录";
      login.addEventListener("click", event => {
        event.preventDefault();
        void openAuthDialog();
      });
      this.#status.replaceChildren(login, "后可以创建或加入房间。也可以直接点击开始游戏，与机器人对战。");
    }
    const previousChoices = new Map([...this.#list.querySelectorAll("select")].map(select => [select.dataset.room, select.value]));
    this.#list.replaceChildren(...(lobby?.rooms ?? []).map(entry => {
      const item = document.createElement("li");
      const label = document.createElement("strong");
      label.textContent = `${entry.hostName}的房间`;
      const detail = document.createElement("span");
      const status = entry.finished ? "对局已结束" : entry.playing ? "对局中" : "等待开局";
      detail.textContent = `${MODES[entry.mode].title} · ${entry.onlinePlayers}/${entry.players} 在线 · ${entry.players}/${entry.humanSeats} 席 · ${status}`;
      item.append(label, detail);
      if (entry.canResume) {
        const resume = document.createElement("button");
        resume.type = "button";
        resume.className = "button";
        resume.textContent = "重新进入";
        resume.addEventListener("click", () => {
          try { this.send(POKER_REQUEST.Join, { roomId: entry.id }); }
          catch (error) { this.#callbacks.error(error); }
        });
        item.append(resume);
      } else if (entry.openSeats.length > 0 && lobby.authenticated) {
        const line = document.createElement("div");
        const seats = document.createElement("select");
        seats.dataset.room = entry.id;
        seats.setAttribute("aria-label", `选择${entry.hostName}房间的座位`);
        seats.append(...entry.openSeats.map(seat => new Option(SEAT_NAMES[seat], seat)));
        if (entry.openSeats.includes(previousChoices.get(entry.id))) seats.value = previousChoices.get(entry.id);
        const join = document.createElement("button");
        join.type = "button";
        join.className = "button";
        join.textContent = "加入";
        join.addEventListener("click", () => {
          try { this.send(POKER_REQUEST.Join, { roomId: entry.id, seat: seats.value }); }
          catch (error) { this.#callbacks.error(error); }
        });
        line.append(seats, join);
        item.append(line);
      }
      return item;
    }));
  }
}
