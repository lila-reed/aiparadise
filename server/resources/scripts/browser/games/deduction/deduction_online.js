import { DEDUCTION_EVENT, DEDUCTION_REQUEST, DEDUCTION_SOCKET_PATH } from "../../../common/games/deduction/deduction_online_protocol.js";
import { button, byId, element } from "./deduction_dom.js";
import { MODES } from "./deduction_page_config.js";
import { LOGIN_PAGE_PATH } from "../../auth/session.js";
import { openAuthDialog } from "../../auth/auth_dialog.js";
import { GameRoomInvite } from "../game_room_invite.js";

const RECONNECT_DELAY_MS = 2000;

/** 管理同源大厅连接及房间事件。 */
export class DeductionOnline {
  /** 服务端确认的当前房间。 */
  room = null;
  /** 登录后按需取得的公开 AI 用户列表。 */
  aiUsers = [];
  /** 房主可选择的语音识别连接，不含凭据。 */
  asrEntries = [];

  /** 未启用 AI 插件的宿主保留纯真人房间。 */
  get aiEnabled() { return Boolean(this.#lobby?.aiEnabled); }
  /** 当前页面使用的连接。 */
  #socket = null;
  /** 长连接失败后的重连计时器。 */
  #retry = null;
  /** 最近收到的公开大厅索引。 */
  #lobby = null;
  /** 页面交互回调。 */
  #callbacks;
  /** 在页面完成登录后处理推理圆桌邀请。 */
  #invite = new GameRoomInvite((roomId, watching) => {
    const room = this.#lobby.rooms.find(item => item.id === roomId);
    const watch = watching || (room && !room.canResume && (room.playing || room.players >= room.capacity));
    this.send(watch ? DEDUCTION_REQUEST.Watch : DEDUCTION_REQUEST.Join, { roomId });
  });

  /** @param {object} callbacks 页面接收房间、对局和错误的回调。 */
  constructor(callbacks) {
    this.#callbacks = callbacks;
    byId("create-deduction-room").addEventListener("click", () => this.send(DEDUCTION_REQUEST.Create, { settings: callbacks.settings() }));
    byId("create-watching").addEventListener("click", () => this.send(DEDUCTION_REQUEST.Create, { settings: callbacks.settings(), spectator: true }));
    byId("switch-seat").addEventListener("click", () => this.send(this.room.spectator ? DEDUCTION_REQUEST.Join : DEDUCTION_REQUEST.Watch));
    byId("refresh-ai-users").addEventListener("click", () => this.send(DEDUCTION_REQUEST.AIUsers));
    byId("leave-deduction-room").addEventListener("click", () => this.send(DEDUCTION_REQUEST.Leave));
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

  /** 打开同源长连接，浏览器自动附带登录 Cookie。 */
  connect() {
    if (this.#socket) return;
    const url = new URL(DEDUCTION_SOCKET_PATH, location.href);
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    this.#socket = socket;
    socket.addEventListener("message", ({ data }) => {
      if (this.#socket !== socket) return;
      try { this.#receive(JSON.parse(data)); } catch (error) { this.#callbacks.error(error); }
    });
    socket.addEventListener("close", ({ code }) => {
      if (this.#socket !== socket) return;
      this.#socket = null;
      this.#disconnect(code);
      this.#retry = setTimeout(() => this.connect(), RECONNECT_DELAY_MS);
    });
  }

  /** 用浏览器当前的登录会话重新连接。 */
  refreshAuthentication() {
    clearTimeout(this.#retry);
    const socket = this.#socket;
    this.#socket = null;
    socket?.close();
    this.#disconnect();
    this.connect();
  }

  /** 发送大厅或房间请求，座位始终由服务端认定。 */
  send(type, data = {}) {
    if (this.#socket?.readyState !== WebSocket.OPEN) {
      this.#callbacks.error("联机连接已断开。");
      return;
    }
    if (type === DEDUCTION_REQUEST.Leave) this.#invite.requestLeave();
    this.#socket.send(JSON.stringify({ roomId: this.room?.id, ...data, type }));
  }

  /** 断线时暂时清空视图，重连后恢复当前房间。 */
  #disconnect(code) {
    this.#lobby = null;
    this.aiUsers = [];
    this.asrEntries = [];
    const previous = this.room;
    this.room = null;
    const message = this.#invite.disconnect(code);
    if (previous) this.#callbacks.left({ message });
    else if (message) this.#callbacks.error(message);
    this.#callbacks.aiUsers();
    this.#render();
  }

  /** 应用服务端事件，忽略已离开的房间和过期对局帧。 */
  #receive(message) {
    switch (message.type) {
      case DEDUCTION_EVENT.Lobby:
        if (message.aiEnabled && !this.aiEnabled) this.send(DEDUCTION_REQUEST.AIUsers);
        this.#lobby = message;
        this.#render();
        this.#invite.receiveLobby(message.authenticated);
        break;
      case DEDUCTION_EVENT.AIUsers:
        this.aiUsers = message.users;
        this.asrEntries = message.asrEntries ?? [];
        this.#callbacks.aiUsers();
        break;
      case DEDUCTION_EVENT.Room: {
        const previous = this.room;
        this.room = message;
        this.#invite.enterRoom(message.id, message.hostName, message.spectator);
        this.#callbacks.room(message, previous);
        this.#render();
        break;
      }
      case DEDUCTION_EVENT.State:
      case DEDUCTION_EVENT.Voice:
      case DEDUCTION_EVENT.Replay:
        if (this.room?.id === message.roomId && this.room.matchId === message.matchId) {
          if (message.type === DEDUCTION_EVENT.State) this.#callbacks.state(message);
          else if (message.type === DEDUCTION_EVENT.Voice) this.#callbacks.voice(message);
          else this.#callbacks.replay(message.dataset);
        }
        break;
      case DEDUCTION_EVENT.Left:
      case DEDUCTION_EVENT.Ended:
        if (this.room?.id !== message.roomId) break;
        this.room = null;
        this.#invite.leaveRoom();
        this.#callbacks.left(message);
        this.#render();
        break;
      case DEDUCTION_EVENT.Error:
        if (!this.#invite.receiveError(message.message)) this.#callbacks.error(message.message);
        break;
    }
  }

  /** 渲染房间列表、加入入口与当前成员状态。 */
  #render() {
    const lobby = this.#lobby;
    const status = byId("deduction-lobby-status");
    for (const id of ["create-deduction-room", "create-watching"]) {
      byId(id).disabled = !lobby?.authenticated || this.room !== null;
      byId(id).hidden = Boolean(this.room);
    }
    const toggle = byId("switch-seat");
    toggle.hidden = !this.room || Boolean(this.room.matchId);
    toggle.textContent = this.room?.spectator ? "加入玩家席" : "转为观战";
    toggle.disabled = Boolean(this.room?.spectator && this.room.seats.every(seat => seat.name));
    byId("leave-deduction-room").hidden = this.room === null;
    status.replaceChildren();
    if (this.room) {
      const { seats, host, matchId, finished } = this.room;
      const aiCount = seats.filter(seat => seat.ai).length;
      const occupancy = `${seats.filter(({ online }) => online).length} / ${seats.length} 席就绪${aiCount ? `（含 ${aiCount} 位 AI）` : ""}`;
      const role = this.room.spectator ? "观战席" : `${seats.findIndex(seat => seat.id === this.room.seat) + 1} 号座`;
      status.textContent = `${host ? "你是房主" : `房主 ${this.room.hostName}`} · ${role} · ${occupancy} · ${this.room.spectators} 人观战 · ${finished ? "已结束" : matchId ? "进行中" : "等待开局"}`;
    } else if (!lobby) status.textContent = "正在连接大厅…";
    else if (!lobby.authenticated) {
      const login = element("a", "", "登录");
      login.href = LOGIN_PAGE_PATH;
      login.addEventListener("click", event => {
        event.preventDefault();
        void openAuthDialog({ required: true });
      });
      status.append("请先", login, "后创建或加入房间。");
    } else status.textContent = lobby.rooms.length ? "选择空闲房间加入。" : "暂无房间。";

    const entries = (lobby?.rooms ?? []).map((room) => {
      const row = element("li", "deduction-room-row");
      const details = element("div", "deduction-room-details");
      const state = room.finished ? "已结束" : room.playing ? "进行中" : "等待开局";
      const detail = `${room.hostName} · ${state} · ${room.onlinePlayers} 人在线${room.aiCount ? ` + ${room.aiCount} AI` : ""} · ${room.players}/${room.capacity} 席`;
      details.append(element("strong", "", MODES[room.mode].title), element("span", "muted", detail + ` · ${room.spectators} 人观战`));
      const current = this.room?.id === room.id;
      const join = button(current ? "已加入" : room.resumeSpectator ? "返回观战席" : room.canResume ? "重新进入" : "加入",
        () => this.send(DEDUCTION_REQUEST.Join, { roomId: room.id }), "button button-small");
      join.disabled = !lobby.authenticated || this.room !== null || (!room.canResume && (room.playing || room.players >= room.capacity));
      row.append(details, join);
      if (lobby.authenticated && !this.room && (!room.canResume || (!room.playing && !room.resumeSpectator))) {
        row.append(button("观战", () => this.send(DEDUCTION_REQUEST.Watch, { roomId: room.id }), "button button-small"));
      }
      return row;
    });
    byId("deduction-room-list").replaceChildren(...entries);
  }
}
