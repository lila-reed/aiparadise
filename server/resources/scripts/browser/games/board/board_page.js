import { bindPlayerCard, playerLabel } from '../../shared/player_card.js';
import { BOARD_LEVELS, BOARD_VARIANTS, DEFAULT_VARIANT, boardSides, getBoardLevel, getBoardVariant } from "../../../common/games/board/board_rules.js";
import { BOARD_PHASE as Phase, BOARD_REQUEST as Request } from "../../../common/games/board/board_online_protocol.js";
import { BoardGame } from "../../../common/games/board/board_game.js";
import { pieceName, squareName } from "../../../common/games/board/board_notation.js";
import { CAMPS as STAR_CAMPS, oppositeCamp, pieceForSeat } from "../../../common/games/board/halma.js";
import { PIECE_COUNTS } from "../../../common/games/board/junqi.js";
import { initializeUserBar } from "../../auth/user-bar.js";
import { byId, button, element } from "../game_dom.js";
import { icon, portrait } from "./board_icons.js";
import { paintDefinitions, piece, gameIcon } from "./board_pieces.js";
import { BoardSurface } from "./board_surface.js";
import { BoardSession } from "./board_session.js";
import { BoardOnline } from "./board_online.js";
import { BoardLobby } from "./board_lobby.js";
import { BoardOptions, tableSummary } from "./board_options.js";
import { BoardReplay } from "./board_replay.js";

const VARIANT_QUERY = "variant";
const SOUND_KEY = "board.sound";
const SIDE_COLORS = { 黑方: "black", 白方: "white", 红方: "red", 蓝方: "blue", 绿方: "green", 紫方: "purple", 金方: "yellow", 青方: "cyan" };
const BLURBS = { gomoku: "落子", reversi: "落子", junqi: "行动" };
let waitingState;
let roomRotated = false;
let toastTimer;
let current;
let user;
let audio;
let sound = true;
try { sound = localStorage.getItem(SOUND_KEY) !== "off"; } catch { /* 禁用本地存储时在当前页使用默认值 */ }

const tableFields = new BoardOptions(byId("rule-settings"));
const surface = new BoardSurface(byId("surface"), choose, selected, notify);
const session = new BoardSession({
  render, error: notify, hint(move) {
    surface.suggest(move);
    const id = current.state.variant;
    const origin = move.from === -1 ? "" : squareName(id, move.from) + " → ";
    const upgrade = move.promotion ? "，升为" + pieceName(id, move.promotion) : "";
    notify("建议 " + origin + squareName(id, move.to) + upgrade);
  },
});
const online = new BoardOnline({
  change: play => { if (online.room) render(play); },
  error: notify,
  lobby: () => lobby.render(),
  joined(room) {
    closeDialogs();
    session.pause();
    replay.reset();
    roomRotated = room.seat ?? 0;
    const { variant, playerCount, forbidden, warnThree, warnFour } = room;
    waitingState = new BoardGame({ variant, playerCount, forbidden, warnThree, warnFour }).getState();
  },
  left() {
    closeDialogs();
    replay.reset();
    session.resume();
  },
  replay: dataset => replay.receive(dataset),
});
const lobby = new BoardLobby(online, session);
const replay = new BoardReplay({
  current: () => ({ state: current.state, online: !!online.room }),
  request() {
    if (online.room) online.send(Request.Export);
    else replay.receive(session.game.exportReplay());
  },
  enter: () => session.pause(),
  exit: () => online.room ? render() : session.resume(),
  render, error: notify,
});

/** 只有用户手势才能启动音频。短促衰减噪声模拟棋子落在木盘的碰击。 */
function enableAudio() {
  if (!sound || !window.AudioContext) return;
  audio ??= new AudioContext();
  if (audio.state === "suspended") void audio.resume().catch(() => {});
}

function tick() {
  if (!sound || audio?.state !== "running") return;
  const buffer = audio.createBuffer(1, Math.floor(audio.sampleRate * .083), audio.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() - .5) * Math.exp(-i / (samples.length * .142));
  const source = audio.createBufferSource();
  const filter = audio.createBiquadFilter();
  source.buffer = buffer;
  filter.type = "bandpass";
  filter.frequency.value = 1040 + Math.random() * 180;
  filter.Q.value = 3;
  source.connect(filter).connect(audio.destination);
  source.start();
}

/** 消息始终写成文本。模态框打开时避免通知被遮挡。 */
function notify(error) {
  const message = error instanceof Error ? error.message : String(error);
  const inline = document.querySelector("dialog[open] .dialog-error");
  if (inline) { inline.textContent = message; return; }
  clearTimeout(toastTimer);
  const toast = byId("toast");
  toast.hidden = false;
  toast.textContent = message;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3600);
}

function closeDialogs() {
  for (const dialog of document.querySelectorAll("body > dialog[open]")) {
    if (dialog.querySelector("[data-close]")) dialog.close();
  }
}

/** 对局内 BOT 仍会走子。只在更换棋局或换座后作废房主管理操作。 */
function matchIdentity() {
  const room = online.room;
  return room ? [room.id, room.matchId, room.seat].join("/") : session.game;
}

function confirmAction(prompt, text, apply) {
  const id = matchIdentity();
  byId("prompt").textContent = prompt;
  byId("explain").textContent = text;
  byId("agree").onclick = () => {
    byId("confirm").close();
    if (matchIdentity() === id) apply();
    else notify("棋局已经更新，请重新确认。");
  };
  byId("confirm").showModal();
}

/** 选择一个合法动作。相同起终点有多个升变选项时等待明确选择。 */
function choose(moves) {
  const token = current.identity;
  const submit = move => {
    if (token !== current.identity || !current.canMove) return;
    if (online.room) online.act(Request.Move, move);
    else session.move(move);
  };
  if (moves.length === 1) { submit(moves[0]); return; }
  byId("promotions").replaceChildren(...moves.map(move => {
    const option = button(pieceName("chess", move.promotion), () => {
      byId("promotion").close();
      submit(move);
    }, "");
    const sign = current.state.position.turn ? -1 : 1;
    option.insertAdjacentHTML("afterbegin", `<svg viewBox="-25 -25 50 50" aria-hidden="true">${piece("chess", sign * move.promotion)}</svg>`);
    return option;
  }));
  byId("promotion").onclose = () => surface.clear();
  byId("promotion").showModal();
}

function selected(index) {
  const { state } = current;
  if (index === null) byId("turn").textContent = turnText();
  else {
    const name = pieceName(state.variant, state.position.board[index]);
    byId("turn").textContent = name + " " + squareName(state.variant, index) + " · 选择落点";
  }
}

/** 回放优先。在线视图只使用服务器签发的快照，本地进度保持暂停。 */
function view() {
  if (replay.game) {
    const state = replay.game.getState();
    return { state, mode: "replay", identity: "replay-" + state.revision, rotated: replay.rotated, canMove: false };
  }
  if (online.room) {
    const state = online.snapshot?.state ?? waitingState;
    return {
      state, mode: "online", rotated: roomRotated, identity: online.room.id + "-" + online.room.matchId + "-" + state.revision,
      canMove: !online.pending && !!state.self?.legalActions.length,
    };
  }
  const state = session.state;
  return { state, mode: session.mode, rotated: session.rotated, identity: session.identity,
    canMove: !session.busy && !!state.self?.legalActions.length };
}

function disk(name) { return `<i aria-hidden="true" class="disk ${SIDE_COLORS[name]}"></i>`; }

/** 双人对局卡片与多人座位列表共用同一份入营进度。 */
function campProgress(position, seat) {
  if (position.resigned.includes(seat)) return "已认输";
  const target = STAR_CAMPS[oppositeCamp(position.camps[seat])];
  return target.filter(i => position.board[i] === pieceForSeat(seat)).length + " 入营";
}

/** 计数只基于公开棋盘，绝不把军棋未公开的子力归给某一方。 */
function metadata(seat, info) {
  const { position } = current.state;
  const sign = 1 - 2 * seat;
  const text = info.sides[seat];
  if (info.id === "reversi" || info.id === "jungle") {
    return text + " · " + position.board.filter(v => v * sign > 0).length + " 子";
  }
  if (info.id === "halma") return text + " · " + campProgress(position, seat);
  if (info.id === "junqi") return text + " · 余雷 " + (PIECE_COUNTS[2] - position.casualties[seat][2]);
  return text + (current.mode === "local" || current.mode === "replay" ? "" : seat ? " · 后手" : " · 先手");
}

/** 根据本局人数解析配置中的颜色。 */
function currentSides() {
  return boardSides(current.state.variant, current.state.playerIds.length);
}

/** 多人星盘用编号、颜色及到营计数标记每席，座号始终跟随棋子。 */
function renderRoster() {
  const { state, mode } = current;
  const { position } = state;
  const room = mode === "online" ? online.room : null;
  const active = position.result ? position.result.winner : position.turn;
  byId("roster").replaceChildren(...currentSides().map((color, seat) => {
    const row = element("div", "roster-seat");
    const me = room ? room.seat === seat : mode === "bot" && session.seat === seat;
    const bot = room ? room.botSeats.includes(seat) : mode === "watch" || mode === "bot" && !me;
    const name = room ? room.names[seat] ?? "待入座" : me ? "我" : bot ? "Bot" : color;
    const label = name + (room && me ? "（我）" : room?.names[seat] && !room.online[seat] ? " · 离线" : "");
    const progress = campProgress(position, seat);
    row.classList.toggle("active", seat === active && (!room || !!online.snapshot));
    row.classList.toggle("retired", position.resigned.includes(seat));
    const chip = element("span", "disk " + SIDE_COLORS[color], seat + 1);
    const profile = room ? room.seatProfiles?.[seat] : me ? user : null;
    row.append(chip, profile?.name || profile?.nickname ? playerLabel(profile, null, label) : element("strong", "", label), element("small", "", progress));
    row.title = color + " · " + label + " · " + progress;
    return row;
  }));
}

/** 显示双方身份、阵营和当前行动权。 */
function renderPlayers(info) {
  const { mode, state } = current;
  const { position } = state;
  const live = mode === "online";
  const multi = state.playerIds.length > 2;
  byId("hall").classList.toggle("many", multi);
  document.querySelector(".players").hidden = multi;
  byId("roster").hidden = !multi;
  if (multi) { renderRoster(); return; }
  for (const seat of [0, 1]) {
    const tile = byId("player-" + seat);
    const bot = live ? online.room.botSeats.includes(seat) : mode === "watch" || mode === "bot" && seat !== session.seat;
    const active = position.result ? position.result.winner === seat
      : (!live || !!online.snapshot) && position.turn === seat;
    tile.classList.toggle("active", active);
    const avatar = tile.querySelector(".avatar");
    const you = live ? online.room.seat === seat : mode === "bot" && !bot;
    const name = live ? online.room.names[seat] ?? "待入座"
      : bot ? getBoardLevel(session.level).name + " Bot" : you ? "我" : seat ? "后手" : "先手";
    const status = live && online.room.names[seat] && !online.room.online[seat] ? " · 离线" : live && you ? "（我）" : "";
    tile.querySelector(".name").textContent = name + status;
    tile.querySelector(".meta").textContent = metadata(seat, info);
    const profile = live ? online.room.seatProfiles?.[seat] : you ? user : null;
    bindPlayerCard(avatar, profile?.name || profile?.nickname || profile?.username ? profile : null);
    const picture = profile?.avatarPath || "";
    const key = [picture, bot, info.sides[seat], seat].join("|");
    if (avatar.dataset.key !== key) {
      avatar.dataset.key = key;
      avatar.innerHTML = portrait(bot) + disk(info.sides[seat]);
      if (picture) {
        const image = new Image();
        image.alt = "";
        image.onload = () => { if (key === avatar.dataset.key) avatar.firstElementChild.replaceWith(image); };
        image.src = picture;
      } else if (!bot && seat === 1) avatar.firstElementChild.style.filter = "hue-rotate(145deg)";
    }
  }
}

function turnText() {
  const { state, mode } = current;
  const { position, variant, check } = state;
  const sides = currentSides();
  const result = position.result;
  if (result) return result.winner === null ? "和棋" : sides[result.winner] + "获胜";
  if (mode === "replay") return state.isReplayFinished ? "回放已结束" : "回看棋谱";
  if (mode === "online") {
    if (!online.snapshot) return online.room.phase === Phase.Waiting ? "等待开局" : "同步中…";
    if (online.pending) return "等待裁判确认…";
  }
  if (mode === "watch" && session.watchPaused) return "已暂停观战";
  if (mode === "bot" && session.busy && sides.length > 2) return sides[position.turn] + "思考中…";
  if (mode === "bot" && session.busy) return "对手思考中…";
  if (session.thinkingHint) return "计算提示中…";
  const suffix = BLURBS[variant] ?? "走棋";
  const yours = (mode === "bot" || mode === "online") && state.self?.seat === position.turn;
  if (check) return (yours ? "你" : sides[position.turn]) + "被将军";
  return yours ? "轮到你" + suffix : sides[position.turn] + suffix;
}

/** 只有本地实战可改参数，联机参与者与回放各有专用控制区。 */
function renderControls(info) {
  const { mode, state, canMove } = current;
  const live = mode === "online";
  const review = mode === "replay";
  const single = !live && !review;
  byId("local").hidden = !single;
  byId("room").hidden = !live;
  byId("playback").hidden = !review;
  for (const choice of byId("game-list").children) {
    choice.disabled = !single;
    choice.setAttribute("aria-pressed", String(choice.dataset.variant === info.id));
  }
  if (review) replay.render(state);
  else if (live) lobby.panel();
  else {
    const multi = state.playerIds.length > 2;
    byId("side-field").hidden = mode !== "bot";
    byId("level-field").hidden = mode === "local";
    byId("watch-pause").hidden = mode !== "watch" || !!state.position.result;
    byId("watch-pause").textContent = session.watchPaused ? "继续观战" : "暂停观战";
    const settings = byId("table-settings");
    const summary = tableSummary(info.id, state.options);
    settings.hidden = !summary;
    settings.querySelector("span").textContent = summary;
    byId("side").hidden = multi;
    const chooser = byId("star-seat");
    chooser.hidden = !multi;
    if (multi && chooser.length !== state.playerIds.length) {
      chooser.replaceChildren(...currentSides().map((name, i) => new Option((i + 1) + " 席 · " + name, i)));
    }
    chooser.value = session.seat;
    const localButton = byId("mode").querySelector("[data-mode=local]");
    localButton.lastChild.textContent = multi ? "多人" : "双人";
    byId("local-note").hidden = mode !== "local";
    byId("local-note").textContent = info.id === "halma"
      ? state.playerIds.length + " 人共用一台设备。每手自动转到当前玩家视角，底部为起营，上方亮边为目标营。"
      : "两位玩家共用这台设备，按提示轮流走棋。可随时翻转棋盘。";
    for (const node of byId("mode").children) node.setAttribute("aria-pressed", String(node.dataset.mode === mode));
    for (const node of byId("level").children) node.setAttribute("aria-pressed", String(node.dataset.level === session.level));
    for (const node of byId("side").children) {
      const seat = Number(node.dataset.seat);
      node.setAttribute("aria-pressed", String(session.seat === seat));
      node.innerHTML = disk(info.sides[seat]) + info.sides[seat] + (seat ? "<small>后手</small>" : "<small>先手</small>");
    }
    byId("restart").innerHTML = icon("refresh") + (state.position.result ? "再来一局" : "重新开局");
  }
  const undo = byId("undo");
  undo.disabled = !single || mode === "watch" || info.id === "junqi" || !state.records.some(r => mode === "local" || r.seat === session.seat);
  undo.title = info.id === "junqi" ? "翻棋不允许悔棋" : "撤销上一步";
  byId("hint").disabled = !single || !canMove || session.thinkingHint;
  byId("resign").disabled = !state.self || !!state.position.result || state.position.resigned?.includes(state.self.seat) || (live && online.pending);
}

function render(soundMove = false) {
  const previous = current?.identity;
  current = view();
  const { state, canMove, identity, rotated, mode } = current;
  const { position, variant } = state;
  const info = getBoardVariant(variant);
  if (previous !== identity) {
    if (soundMove) tick();
    if (byId("toast").textContent.startsWith("建议 ")) byId("toast").hidden = true;
  }
  byId("hall").classList.toggle("thinking", mode === "bot" && (session.busy || session.thinkingHint));
  byId("title").textContent = info.name;
  byId("turn").textContent = turnText();
  byId("counter").textContent = position.result || mode === "replay"
    ? "已走 " + position.ply + " 手" : "第 " + (position.ply + 1) + " 手";
  let feedback = position.result?.reason ?? "";
  if (!feedback && position.warnings?.length) {
    const sizes = [...new Set(position.warnings.map(w => w.length === 4 ? "四" : "三"))];
    feedback = currentSides()[state.lastMove.seat] + sizes.join("、") + "连警告";
  }
  if (!feedback && variant === "reversi" && position.passed !== null) feedback = info.sides[position.passed] + "无处落子，自动停一手";
  if (!feedback && position.lastBattle) feedback = position.lastBattle.text;
  byId("feedback").textContent = feedback;
  byId("feedback").hidden = !feedback;
  renderPlayers(info);
  renderControls(info);
  surface.show(state, rotated, canMove, identity);
  replay.history();
}

function describeRules(info, options) {
  const summary = tableSummary(info.id, options);
  byId("rule-title").textContent = summary ? (info.id === "halma" ? summary : info.name + " · " + summary) : info.name + " · " + info.subtitle;
  byId("goal").textContent = info.goal;
  const lines = [...info.rules];
  if (info.id === "gomoku") lines.splice(2, 0, options.forbidden
    ? "黑方禁长连、双四和双活三。红叉为禁手点。黑方恰好五连优先获胜，白方长连也获胜。"
    : "双方均无禁手，长连也算胜。");
  byId("rule-text").replaceChildren(...lines.map(s => element("li", "", s)));
  byId("strategy").textContent = info.strategy;
}

function rules() {
  const { variant, options } = current.state;
  const info = getBoardVariant(variant);
  const form = byId("rule-settings");
  form.hidden = !tableSummary(variant, options) || !!online.room || !!replay.game;
  tableFields.show(variant, options);
  describeRules(info, options);
  form.onchange = () => describeRules(info, tableFields.read());
  byId("rule-dialog").showModal();
}

/** 刷新时保留已选棋种。联机邀请由公共分享工具附加房间号。 */
function selectGame(id) {
  session.select(id);
  const url = new URL(location.href);
  url.searchParams.set(VARIANT_QUERY, id);
  history.replaceState(history.state, "", url);
}

function audioButton() {
  byId("sound").innerHTML = icon(sound ? "sound" : "muted");
  byId("sound").setAttribute("aria-pressed", String(sound));
  byId("sound").title = sound ? "关闭音效" : "开启音效";
}

function setup() {
  byId("paints").innerHTML = paintDefinitions();
  for (const node of document.querySelectorAll("[data-icon]")) node.insertAdjacentHTML("afterbegin", icon(node.dataset.icon));
  for (const node of document.querySelectorAll("[data-close]")) node.onclick = () => node.closest("dialog").close();
  for (const info of BOARD_VARIANTS) {
    const choice = button(info.name, () => {
      if (current.state.variant !== info.id) selectGame(info.id);
    }, "game-choice");
    choice.dataset.variant = info.id;
    choice.insertAdjacentHTML("afterbegin", gameIcon(info.id));
    byId("game-list").append(choice);
  }
  for (const { id, name } of BOARD_LEVELS) {
    const option = button(name, () => session.configure({ level: id }), "");
    option.dataset.level = id;
    byId("level").append(option);
  }
  for (const node of byId("mode").children) {
    const mode = node.dataset.mode;
    node.onclick = () => {
      if (mode === "online") lobby.open(session);
      else if (session.mode !== mode) session.configure({ mode });
    };
  }
  const chooseSeat = seat => {
    byId("star-seat").value = session.seat;
    if (seat === session.seat) return;
    const swap = () => session.configure({ seat, restart: true });
    if (session.game.actionCount && !session.game.finished) confirmAction("更换执子？", "换边后将从初始局面重新开局。", swap);
    else swap();
  };
  for (const node of byId("side").children) node.onclick = () => chooseSeat(Number(node.dataset.seat));
  byId("star-seat").onchange = event => chooseSeat(Number(event.target.value));
  byId("rules").onclick = byId("table-settings").onclick = rules;
  byId("watch-pause").onclick = () => session.configure({ watchPaused: !session.watchPaused });
  byId("rule-settings").onsubmit = event => {
    event.preventDefault();
    const options = tableFields.read();
    const old = session.game.options;
    const restart = options.playerCount !== old.playerCount || options.forbidden !== old.forbidden;
    byId("rule-dialog").close();
    const apply = () => session.configure({ options, restart, watchPaused: session.watchPaused });
    if (restart && session.game.actionCount && !session.game.finished) {
      confirmAction("更换规则并重开？", "改变人数或禁手规则会结束当前棋局。只改连子警告可保留进度。", apply);
    } else apply();
  };
  byId("restart").onclick = () => {
    const restart = () => session.configure({ restart: true });
    if (session.game.actionCount && !session.game.finished) confirmAction("重新开局？", "当前对局将结束。需要保留棋谱时，请先导出。", restart);
    else restart();
  };
  byId("undo").onclick = () => session.undo();
  byId("hint").onclick = () => void session.hint();
  byId("rotate").onclick = () => {
    const next = (Number(current.rotated) + 1) % current.state.playerIds.length;
    if (replay.game) replay.rotated = next;
    else if (online.room) roomRotated = next;
    else session.rotated = next;
    render();
  };
  byId("resign").onclick = () => {
    const { state } = current;
    const side = currentSides()[state.self.seat];
    confirmAction(side + "确认认输？", state.playerIds.length > 2 ? "本方棋子将被移除，其余玩家继续对局。" : "对方将获得本局胜利。", () => {
      if (current.state.position.result || current.state.self?.seat !== state.self.seat) return;
      if (online.room) online.act(Request.Resign);
      else session.resign();
    });
  };
  byId("dismiss").onclick = () => confirmAction("解散房间？", "这将结束当前棋局并让所有成员返回大厅。", () => online.send(Request.Close));
  byId("sound").onclick = () => {
    sound = !sound;
    try { localStorage.setItem(SOUND_KEY, sound ? "on" : "off"); } catch { /* 支持无存储环境 */ }
    audioButton();
    if (sound) { enableAudio(); tick(); }
  };
  audioButton();
  byId("fullscreen").hidden = !document.fullscreenEnabled;
  byId("fullscreen").onclick = () => {
    const operation = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    operation.catch(notify);
  };
  document.addEventListener("fullscreenchange", () => {
    const node = byId("fullscreen");
    node.title = document.fullscreenElement ? "退出全屏" : "全屏";
    node.setAttribute("aria-label", node.title);
    node.innerHTML = icon(document.fullscreenElement ? "shrink" : "frame");
  });
  document.addEventListener("pointerdown", enableAudio, { passive: true });
  document.addEventListener("keydown", enableAudio);
  window.addEventListener("pagehide", () => { session.pause(); replay.stop(); });
  window.addEventListener("pageshow", e => {
    if (e.persisted && !replay.game && !online.room) session.resume();
  });
  const requested = new URL(location.href).searchParams.get(VARIANT_QUERY);
  session.select(BOARD_VARIANTS.find(game => game.id === requested)?.id ?? DEFAULT_VARIANT);
  void initializeUserBar(account => {
    user = account;
    online.connect();
    render();
  });
  const share = document.querySelector(".site-topbar-share");
  share.before(byId("tools"));
  byId("tools").hidden = false;
  share.innerHTML = icon("share", 18) + "<span>分享</span>";
  share.setAttribute("aria-label", "分享");
}

setup();
