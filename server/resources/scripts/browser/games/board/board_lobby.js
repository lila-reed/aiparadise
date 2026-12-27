import { BOARD_LEVELS, BOARD_VARIANTS, boardSides, getBoardVariant } from "../../../common/games/board/board_rules.js";
import { BOARD_PHASE as Phase, BOARD_REQUEST as Request } from "../../../common/games/board/board_online_protocol.js";
import { byId, element, button } from "../game_dom.js";
import { openAuthDialog } from "../../auth/auth_dialog.js";
import { BoardOptions, tableSummary } from "./board_options.js";

/** 创建、加入、观战和回房的统一入口。 */
export class BoardLobby {
  #online;
  #fields = new BoardOptions(byId("create-room"));
  #editing = false;
  constructor(online, session) {
    this.#online = online;
    for (const variant of BOARD_VARIANTS) byId("room-variant").add(new Option(variant.name, variant.id));
    for (const level of BOARD_LEVELS) byId("room-level").add(new Option(level.name, level.id));
    byId("room-variant").onchange = () => {
      this.#fields.show(byId("room-variant").value);
      this.#seats(0);
    };
    byId("create-room").elements.playerCount.onchange = () => this.#seats(Number(byId("room-seat").value));
    byId("room-seat").onchange = () => this.#plan();
    byId("opponent").onchange = () => this.#plan();
    byId("seat-plan").onchange = () => { byId("opponent").value = "custom"; };
    byId("edit-room").onclick = () => this.open(session, true);
    byId("switch-seat").onclick = () => online.send(online.room.seat === null ? Request.Join : Request.Watch);
    byId("create-room").onsubmit = async e => {
      e.preventDefault();
      if (!this.#editing && !online.lobby?.authenticated) {
        byId("lobby").close();
        const user = await openAuthDialog({ message: "登录后即可创建、加入或观战联机棋局。" });
        if (user && !online.room) this.open(session);
        return;
      }
      const seat = Number(byId("room-seat").value);
      const botSeats = Array.from(byId("seat-plan").querySelectorAll("input:checked"), el => Number(el.value));
      const sent = online.send(this.#editing ? Request.Configure : Request.Create, {
        variant: byId("room-variant").value, level: byId("room-level").value,
        ...this.#fields.read(), botSeats, seat: Math.max(seat, 0), spectator: seat < 0,
      });
      if (sent && this.#editing) byId("lobby").close();
    };
    byId("start").onclick = () => online.send(online.room.matchId ? Request.Rematch : Request.Start);
    byId("leave").onclick = () => online.send(Request.Leave);
  }

  /** 保留真人席位。观战房主可以把所有空席交给 Bot。 */
  #seats(seat) {
    const variant = byId("room-variant").value;
    const { playerCount } = this.#fields.read();
    const choice = byId("room-seat");
    choice.replaceChildren(...boardSides(variant, playerCount).map((side, i) => new Option((i + 1) + " 席 · " + side, i)));
    choice.add(new Option("观战建房", -1));
    choice.value = seat < playerCount ? seat : 0;
    this.#plan();
  }

  #plan() {
    const room = this.#editing ? this.#online.room : null;
    const seat = Number(byId("room-seat").value);
    const preset = byId("opponent").value;
    const sides = boardSides(byId("room-variant").value, this.#fields.read().playerCount);
    const previous = new Set(Array.from(byId("seat-plan").querySelectorAll("input:checked"), el => Number(el.value)));
    byId("seat-plan").replaceChildren(...sides.map((side, index) => {
      const reserved = room ? room.names[index] && !room.botSeats.includes(index) : seat === index;
      const row = element("label", "assign-seat");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.disabled = !!reserved;
      input.value = index;
      input.checked = !reserved && (preset === "1" || (preset === "custom" && previous.has(index)));
      row.append(input, element("span", "", side + (reserved ? " · 已入座" : " Bot")));
      return row;
    }));
    if (!this.#editing && this.#online.lobby?.authenticated) {
      byId("create").textContent = seat < 0 ? "观战建房" : "创建房间";
    }
  }

  open(session, editing = false) {
    this.#editing = editing;
    const room = editing ? this.#online.room : null;
    const variant = room?.variant ?? session.game.variant;
    byId("lobby-title").textContent = editing ? "房间设置" : "联机大厅";
    byId("host-choice").hidden = byId("lobby-list").hidden = editing;
    byId("room-variant").value = variant;
    byId("room-level").value = room?.level ?? session.level;
    byId("opponent").value = editing ? "custom" : "2";
    this.#fields.show(variant, room ?? session.game.options);
    this.#seats(editing ? room.seat ?? -1 : session.seat);
    if (editing) for (const input of byId("seat-plan").querySelectorAll("input")) {
      input.checked = room.botSeats.includes(Number(input.value));
    }
    byId("lobby").querySelector(".dialog-error").textContent = "";
    byId("lobby").showModal();
    this.render();
  }

  render() {
    if (!byId("lobby").open) return;
    if (this.#editing) {
      byId("connection").textContent = "勾选 Bot 席位，可保留空席邀请玩家。已入座的真人席位会保留。";
      byId("create").disabled = false;
      byId("create").textContent = "保存设置";
      return;
    }
    const { lobby } = this.#online;
    byId("connection").textContent = !lobby ? "正在连接大厅…" : lobby.authenticated ? "已连接 · 可通过顶部分享按钮邀请朋友" : "联机对弈和观战需要先登录。";
    byId("create").disabled = !lobby;
    byId("create").textContent = lobby && !lobby.authenticated ? "登录后联机" : byId("room-seat").value === "-1" ? "观战建房" : "创建房间";
    const list = byId("rooms");
    list.replaceChildren();
    for (const room of lobby?.rooms ?? []) {
      const row = element("li");
      const title = element("span", "", getBoardVariant(room.variant).name + " · " + room.host);
      const phase = room.phase === Phase.Waiting ? "等待开局" : room.phase === Phase.Finished ? "已结束" : "对弈中";
      const summary = tableSummary(room.variant, room);
      const count = room.capacity ? room.onlinePlayers + "/" + room.capacity + " 真人" : "全 Bot";
      title.append(element("small", "", [phase, summary, count, room.spectators + " 观战"].filter(Boolean).join(" · ")));
      row.append(title);
      const join = (label, spectator) => {
        const action = button(label, () => this.#online.send(Request.Join, { roomId: room.id, spectator }), "secondary");
        action.disabled = !lobby.authenticated;
        row.append(action);
      };
      if (room.canResume) join(room.resumeSpectator ? "返回观战席" : "回房", room.resumeSpectator);
      else {
        if (room.phase === Phase.Waiting && room.players < room.capacity) join("入座", false);
        join("观战", true);
      }
      list.append(row);
    }
    if (lobby && !list.childElementCount) list.append(element("li", "detail", "暂时没有房间，可以创建一间邀请朋友。"));
  }

  /** 行棋、认输和续局均只在服务器认可的权限下显示。 */
  panel() {
    const { room } = this.#online;
    const viewer = room.seat === null;
    const waiting = room.phase === Phase.Waiting;
    const finished = room.phase === Phase.Finished;
    const ready = room.readySeats.includes(room.seat);
    byId("room-info").textContent = room.spectators + " 人观战";
    byId("room-tools").hidden = !waiting;
    const toggle = byId("switch-seat");
    toggle.textContent = viewer ? "加入玩家席" : "转为观战";
    toggle.disabled = viewer && room.players >= room.capacity;
    byId("edit-room").hidden = !room.isHost;
    const status = viewer ? room.isHost ? "房主观战" : "正在观战" : room.isHost ? "我是房主" : "我是棋手";
    byId("room-details").textContent = status + " · " + (waiting
      ? !room.online.every(Boolean) ? "等待玩家入座，可使用顶部分享按钮邀请朋友。" : room.isHost ? "席位已满，可以开局。" : "席位已满，等待房主开局。"
      : finished ? "本局已结束，可导出棋谱。" : room.online.every(Boolean) ? "对局进行中，离开后可回房继续。" : "有玩家离线，座位已保留。");
    const start = byId("start");
    start.hidden = finished ? viewer && !(room.isHost && room.capacity === 0) : !waiting || !room.isHost;
    start.textContent = finished ? ready ? "等待对手准备" : "再来一局" : "开始对局";
    start.disabled = ready || (!finished && !room.online.every(Boolean));
    byId("dismiss").hidden = !room.isHost;
  }
}
