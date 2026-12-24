import { INTERACTION_EVENT } from "../../../common/games/interaction/interaction_online_protocol.js";
import { INTERACTION_SPEAK } from "../../../common/games/interaction/interaction_rules.js";
import {
  getAllowedUndercoverCounts,
  UndercoverPhase,
} from "../../../common/games/interaction/undercover/index.js";
import {
  HedbanzDecisionType,
  HedbanzPhase,
  HedbanzPlayerStatus,
} from "../../../common/games/interaction/hedbanz/index.js";
import { collapseGameControls } from "../game_compact_panels.js";
import { avatar, button, byId, element } from "./interaction_dom.js";
import { InteractionVoice } from "./interaction_voice.js";
import { mountRecorder } from "./interaction_recorder.js";
import { bindReplay } from "./interaction_replay.js";
import { historyRows, renderHistory } from "./interaction_history.js";
import {
  HEDBANZ_STATUS_LABEL,
  MODE,
  MODES,
  maxPlayers,
  REQUEST_LABEL,
  SEAT_TYPE,
  UNDERCOVER_ROLE_LABEL,
} from "./interaction_page_config.js";

const TABLE_RADIUS_X = 39;
const TABLE_RADIUS_Y = 36;
const TABLE_CENTER = 50;
const DOWNLOAD_URL_LIFETIME_MS = 1000;
const JSON_MEDIA_TYPE = "application/json";
const RULE_GUIDE_URL = new URL("../../../../config/interaction_rules.json", import.meta.url);

/**
 * 前端输出模块：专门负责接收后端 WebSocket 推送的房间与座位快照，
 * 通过 `InteractionGameInput` 端口读取状态并在页面各区域显示。
 */
export class InteractionPageOutput {
  /** @type {import("./interaction_online.js").InteractionOnline} 联机连接通道。 */
  #online;
  /** @type {import("./interaction_input.js").InteractionPageInput} 输入控制器（用于渲染房间加入/操作输入控件）。 */
  #inputController;
  /** @type {{ matchId: string, mode: string, game: object, input: object, registration: { cancel: () => void }, canExport: boolean, aiFallback?: { seat: string, count: number } }|null} 当前绑定的联机对局镜像与 Input 端口。 */
  #matchView = null;
  /** 观战直接展示服务端公开帧，不注册玩家端口。 */
  #publicFrame = null;
  /** @type {Map<string, number>} 已入座或待入座的最新玩家累计积分。 */
  #lastDataset = null;
  /** 已挂载的操作请求，用于保留联机刷新前的输入、选择和焦点。 */
  #renderedDecision = null;
  #voice;
  #recorder;
  #voiceClips = [];
  /** 静态规则配置缓存。 */
  #ruleGuides = null;
  #ruleGuideRequest = null;

  /**
   * @param {import("./interaction_online.js").InteractionOnline} online 联机连接实例。
   * @param {import("./interaction_input.js").InteractionPageInput} inputController 输入控制器。
   */
  constructor(online, inputController) {
    this.#online = online;
    this.#inputController = inputController;
    this.#voice = new InteractionVoice(online);
  }

  /** 绑定弹窗按钮与规则说明事件，并订阅服务端推送。 */
  initialize() {
    bindReplay(error => this.showControlError(error));
    window.addEventListener("pagehide", () => this.#clearMatch());
    this.#online.subscribe((event) => this.handleServerEvent(event));
    for (const trigger of document.querySelectorAll("[data-rules]")) {
      trigger.addEventListener("click", () => void this.#openRulesDialog(trigger.dataset.rules));
    }
    this.render();
    void this.#loadRuleGuides().catch(() => {});
  }

  /** 处理后端发来的全部联机事件并刷新页面视图。 */
  handleServerEvent(event) {
    switch (event.type) {
      case INTERACTION_EVENT.AIUsers:
      case INTERACTION_EVENT.Lobby:
        this.render();
        break;
      case INTERACTION_EVENT.Room:
        this.#lastDataset = null;
        if (!event.matchId && (this.#matchView || this.#publicFrame)) {
          this.#clearMatch();
        }
        this.showControlError(null);
        this.showActionError(null);
        this.render();
        break;
      case INTERACTION_EVENT.State:
        this.#applyBackendState(event);
        this.#voiceClips = event.voiceClips ?? [];
        byId("voice-warning").hidden = !event.voiceWarning;
        byId("voice-warning").textContent = event.voiceWarning ?? "";
        this.showActionError(null);
        this.render();
        break;
      case INTERACTION_EVENT.Voice:
        this.#voice.receive(event);
        break;
      case INTERACTION_EVENT.Replay:
        this.#downloadReplay(event.dataset, this.#online.room?.settings?.mode ?? MODE.Undercover);
        break;
      case INTERACTION_EVENT.Left:
      case INTERACTION_EVENT.Ended:
      case "disconnected":
        if (event.dataset) {
          this.#lastDataset = event.dataset;
        }
        this.#clearMatch();
        if (event.message) {
          this.showControlError(event.message);
        }
        this.render();
        break;
      case INTERACTION_EVENT.Error:
        this.#recorder?.retry();
        if (this.#matchView && !this.#online.room?.finished) {
          this.showActionError(event.message);
        } else {
          this.showControlError(event.message);
        }
        if (this.#online.room && !this.#online.room.matchId) {
          this.render();
        }
        break;
      default:
        break;
    }
  }

  /** 在底部控制栏展示提示或错误信息。 */
  showControlError(error = null) {
    const target = byId("control-error");
    target.hidden = error === null;
    target.textContent = error === null ? "" : error instanceof Error ? error.message : String(error);
  }

  /** 离房后如服务端已下发可回放数据，直接导出本地缓存回放。 */
  exportCachedReplay() {
    if (!this.#lastDataset) return;
    this.#downloadReplay(this.#lastDataset, this.#lastDataset.gameId ?? MODE.Undercover);
  }

  /** 在中间操作区展示提示或错误信息。 */
  showActionError(error = null) {
    const target = byId("action-error");
    target.hidden = error === null;
    target.textContent = error === null ? "" : error instanceof Error ? error.message : String(error);
  }

  /** 将当前后端状态与房间配置完整渲染到页面各区块。 */
  render() {
    const room = this.#online.room;
    const lobby = this.#online.lobby;
    const settings = room?.settings ?? this.#inputController.draftSettings;
    const mode = settings.mode;
    const state = this.#publicFrame?.state ?? this.#matchView?.input?.getState() ?? null;
    const seats = this.#buildSeatMap(settings, room, state);

    this.#renderLobby(room, lobby);
    this.#renderSettings(settings, room);
    const fallback = this.#matchView?.aiFallback;
    const notice = byId("ai-fallback");
    notice.hidden = !fallback;
    notice.textContent = fallback
      ? `本局普通 Bot 已代行 ${fallback.count} 次，最近一次为 ${seats.get(fallback.seat)?.displayName}。AI 未返回有效操作或已达本局调用上限。`
      : "";
    this.#renderIdentity(mode, state, seats, room);
    this.#renderTable(mode, settings, state, seats, room);
    this.#renderActions(mode, state, seats, room);
    this.#renderInfoPanel(mode, settings, state, seats, room);
    this.#renderControls(room, state);
    const rows = historyRows(state, id => seats.get(id)?.displayName ?? id, this.#voiceClips);
    renderHistory(rows, id => {
      try { this.#voice.replay(id); } catch (error) { this.showActionError(error); }
    });
  }

  /** 接收后端推送的单座位状态快照并更新 `InteractionGameInput` 视图端口。 */
  #applyBackendState(message) {
    const room = this.#online.room;
    if (!room) return;
    const { matchId, state, canExport, aiFallback } = message;
    if (room.spectator) {
      if (this.#publicFrame?.matchId !== matchId) {
        this.#clearMatch();
        collapseGameControls();
      }
      this.#publicFrame = message;
      return;
    }
    if (this.#matchView?.matchId === matchId) {
      this.#matchView.game.applyNetworkState(state);
      this.#matchView.canExport = Boolean(canExport);
      this.#matchView.aiFallback = aiFallback;
      return;
    }
    this.#clearMatch();
    const mode = room.settings.mode;
    const { Game, Input } = MODES[mode];
    const playerIds = room.seats.map((seat) => seat.id);
    const game = new Game({ playerIds });
    game.applyNetworkState(state);
    const input = new Input();
    const registration = game.registerInput(input, room.seat);
    this.#inputController.bindMatchOutput(mode, matchId);
    this.#matchView = { matchId, mode, game, input, registration, canExport: Boolean(canExport), aiFallback };
    collapseGameControls();
  }

  /** 清理当前联机镜像和 Input/Output 绑定。 */
  #clearMatch() {
    this.#recorder?.dispose();
    this.#recorder = null;
    this.#renderedDecision = null;
    this.#voice.reset();
    this.#voiceClips = [];
    byId("voice-warning").hidden = true;
    byId("history-content").replaceChildren();
    byId("topics-dialog").close();
    this.#matchView?.registration.cancel();
    this.#matchView = null;
    this.#publicFrame = null;
    this.#inputController.clearMatchOutput();
  }

  /** 构建带座位编号、昵称、头像和真人/Bot 类型的展示字典。 */
  #buildSeatMap(settings, room, state) {
    if (room?.seats) {
      return new Map(room.seats.map((seat) => [
        seat.id,
        {
          ...seat,
          displayName: seat.type === SEAT_TYPE.AI ? `${seat.name} (AI)`
            : seat.name || (seat.type === SEAT_TYPE.Bot ? `${seat.label} (Bot)` : seat.label),
          isSelf: seat.id === room.seat,
        },
      ]));
    }
    const count = settings.playerCount;
    return new Map(Array.from({ length: count }, (_, index) => {
      const id = `player-${index + 1}`;
      const label = `${index + 1} 号座`;
      const type = settings.types[index];
      const ai = this.#online.aiUsers.find(user => user.id === settings.aiUserIds?.[index]);
      const displayName = type === SEAT_TYPE.AI ? `${ai?.name ?? label} (AI)`
        : index === 0 ? "1 号座 (房主)" : type === SEAT_TYPE.Bot ? `${label} (Bot)` : label;
      return [id, { id, index, label, type, occupied: false, name: ai?.name, avatarPath: ai?.avatarPath, displayName, isSelf: false }];
    }));
  }

  /** 渲染左上角联机房间大厅：建房、房间列表、选座加入与离房按钮。 */
  #renderLobby(room, lobby) {
    const status = byId("interaction-lobby-status");
    const list = byId("interaction-room-list");
    const createBtn = byId("create-interaction-room");
    const leaveBtn = byId("leave-interaction-room");

    createBtn.hidden = Boolean(room);
    createBtn.disabled = !lobby?.authenticated;
    byId("create-watching").hidden = Boolean(room);
    byId("create-watching").disabled = !lobby?.authenticated;
    const toggle = byId("switch-seat");
    toggle.hidden = !room || Boolean(room.matchId);
    toggle.textContent = room?.spectator ? "加入玩家席" : "转为观战";
    toggle.disabled = Boolean(room?.spectator && !room.seats.some(seat => seat.type === SEAT_TYPE.Human && !seat.occupied));
    leaveBtn.hidden = !room;
    list.hidden = Boolean(room);

    if (room) {
      const seatLabel = (room.host ? "房主 · " : "") + (room.spectator ? "观战席" : `${Number(room.seat.split("-")[1])} 号座`);
      const roomPhase = room.finished ? "本局已结束" : room.matchId ? "对局中" : "等待开局";
      status.hidden = false;
      const online = room.seats.filter(seat => seat.online).length;
      const occupied = room.seats.filter(seat => seat.occupied).length;
      const present = occupied ? `${online}/${occupied} 真人在线` : "暂无真人入座";
      status.textContent = `${room.hostName}的房间 · ${seatLabel} · ${roomPhase} · ${present} · ${room.spectators} 人观战`;
      return;
    }

    status.textContent = !lobby
      ? "正在连接联机大厅…"
      : !lobby.authenticated
        ? "登录后可创建或加入房间（仅支持联机模式）。"
        : lobby.rooms.length
          ? `当前共有 ${lobby.rooms.length} 个房间`
          : "当前暂无等待房间，可直接创建。";
    status.hidden = false;

    const previousChoices = new Map([...list.querySelectorAll("select")].map((select) => [select.dataset.room, select.value]));
    list.replaceChildren(...(lobby?.rooms ?? []).map((entry) => {
      const item = element("li");
      const title = element("strong", "", `${entry.hostName}的房间`);
      const modeTitle = MODES[entry.mode]?.title ?? entry.mode;
      const roomStatus = entry.finished ? "已结束" : entry.playing ? "对局中" : "等待加入";
      const aiNote = entry.aiPlayers ? ` · 含 ${entry.aiPlayers} 名 AI 用户` : "";
      const detail = element("span", "", `${modeTitle} · ${entry.playerCount}人局${aiNote} · ${entry.onlinePlayers}/${entry.players} 在线 · ${entry.players}/${entry.humanSeats} 真人席 · ${roomStatus}`);
      detail.append(` · ${entry.spectators} 人观战`);
      item.append(title, detail);
      if (entry.canResume) {
        item.append(button(entry.resumeSpectator ? "返回观战席" : "重新进入", () => this.#inputController.joinRoom(entry.id), "button"));
      } else if (entry.openSeats.length > 0 && lobby.authenticated) {
        const line = element("div");
        const seats = document.createElement("select");
        seats.dataset.room = entry.id;
        seats.setAttribute("aria-label", `选择${entry.hostName}房间的座位`);
        seats.append(...entry.openSeats.map((seatId) => new Option(`${seatId.split("-")[1]} 号座`, seatId)));
        if (entry.openSeats.includes(previousChoices.get(entry.id))) {
          seats.value = previousChoices.get(entry.id);
        }
        const joinBtn = button("加入房间", () => this.#inputController.joinRoom(entry.id, seats.value), "button");
        line.append(seats, joinBtn);
        item.append(line);
      }
      if (lobby.authenticated && (!entry.canResume || (!entry.playing && !entry.resumeSpectator))) {
        item.append(button("观战", () => this.#inputController.watchRoom(entry.id), "button"));
      }
      return item;
    }));
  }

  /** 同步左侧游戏类型、游戏设置与玩家设置。 */
  #renderSettings(settings, room) {
    const form = byId("interaction-settings");
    const mode = settings.mode;
    const config = MODES[mode];
    const editable = !room || (room.host && !room.matchId);
    const topics = byId("choose-topics");
    topics.disabled = !editable;
    topics.textContent = settings.topics?.length === 1 ? settings.topics[0]
      : settings.topics ? `已选 ${settings.topics.length} 项` : "全部题材";
    topics.title = settings.topics?.join("、") ?? "选择题材";
    byId("difficulty").value = settings.difficulty ?? "hard";
    byId("difficulty").disabled = !editable;

    for (const radio of form.querySelectorAll('input[name="interaction-mode"]')) {
      radio.checked = radio.value === mode;
      radio.disabled = !editable;
    }

    const countInput = byId("player-count");
    countInput.min = String(config.minPlayers);
    countInput.max = String(maxPlayers(mode, settings.difficulty));
    countInput.value = String(settings.playerCount);
    countInput.disabled = !editable;
    this.#inputController.validatePlayerCount();

    const undercoverRow = byId("undercover-count-row");
    const undercoverSelect = byId("undercover-count");
    undercoverRow.hidden = mode !== MODE.Undercover;
    undercoverSelect.disabled = !editable || mode !== MODE.Undercover;
    if (mode === MODE.Undercover) {
      const allowed = getAllowedUndercoverCounts(settings.playerCount);
      undercoverSelect.replaceChildren(...allowed.map((count) => new Option(`${count} 名卧底`, String(count))));
      undercoverSelect.value = String(allowed.includes(settings.undercoverCount) ? settings.undercoverCount : allowed[0]);
    }

    const guessesRow = byId("max-guesses-row");
    const guessesInput = byId("max-guesses");
    guessesRow.hidden = mode !== MODE.Hedbanz;
    guessesInput.disabled = !editable || mode !== MODE.Hedbanz;
    if (mode === MODE.Hedbanz) {
      guessesInput.value = String(settings.maxGuesses);
    }

    const botDelaySelect = byId("bot-delay");
    botDelaySelect.value = String(settings.botDelay);
    botDelaySelect.disabled = !editable;
    byId("rule-note").textContent = config.note;

    const aiUsers = this.#online.aiUsers;
    const hasAI = settings.types.includes(SEAT_TYPE.AI);
    byId("ai-user-options").hidden = !hasAI && (!editable || !this.#online.lobby?.aiEnabled);
    byId("refresh-ai-users").hidden = !editable;
    byId("ai-user-note").textContent = hasAI
      ? "AI 会收到座位可见的记录和参赛者的昵称、性别、权限、签名。模型和语音服务可能产生费用。"
      : aiUsers.some(user => user.modes.includes(mode))
        ? "可在下方座位选择 AI 用户。普通 Bot 不调用模型。"
        : "此玩法暂无可用的 AI 用户。请管理员为 AI 账号配置兼容的模型连接。";
    const asr = byId("asr-connection");
    const entries = this.#online.asrEntries;
    byId("asr-row").hidden = !hasAI;
    asr.disabled = !editable || !entries.length;
    asr.replaceChildren(new Option("真人仅文字发言", ""),
      ...entries.map(entry => new Option(`${entry.name} #${entry.id} · ${entry.model}`, String(entry.id))));
    if (settings.asrId && !entries.some(entry => entry.id === settings.asrId)) {
      asr.append(new Option(`连接 #${settings.asrId} 不可用`, String(settings.asrId)));
      asr.disabled = !editable;
    }
    asr.value = String(settings.asrId ?? "");
    byId("asr-note").textContent = settings.asrId
      ? "真人录音将发送至百炼转写，文字进入对局记录。"
      : entries.length ? "选择连接后可用语音与 AI 交流。" : "请管理员先在「语音识别」中添加连接。";
    const names = new Map();
    for (const user of aiUsers) names.set(user.name, (names.get(user.name) ?? 0) + 1);
    const seatContainer = byId("seat-settings");
    seatContainer.replaceChildren(...Array.from({ length: settings.playerCount }, (_, index) => {
      const seatId = `player-${index + 1}`;
      const roomSeat = room?.seats?.[index];
      const canChoose = editable && (index > 0 || Boolean(room)) && !roomSeat?.occupied;
      const row = document.createElement(canChoose ? "label" : "div");
      row.className = "setting-row";
      row.append(element("span", "", `${index + 1} 号座`));
      if (canChoose) {
        const select = document.createElement("select");
        select.dataset.seatIndex = String(index);
        select.setAttribute("aria-label", `${index + 1} 号座玩家类型`);
        select.append(new Option("开放给玩家", SEAT_TYPE.Human), new Option("普通 Bot", SEAT_TYPE.Bot));
        const selectedId = settings.aiUserIds?.[index];
        const group = document.createElement("optgroup");
        group.label = "AI 用户";
        const choices = [...aiUsers];
        if (selectedId && !choices.some(user => user.id === selectedId)) {
          choices.push({ id: selectedId, name: roomSeat?.name ?? `账号 #${selectedId}`, modes: [] });
        }
        for (const user of choices) {
          const unavailable = !user.modes.includes(mode);
          const taken = user.id !== selectedId && settings.aiUserIds?.includes(user.id);
          const suffix = unavailable ? "（无可用模型）" : taken ? "（已入座）" : "";
          const name = names.get(user.name) > 1 ? `${user.name} #${user.id}` : user.name;
          const option = new Option(`AI · ${name}${suffix}`, String(user.id));
          option.dataset.aiUserId = String(user.id);
          option.disabled = unavailable || taken;
          group.append(option);
        }
        if (choices.length) select.append(group);
        select.value = selectedId ? String(selectedId) : settings.types[index];
        row.append(select);
      } else {
        let label;
        if (roomSeat?.occupied) {
          label = roomSeat.name || seatId;
        } else if (settings.types[index] === SEAT_TYPE.Bot) {
          label = "普通 Bot";
        } else if (settings.types[index] === SEAT_TYPE.AI) {
          label = `${roomSeat.name} (AI)`;
        } else if (!room && index === 0) {
          label = "房主 (创建者)";
        } else {
          label = "开放给玩家";
        }
        row.append(element("span", "fixed-player-type", label));
      }
      const selected = aiUsers.find(user => user.id === settings.aiUserIds?.[index]);
      if (!selected?.hasVoice) return row;
      const group = element("div", "voice-seat");
      const toggle = element("label", "voice-toggle");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.dataset.voiceIndex = String(index);
      check.checked = settings.aiVoices?.[index] ?? true;
      check.disabled = !editable;
      check.setAttribute("aria-label", `${index + 1} 号座 AI 语音发言`);
      toggle.append(check, "AI 语音发言");
      group.append(row, toggle);
      return group;
    }));

    const loginNote = byId("seat-login-note");
    loginNote.textContent = room
      ? (room.host && !room.matchId ? "调整人数或空余座位后，其他真人可加入空位。" : "已由房主锁定当前房间设置。")
      : "仅支持联机对战：可先预设规则，再点击左上角「创建房间」。";
  }

  /** 在左侧下方展示当前登录玩家的私有词条或状态卡片。 */
  #renderIdentity(mode, state, seats, room) {
    const card = byId("player-identity");
    if (room?.spectator) {
      card.replaceChildren(element("span", "identity-seat", "观战席"), element("strong", "", "仅显示公共信息"));
      return;
    }
    if (!state || !state.self) {
      const title = room ? (room.seat ? seats.get(room.seat)?.displayName : "已入座") : "尚未入局";
      const subtitle = room ? "点击下方「开始游戏」或等待房主开局" : "创建或加入联机房间后开始";
      card.replaceChildren(element("span", "identity-seat", title), element("strong", "", subtitle));
      return;
    }

    const self = state.self;
    const seat = seats.get(self.playerId);
    const headline = element("div", "identity-headline");
    headline.append(avatar(seat.index, seat.avatarPath, "mini-avatar"));
    const info = element("div", "identity-role");
    info.append(element("span", "identity-seat", seat.displayName));

    const facts = element("ul", "identity-facts");
    if (mode === MODE.Undercover) {
      info.append(element("strong", "", self.word ? `词语：${self.word}` : "词条待分配"));
      headline.append(info);
      if (self.role) {
        facts.append(element("li", "", `身份：${UNDERCOVER_ROLE_LABEL[self.role]} · ${self.won ? "获胜" : "未获胜"}（+${self.score ?? 0} 分）`));
        facts.append(element("li", "", `平民词：${state.civilianWord} · 卧底词：${state.undercoverWord}`));
      } else {
        facts.append(element("li", "", "身份保密：全场玩家均不知道自己或他人身份"));
      }
    } else {
      const knownSelfWord = self.word ? `词语：${self.word}` : "额头词：???（自己不可见）";
      info.append(element("strong", "", knownSelfWord));
      headline.append(info);
      facts.append(element("li", "", `词组类别：${state.category ?? "未知"}`));
      facts.append(element("li", "", `状态：${HEDBANZ_STATUS_LABEL[self.status]} · 剩余猜词 ${self.remainingGuesses} 次`));
      if (self.rank !== null) {
        facts.append(element("li", "", `本局名次：第 ${self.rank} 名`));
      }
    }
    card.replaceChildren(headline, facts);
  }

  /** 在正中间圆桌渲染全体玩家状态、可见词牌、阶段与最近发言/问答气泡。 */
  #renderTable(mode, settings, state, seats, room) {
    const config = MODES[mode];
    const panel = byId("board-panel");
    panel.dataset.mode = mode;
    panel.dataset.phase = state?.phase ?? "ready";
    byId("mode-mark").textContent = config.mark;
    byId("table-title").textContent = config.title;
    byId("table-emblem").textContent = config.mark;
    // 卧底只展示本座位的私有词条，额头猜词仍展示公共题材。
    const centerText = byId("table-category");
    const word = mode === MODE.Undercover ? state?.self?.word : state?.category;
    centerText.textContent = word ?? "";
    centerText.hidden = !word;
    byId("table-emblem").hidden = Boolean(word);
    byId("table-status").textContent = room
      ? `${settings.playerCount} 人联机房间 · 第 ${(room.matchCount ?? 0) + (room.matchId && !room.finished ? 1 : 0) || 1} 局`
      : "未加入联机房间";
    const latestBubble = state ? this.#latestBubble(mode, state) : null;
    const latest = byId("table-latest-message");
    latest.hidden = !latestBubble;
    const latestText = latestBubble ? `${seats.get(latestBubble.playerId)?.displayName ?? latestBubble.playerId} · ${latestBubble.text}` : "";
    if (latest.textContent !== latestText) latest.textContent = latestText;
    const pending = byId("table-pending");

    if (!state) {
      byId("table-phase").textContent = room ? "等待开局" : "请先创建或加入房间";
      byId("table-actor").hidden = true;
      pending.hidden = true;
      byId("table-round").textContent = room
        ? `已入座 ${room.seats.filter((seat) => seat.occupied || seat.type !== SEAT_TYPE.Human).length} / ${settings.playerCount} 席`
        : "";
      this.#renderWaitingSeats(seats, room);
      return;
    }

    const actingIds = this.#getActingPlayerIds(mode, state);
    const finished = state.phase === UndercoverPhase.Finished || state.phase === HedbanzPhase.Finished;
    pending.hidden = finished || actingIds.length < 2;
    pending.textContent = pending.hidden ? "" : actingIds.map((id) => seats.get(id)?.displayName ?? id).join("、");
    let centerTitle = config.phases[state.phase] ?? state.phase;
    if (finished) {
      if (mode === MODE.Undercover && state.winner) {
        centerTitle = `${UNDERCOVER_ROLE_LABEL[state.winner]}获胜`;
      } else if (mode === MODE.Hedbanz && state.winnerIds.length > 0) {
        centerTitle = `${state.winnerIds.map((id) => seats.get(id)?.displayName ?? id).join("、")}夺得第一名`;
      }
    } else if (actingIds.length === 1) {
      centerTitle = `正在等待 ${seats.get(actingIds[0])?.displayName ?? actingIds[0]}`;
    } else if (actingIds.length > 1) {
      centerTitle = `等待 ${actingIds.length} 名玩家提交操作`;
    }
    byId("table-phase").textContent = centerTitle;

    const actorBadge = byId("table-actor");
    if (!finished && state.self?.request) {
      actorBadge.hidden = false;
      actorBadge.textContent = "轮到你操作";
    } else if (!finished && actingIds.length === 1) {
      actorBadge.hidden = false;
      actorBadge.textContent = `${seats.get(actingIds[0])?.displayName ?? actingIds[0]} · 行动中`;
    } else {
      actorBadge.hidden = true;
      actorBadge.textContent = "";
    }

    if (mode === MODE.Undercover) {
      byId("table-round").textContent = state.round > 0 ? `第 ${state.round} 轮 · 卧底 ${state.undercoverCount} 人` : "";
    } else {
      byId("table-round").textContent = state.round > 0 ? `第 ${state.round} 轮 · 第 ${state.turn} 回合` : "";
    }

    const seatScroll = byId("table-seats").scrollTop;
    const seatItems = state.players.map((player) => {
      const seat = seats.get(player.playerId);
      const angle = -Math.PI / 2 + seat.index * (2 * Math.PI / state.players.length);
      const item = element("li", "table-seat");
      item.style.setProperty("--x", `${TABLE_CENTER + TABLE_RADIUS_X * Math.cos(angle)}%`);
      item.style.setProperty("--y", `${TABLE_CENTER + TABLE_RADIUS_Y * Math.sin(angle)}%`);

      const isActing = !finished && actingIds.includes(player.playerId);
      const isOut = mode === MODE.Undercover
        ? player.alive === false
        : player.status === HedbanzPlayerStatus.Exhausted;
      item.classList.toggle("is-self", seat.isSelf);
      item.classList.toggle("is-acting", isActing);
      item.classList.toggle("is-out", isOut);

      item.append(avatar(seat.index, seat.avatarPath));
      const nameTag = seat.isSelf ? `${seat.displayName} (我)` : seat.displayName;
      const name = element("span", "table-seat-name", nameTag);
      name.title = nameTag;
      item.append(name);

      if (mode === MODE.Hedbanz) {
        const wordLabel = player.word !== null ? player.word : "???";
        const wordTag = element("span", `table-seat-word${player.word === null ? " is-hidden-word" : ""}`, wordLabel);
        wordTag.title = wordLabel;
        item.append(wordTag);
      } else if (player.role && player.word) {
        item.append(element("span", "table-seat-word", `${UNDERCOVER_ROLE_LABEL[player.role]} · ${player.word}`));
      }

      const notes = element("div", "table-seat-notes");
      notes.dataset.placement = Math.sin(angle) <= 0.45 ? "below" : "above";
      item.dataset.notes = notes.dataset.placement;

      let marker;
      let clue = null;
      if (mode === MODE.Undercover) {
        marker = isActing ? "行动中" : player.alive ? "存活" : "已出局";
        if (state.runoffCandidateIds.includes(player.playerId)) {
          clue = "加投候选";
        } else if (finished && player.won !== null) {
          clue = player.won ? `胜 +${player.score}分` : "0分";
        }
      } else {
        marker = isActing ? "行动中" : HEDBANZ_STATUS_LABEL[player.status];
        clue = player.rank !== null ? `第 ${player.rank} 名` : `余 ${player.remainingGuesses} 次`;
      }
      if (marker) notes.append(element("span", "table-seat-marker", marker));
      if (clue) notes.append(element("span", "table-seat-clue", clue));
      if (notes.childElementCount > 0) {
        item.dataset.noteCount = String(notes.childElementCount);
        item.append(notes);
      }

      if (latestBubble?.playerId === player.playerId) {
        const bubble = element("blockquote", "speech-bubble");
        bubble.append(element("p", "", latestBubble.text));
        const side = Math.cos(angle);
        bubble.dataset.placement = item.dataset.notes;
        bubble.dataset.align = side < -0.45 ? "from-left" : side > 0.45 ? "from-right" : "center";
        item.classList.add("has-speech");
        item.append(bubble);
      }
      return item;
    });
    byId("table-seats").replaceChildren(...seatItems);
    byId("table-seats").scrollTop = seatScroll;
  }

  /** 未开局前在圆桌周围渲染入座玩家与空座等待状态。 */
  #renderWaitingSeats(seats, room) {
    const list = [...seats.values()];
    const items = list.map((seat) => {
      const angle = -Math.PI / 2 + seat.index * (2 * Math.PI / list.length);
      const item = element("li", "table-seat");
      item.style.setProperty("--x", `${TABLE_CENTER + TABLE_RADIUS_X * Math.cos(angle)}%`);
      item.style.setProperty("--y", `${TABLE_CENTER + TABLE_RADIUS_Y * Math.sin(angle)}%`);
      item.classList.toggle("is-self", seat.isSelf);
      item.append(avatar(seat.index, seat.avatarPath));
      item.append(element("span", "table-seat-name", seat.isSelf ? `${seat.displayName} (我)` : seat.displayName));
      const notes = element("div", "table-seat-notes");
      item.dataset.notes = Math.sin(angle) <= 0.45 ? "below" : "above";
      const statusText = seat.type === SEAT_TYPE.AI ? "AI 用户" : seat.type === SEAT_TYPE.Bot ? "普通 Bot"
        : !room ? "待建房" : seat.occupied ? (seat.online ? "已入座" : "已离线") : "等待加入";
      notes.append(element("span", "table-seat-marker", statusText));
      item.dataset.noteCount = "1";
      item.append(notes);
      return item;
    });
    byId("table-seats").replaceChildren(...items);
  }

  /** 渲染圆桌下方操作区：轮到当前玩家时由 Input 模块挂载输入控件。 */
  #renderActions(mode, state, seats, room) {
    const viewLabel = byId("action-view");
    const container = byId("player-actions");
    const seatLabel = (id) => seats.get(id)?.displayName ?? id;
    const word = byId("action-word");
    const selfWord = state?.self?.word;
    word.hidden = mode !== MODE.Undercover || !selfWord;
    word.textContent = word.hidden ? "" : `我的词条 · ${selfWord}`;

    const request = state?.self?.request;
    const decision = request ? JSON.stringify([this.#matchView.matchId, request]) : null;
    if (decision && decision === this.#renderedDecision) return;
    this.#recorder?.dispose();
    this.#recorder = null;
    this.#renderedDecision = decision;

    if (!room) {
      viewLabel.textContent = "联机大厅";
      container.replaceChildren(this.#emptyAction("请先在左上角登录后「创建房间」或「加入房间」。"));
      return;
    }

    viewLabel.textContent = room.spectator ? "观战席" : seats.get(room.seat)?.displayName ?? room.seat;
    if (!state) {
      container.replaceChildren(this.#emptyAction(
        room.host ? "在左侧配置游戏类型、规则与玩家设置后，点击下方「开始游戏」。" : "已加入房间，等待房主开始游戏…",
      ));
      return;
    }

    if (room.spectator) {
      container.replaceChildren(this.#emptyAction("正在观战，可在游戏状态栏查看公开发言和对局记录。"));
      return;
    }
    if (request) {
      container.replaceChildren(this.#inputController.renderDecisionControls(request, seatLabel, state.phase));
      if ([INTERACTION_SPEAK, HedbanzDecisionType.AskQuestion, HedbanzDecisionType.AnswerQuestion].includes(request.type)) {
        if (room.settings.types.includes(SEAT_TYPE.AI) && !room.settings.asrId) {
          container.append(element("p", "setting-note", "本局未选择语音识别连接，请使用文字发言。"));
        } else {
          this.#recorder = mountRecorder(container, this.#online, request.id, error => this.showActionError(error));
        }
      }
      return;
    }

    const finished = state.phase === UndercoverPhase.Finished || state.phase === HedbanzPhase.Finished;
    if (finished) {
      container.replaceChildren(this.#emptyAction("本局已结束，可在游戏状态栏查看积分和对局记录，或展开对局控制导出回放。"));
      return;
    }

    const acting = this.#getActingPlayerIds(mode, state);
    const waitingText = acting.length === 1
      ? `正在等待 ${seatLabel(acting[0])} 操作…`
      : acting.length > 1
        ? `正在等待 ${acting.map(seatLabel).join("、")} 提交…`
        : "正在等待服务端更新状态…";
    container.replaceChildren(this.#emptyAction(waitingText));
  }

  /** 渲染右侧游戏状态、统计指标、玩家积分记录和终局总结。 */
  #renderInfoPanel(mode, settings, state, seats, room) {
    const config = MODES[mode];
    const seatLabel = (id) => seats.get(id)?.displayName ?? id;
    let turnTitle = room ? "等待开局" : "等待加入房间";
    let turnNote = room ? "房主在左侧确认设置后即可开局。" : "仅支持联机，请创建或加入房间。";

    if (state) {
      const finished = state.phase === UndercoverPhase.Finished || state.phase === HedbanzPhase.Finished;
      const acting = this.#getActingPlayerIds(mode, state);
      if (finished) {
        turnTitle = "本局已结束";
        turnNote = "可在下方查看排名、积分或导出回放。";
      } else if (state.self?.request) {
        turnTitle = "轮到你行动";
        turnNote = state.socialSpeakerId ? config.phases[state.phase] : REQUEST_LABEL[state.self.request.type];
      } else {
        turnTitle = config.phases[state.phase];
        turnNote = acting.length > 0 ? `等待 ${acting.map(seatLabel).join("、")}` : "";
      }
    }
    byId("turn-player").textContent = turnTitle;
    byId("turn-note").textContent = turnNote;

    const stats = [];
    if (mode === MODE.Undercover) {
      const alive = state ? state.players.filter((player) => player.alive).length : settings.playerCount;
      stats.push(
        this.#stat("当前轮次", state?.round ? `第 ${state.round} 轮` : "未开局"),
        this.#stat("存活人数", `${alive} / ${settings.playerCount}`),
        this.#stat("卧底设定", `${settings.undercoverCount} 人`),
        this.#stat("已淘汰", state ? `${state.eliminations.length} 人` : "0 人"),
      );
    } else {
      const active = state ? state.players.filter((player) => player.status === HedbanzPlayerStatus.Active).length : settings.playerCount;
      stats.push(
        this.#stat("当前回合", state?.turn ? `第 ${state.round} 轮 #${state.turn}` : "未开局"),
        this.#stat("在场人数", `${active} / ${settings.playerCount}`),
        this.#stat("词组分类", state?.category ?? "随机同类词"),
        this.#stat("猜词上限", `${settings.maxGuesses} 次`),
      );
    }
    byId("match-stats").replaceChildren(...stats);

    const scoreList = byId("score-list");
    const roomScores = room?.scores ?? {};
    const lastMatchScores = room?.lastMatchScores ?? {};
    const acting = state ? this.#getActingPlayerIds(mode, state) : [];
    const sortedSeats = [...seats.values()].sort((left, right) => {
      const totalDiff = (roomScores[right.id] ?? 0) - (roomScores[left.id] ?? 0);
      return totalDiff !== 0 ? totalDiff : left.index - right.index;
    });

    scoreList.replaceChildren(...sortedSeats.map((seat) => {
      const row = element("li", "score-row");
      row.classList.toggle("is-self", seat.isSelf);
      row.classList.toggle("is-acting", acting.includes(seat.id));
      row.append(avatar(seat.index, seat.avatarPath, "mini-avatar"));
      const details = element("div", "score-details");
      details.append(element("strong", "", seat.isSelf ? `${seat.displayName} (我)` : seat.displayName));

      const player = state?.players.find((item) => item.playerId === seat.id);
    let subText = seat.type === SEAT_TYPE.AI ? "AI 用户" : seat.type === SEAT_TYPE.Bot ? "普通 Bot"
      : seat.occupied ? (seat.online ? "已入座" : "已离线") : "空位";
      if (player) {
        if (mode === MODE.Undercover) {
          subText = player.role ? `${UNDERCOVER_ROLE_LABEL[player.role]} · ${player.alive ? "存活" : "出局"}` : (player.alive ? "存活" : "出局");
        } else {
          subText = player.rank !== null
            ? `${HEDBANZ_STATUS_LABEL[player.status]} · 第 ${player.rank} 名`
            : `${HEDBANZ_STATUS_LABEL[player.status]} · 余 ${player.remainingGuesses} 次`;
        }
      }
      details.append(element("small", "", subText));

      const totalScore = roomScores[seat.id] ?? 0;
      const lastDelta = room?.finished ? (lastMatchScores[seat.id] ?? 0) : (player?.score ?? null);
      const values = element("div", "score-values");
      values.append(element("span", "score-total", `${totalScore} 分`));
      if (lastDelta !== null && (room?.finished || state?.phase === UndercoverPhase.Finished)) {
        values.append(element("span", "score-delta", `本局 +${lastDelta}`));
      }
      row.append(details, values);
      return row;
    }));

    const resultEl = byId("match-result");
    if (state && (state.phase === UndercoverPhase.Finished || state.phase === UndercoverPhase.Reflection)) {
      resultEl.hidden = false;
      if (mode === MODE.Undercover) {
        resultEl.textContent = `${UNDERCOVER_ROLE_LABEL[state.winner]}胜利！平民词「${state.civilianWord}」· 卧底词「${state.undercoverWord}」。`;
      } else {
        const order = state.rankings.map((entry) => `第${entry.rank}名 ${seatLabel(entry.playerId)}（${entry.word}）`).join("；");
        resultEl.textContent = `排名公布：${order}`;
      }
    } else {
      resultEl.hidden = true;
      resultEl.textContent = "";
    }
  }

  /** 更新底部开始、再来一局、返回设置、导出对局按钮状态。 */
  #renderControls(room, state) {
    const startBtn = byId("start-game");
    const restartBtn = byId("restart-game");
    const returnBtn = byId("return-setup");
    const exportBtn = byId("export-game");
    const badge = byId("room-match-badge");

    const isWaitingRoom = Boolean(room && !room.matchId);
    const isFinished = Boolean(room?.finished);
    const openHumans = room ? room.seats.filter((seat) => seat.type === SEAT_TYPE.Human && !seat.occupied).length : 0;
    const offlineHumans = room?.seats.some((seat) => seat.occupied && !seat.online) ?? false;

    startBtn.hidden = Boolean(room?.matchId);
    startBtn.disabled = !isWaitingRoom || !room.host || openHumans > 0 || offlineHumans;
    restartBtn.hidden = !(room?.host && isFinished);
    restartBtn.disabled = offlineHumans;
    returnBtn.hidden = !(room?.host && isFinished);
    exportBtn.disabled = !(this.#matchView?.canExport && room?.matchId) && !this.#lastDataset;
    byId("import-game").disabled = Boolean(room?.matchId && !isFinished);
    if (byId("import-game").disabled) byId("replay-dialog").close();

    if (!room) {
      badge.textContent = "仅联机模式 · 请先创建或加入房间";
    } else if (!room.matchId) {
      badge.textContent = openHumans > 0
        ? `还差 ${openHumans} 名真人玩家入座，房主也可调整空位类型`
        : offlineHumans ? "等待已占座的玩家重新连接"
          : room.host ? "全员已就绪，点击「开始游戏」" : "全员已就绪，等待房主开始游戏";
    } else if (isFinished) {
      badge.textContent = `已完成 ${room.matchCount} 局 · 积分已累计`;
    } else {
      badge.textContent = "联机对局进行中";
    }
  }


  /** 计算当前回合仍在等待提交决策的玩家。 */
  #getActingPlayerIds(mode, state) {
    if (state?.socialSpeakerId) return [state.socialSpeakerId];
    if (!state || state.phase === UndercoverPhase.Finished || state.phase === HedbanzPhase.Finished) {
      return [];
    }
    if (mode === MODE.Undercover) {
      if (state.speakingPlayerId) return [state.speakingPlayerId];
      if (state.phase === UndercoverPhase.Vote || state.phase === UndercoverPhase.RunoffVote) {
        const currentRoundVote = state.votes.filter((entry) => entry.round === state.round);
        const alreadyRunoff = state.phase === UndercoverPhase.RunoffVote;
        const roundFinished = currentRoundVote.some((entry) => entry.runoff === alreadyRunoff);
        if (!roundFinished) {
          return state.players.filter((player) => player.alive).map((player) => player.playerId);
        }
      }
      return [];
    }
    if (state.phase === HedbanzPhase.AnswerQuestion && state.currentQuestion) {
      return state.currentQuestion.responderIds;
    }
    return state.currentPlayerId ? [state.currentPlayerId] : [];
  }

  /** 在圆桌座位上显示最近一条公开描述、问题或猜词动态气泡。 */
  #latestBubble(mode, state) {
    const social = state.socialHistory?.at(-1);
    if (social && (social.topic === "reflection" || (social.turn === state.turn && state.phase === HedbanzPhase.Comment))) {
      return social;
    }
    if (mode === MODE.Undercover) {
      const speech = state.speechHistory.at(-1);
      return speech ? { playerId: speech.playerId, text: speech.text } : null;
    }
    if (state.currentQuestion) {
      return { playerId: state.currentQuestion.questionerId, text: `问：${state.currentQuestion.question}` };
    }
    const lastGuess = state.guessHistory.at(-1);
    if (lastGuess && lastGuess.turn === state.turn - 1) {
      return {
        playerId: lastGuess.playerId,
        text: lastGuess.guess === null ? "本轮跳过猜词" : `猜：${lastGuess.guess}（${lastGuess.correct ? "猜中" : "猜错"}）`,
      };
    }
    return null;
  }

  /** 构建状态统计卡片。 */
  #stat(label, value) {
    const card = element("div", "stat");
    card.append(element("dt", "", label), element("dd", "", value));
    return card;
  }

  /** 构建等待提示框。 */
  #emptyAction(message) {
    const box = element("div", "action-empty");
    box.append(element("p", "", message));
    return box;
  }

  /** 下载从服务端返回的终局可回放 JSON 数据。 */
  #downloadReplay(dataset, mode) {
    if (!dataset) return;
    const blob = new Blob([JSON.stringify(dataset, null, 2)], { type: JSON_MEDIA_TYPE });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${mode}-online-replay.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS);
  }

  /** 打开规则说明弹窗并展示对应玩法的规则。 */
  async #openRulesDialog(mode) {
    const dialog = byId("rules-dialog");
    byId("rules-title").textContent = `${MODES[mode].title}规则说明`;
    const content = byId("rules-content");
    if (!this.#ruleGuides) {
      content.replaceChildren(element("p", "muted", "正在载入规则说明…"));
      dialog.showModal();
      try {
        await this.#loadRuleGuides();
      } catch {
        if (dialog.open) content.replaceChildren(element("p", "muted", "规则说明加载失败，请重试。"));
        return;
      }
    } else {
      dialog.showModal();
    }
    const guide = this.#ruleGuides?.[mode];
    if (!guide) {
      content.replaceChildren(element("p", "muted", "暂无规则说明。"));
      return;
    }
    content.replaceChildren(...[["游戏流程", guide.rules], ["角色分工", guide.roles]].map(([heading, entries]) => {
      const section = element("section", "rules-group");
      const list = element("dl", "guide-list");
      for (const { title: name, text } of entries) {
        const entry = element("div", "history-item");
        entry.append(element("dt", "", name), element("dd", "", text));
        list.append(entry);
      }
      section.append(element("h3", "", heading), list);
      return section;
    }));
  }

  /** 异步读取静态规则配置 JSON。 */
  #loadRuleGuides() {
    if (this.#ruleGuideRequest === null) {
      this.#ruleGuideRequest = fetch(RULE_GUIDE_URL).then((response) => {
        if (!response.ok) throw new Error("规则说明加载失败。");
        return response.json();
      }).then((guides) => {
        this.#ruleGuides = guides;
        return guides;
      }).catch((error) => {
        this.#ruleGuideRequest = null;
        throw error;
      });
    }
    return this.#ruleGuideRequest;
  }
}
