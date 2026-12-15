import {
  MAHJONG_FAN_NAMES, MahjongAction as Action, MahjongHandKind as HandKind, MahjongPhase as Phase,
  MahjongSpecialMeld as Meld,
} from "../../../common/games/mahjong/index.js";
import {
  MAHJONG_REQUEST as Request, MAHJONG_ROOM_PHASE as RoomPhase,
} from "../../../common/games/mahjong/mahjong_online_protocol.js";
import { getMahjongAutomaticDiscard } from "../../../common/games/mahjong/mahjong_turn.js";
import { initializeUserBar } from "../../auth/user-bar.js";
import { openAuthDialog } from "../../auth/auth_dialog.js";
import { LOGIN_PAGE_PATH } from "../../auth/session.js";
import { preloadGameMedia } from "../game_media.js";
import { getMahjongVoice, MahjongAudio, mahjongSoundUrls } from "./mahjong_audio.js";
import { initializeMahjongLayout } from "./mahjong_layout.js";
import { MahjongOnline } from "./mahjong_online.js";
import { MahjongSession } from "./mahjong_session.js";
import { MahjongSettings, variantLabel } from "./mahjong_settings.js";
import {
  getScoredKongRecords, MahjongView, WINDS, formatScore, mahjongImageUrls, tileElement, winLabel,
} from "./mahjong_view.js";

const MAX_REPLAY_BYTES = 8 * 1024 * 1024;
const LOCAL_BOTS = [1, 2, 3];
const SWAP_HAND_FIELD = "handTile";
const SWAP_WALL_FIELD = "wallTile";
const NO_SWAP_TILES = "牌堆中没有可交换的牌。";
const BOT_NAMES = ["Claude", "ChatGPT", "DeepSeek", "Qwen"];
const ROOM_LABELS = {
  [RoomPhase.Waiting]: "等待开局", [RoomPhase.Playing]: "对局中",
  [RoomPhase.RoundEnded]: "小局结算", [RoomPhase.Finished]: "已结束",
};
const HAND_KIND_LABELS = {
  [HandKind.Standard]: "四副一对",
  [HandKind.SevenPairs]: "七对",
  [HandKind.ThirteenOrphans]: "十三幺",
};
const KONG_LABELS = {
  [Action.ExposedKong]: "明杠", [Action.ConcealedKong]: "暗杠", [Action.AddedKong]: "补杠",
  [Meld.HonorBank]: "亮字杠",
};
const byId = id => document.getElementById(id);
const historyDialog = byId("mj-history");
const swapButton = byId("mj-test-swap");
const swapDialog = byId("mj-swap-dialog");
const swapForm = byId("mj-swap-form");
const swapSubmit = byId("mj-swap-submit");
let user = null;
let state = null;
let effectiveRules = null;
let revision = 0;
let replayLength = null;
let replayView = 0;
let roomId = null;
let lastOnlineScore = null;
let preparingMatchId = null;
let downloadedReplay = null;
let requestedReplay = false;
let errorTimer = null;
let historyMode = null;
let rounds = [];
let finishedKeys = new Set();
let fileRequest = 0;
let swapRevision = null;

const audio = new MahjongAudio(byId("mj-mute"), showError);
const view = new MahjongView(move, (sound, voice) => audio.play(sound, voice));
const settings = new MahjongSettings(refresh);
const session = new MahjongSession(snapshot => {
  state = snapshot;
  refresh();
}, showError);
const online = new MahjongOnline({
  joined: room => {
    showError();
    settings.lock(room);
    roomId = room.id;
    fileRequest++;
    requestedReplay = false;
    session.close();
  },
  change: refresh,
  error: error => {
    preparingMatchId = null;
    showError(error);
  },
  replay: dataset => {
    downloadedReplay = dataset;
    if (requestedReplay) {
      requestedReplay = false;
      downloadReplay(dataset);
    }
  },
});

/** 将同步控件错误以及异步文件读取错误显示在牌桌上。 */
function run(task) {
  try {
    return task();
  } catch (error) {
    showError(error);
  }
}

/** 显示桌面和横屏都可见的错误提示。 */
function showError(error) {
  requestedReplay = false;
  const box = byId("mj-table-error");
  box.textContent = error?.message ?? String(error);
  box.hidden = false;
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => { box.hidden = true; }, 5000);
}

/** 清理上一场比赛的界面和历史记录。 */
function resetHistory() {
  fileRequest++;
  revision++;
  rounds = [];
  finishedKeys = new Set();
  replayLength = null;
  replayView = 0;
  byId("mj-replay-view").value = "0";
}

/** 开始本地比赛或继续当前房间或本地比赛的小局。 */
function start() {
  let started = false;
  const room = online.room;
  if (room) {
    if (room.phase === RoomPhase.RoundEnded && room.matchId !== preparingMatchId && !room.readySeats?.includes(room.seat)) {
      online.send(Request.NextRound, { matchId: room.matchId });
      preparingMatchId = room.matchId;
      renderControls(online.snapshot?.state);
      started = true;
    } else if (room.phase === RoomPhase.Waiting && room.isHost && room.players === room.capacity) {
      online.send(Request.Start);
      started = true;
    }
  } else if (state?.phase === Phase.RoundEnded && !state.isReplay) {
    started = session.nextRound();
  } else if (!state || state.isReplay || state.phase === Phase.GameOver) {
    startLocal();
    started = true;
  }
  if (started && byId("mj-settings").matches(":popover-open")) byId("mj-settings").hidePopover();
}

/** 从左栏草稿创建新的本地麻将对局。 */
function startLocal() {
  const rules = settings.read();
  resetHistory();
  lastOnlineScore = null;
  effectiveRules = rules;
  downloadedReplay = null;
  session.start(settings.variant, rules, Number(byId("mj-bot-delay").value));
}

/** 将牌面选项交给当前对局裁判。 */
function move(decision) {
  run(() => {
    if (online.room) online.move(Request.Move, decision);
    else session.move(decision);
  });
}

/** 读取当前活动牌桌的座位名称、头像和视角。 */
function seatDisplay(snapshot) {
  const room = online.room;
  const viewer = snapshot?.self?.seat ?? room?.seat ?? (snapshot?.isReplay ? replayView : 0);
  const bots = room ? WINDS.map((_, seat) => seat).slice(room.humanCount) : snapshot?.isReplay ? [] : LOCAL_BOTS;
  const names = WINDS.map((wind, seat) => {
    if (room) return room.names[seat] ?? `${wind}位空席`;
    if (snapshot?.isReplay) return `${wind}位`;
    return seat === 0 ? user?.nickname || "你" : BOT_NAMES[seat];
  });
  const avatars = { ...room?.avatars };
  if (user && !snapshot?.isReplay) avatars[viewer] = user.avatarPath || "/image/auth/head.png";
  const voices = WINDS.map((_, seat) => {
    const isBot = room ? seat >= room.humanCount
      : snapshot?.isReplay ? snapshot.players[seat]?.playerId?.startsWith("bot-")
        : seat > 0;
    const gender = room ? room.genders?.[seat] : seat === 0 ? user?.gender : null;
    return getMahjongVoice(gender, isBot);
  });
  return { names, avatars, viewer, bots, voices };
}

/** 根据状态区分本人出牌、本人可响应、其他座位操作及结算。 */
function tableLabels(snapshot, names) {
  if (!snapshot || snapshot.phase === Phase.Ready) {
    const room = online.room;
    return {
      turn: snapshot?.isReplay ? "等待播放" : "等待开局",
      note: room ? `真人席位 ${room.players} / ${room.capacity}` : "单机对局由三位机器人陪打",
      caption: room ? `联机 · ${room.players} / ${room.capacity} 人` : snapshot?.isReplay ? "对局回放" : "四人麻将",
    };
  }
  const { self, currentSeat, phase, offer, result, isReplay, roundNumber } = snapshot;
  const caption = isReplay ? `回放 · 第 ${roundNumber} 局` : `第 ${roundNumber} 局 · ${WINDS[snapshot.dealer]}位坐庄`;
  if (result) return {
    turn: !result.wins.length ? "流局" : phase === Phase.GameOver ? "比赛结束" : "本局结束",
    note: result.wins.length ? result.wins.map(win => `${names[win.seat]} ${winLabel(win)} · ${formatWinTotal(win.fan, result.winScores[win.seat])}`).join("、")
      : "牌墙已达预留张数",
    caption,
  };
  // 牌桌向各家显示同一个行牌座位。应答机会由各自的操作栏提供。
  const activeSeat = offer?.seat ?? currentSeat;
  const myTurn = phase === Phase.Discard && self?.seat === activeSeat && !isReplay;
  const automaticDiscard = myTurn && getMahjongAutomaticDiscard(snapshot);
  return {
    turn: myTurn ? "轮到你出牌" : `${names[activeSeat]}出牌`,
    note: automaticDiscard ? "即将自动打出摸入牌" : myTurn ? "单击出牌，带听牌箭头的牌需再次点击确认" : "",
    caption,
  };
}

/** 更新大厅列表、房间角色和可执行的房间操作。 */
function renderLobby() {
  const room = online.room;
  const lobby = online.lobby;
  const status = byId("mj-lobby-status");
  const connection = byId("mj-connection");
  connection.textContent = lobby ? "已连接" : "连接中";
  connection.toggleAttribute("data-offline", !lobby);
  byId("mj-human-row").hidden = Boolean(room);
  byId("mj-create-room").hidden = Boolean(room);
  byId("mj-create-room").disabled = !lobby?.authenticated;
  byId("mj-leave-room").hidden = !room;
  if (room) status.textContent = `${room.host}的房间 · ${room.isHost ? "房主" : WINDS[room.seat] + "位"} · ${ROOM_LABELS[room.phase]} · ${room.onlinePlayers}/${room.players} 在线`;
  else if (!lobby) status.textContent = "正在连接联机大厅";
  else if (!lobby.authenticated) {
    const login = document.createElement("a");
    login.href = LOGIN_PAGE_PATH;
    login.textContent = "登录";
    login.addEventListener("click", event => {
      event.preventDefault();
      void openAuthDialog();
    });
    status.replaceChildren(login, "后可创建或加入房间。也可以直接点击开始游戏，与机器人对战。");
  } else status.textContent = lobby.rooms.length ? "" : "暂无房间";
  const list = byId("mj-room-list");
  list.hidden = Boolean(room) || !lobby?.rooms.length;
  list.replaceChildren(...(room ? [] : lobby?.rooms ?? []).map(entry => {
    const item = document.createElement("li");
    item.className = "mj-room";
    const name = document.createElement("strong");
    name.textContent = `${entry.host}的房间`;
    const detail = document.createElement("span");
    detail.className = "mj-note";
    detail.textContent = `${variantLabel(entry.variant)} · ${entry.onlinePlayers}/${entry.players} 在线 · ${entry.players}/${entry.capacity} 席 · ${ROOM_LABELS[entry.phase]}`;
    item.append(name, detail);
    if (lobby.authenticated && (entry.canResume || (entry.phase === RoomPhase.Waiting && entry.players < entry.capacity))) {
      const join = document.createElement("button");
      join.type = "button";
      join.className = "mj-button";
      join.textContent = entry.canResume ? "重新进入" : "加入";
      join.addEventListener("click", () => run(() => online.send(Request.Join, { roomId: entry.id })));
      item.append(join);
    }
    return item;
  }));
}

/** 渲染右侧比分、简要局况和胡牌明细。 */
function renderInfo(snapshot, names, viewer, labels) {
  byId("mj-turn").textContent = labels.turn;
  byId("mj-turn-note").textContent = labels.note;
  const fields = [
    ["局数", snapshot?.roundNumber || "—"], ["可摸余牌", snapshot ? `${snapshot.remainingDraws} 张` : "—"],
    ["宝牌", snapshot?.wildTile != null ? tileElement(snapshot.wildTile, snapshot.wildTile) : "—"],
    ["我的听口", "—", "mj-full-waits"],
  ];
  byId("mj-match-stats").replaceChildren(...fields.flatMap(([text, value, id]) => {
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    term.textContent = text;
    detail.append(value);
    if (id) {
      detail.id = id;
      detail.className = "mj-waits";
    }
    return [term, detail];
  }));
  const archived = snapshot ? null : lastOnlineScore;
  const scoreNames = archived ? archived.names : names;
  byId("mj-score-caption").textContent = archived ? "上场总分" : "总分";
  byId("mj-score-list").replaceChildren(...scoreNames.map((name, seat) => {
    const player = snapshot?.players[seat] ?? archived?.players[seat];
    const item = document.createElement("li");
    item.className = "mj-score-item";
    item.toggleAttribute("data-active", seat === snapshot?.currentSeat);
    const wind = document.createElement("span");
    wind.className = "mj-wind";
    wind.textContent = WINDS[seat];
    const nameBlock = document.createElement("span");
    nameBlock.className = "mj-name";
    nameBlock.title = name;
    nameBlock.append(name);
    const status = document.createElement("small");
    const states = [];
    if (!archived) {
      if (seat === viewer) states.push("当前视角");
      if (seat === (snapshot?.dealer ?? 0)) states.push("庄家");
      if (player?.declaredReady) states.push("已报听");
      if (!states.length) states.push(snapshot ? "在局" : "等待开局");
    }
    status.textContent = states.join(" · ");
    nameBlock.append(status);
    const points = document.createElement("strong");
    points.textContent = formatScore(player?.score ?? 0);
    item.append(wind, nameBlock, points);
    return item;
  }));
  const result = byId("mj-result");
  const summary = snapshot?.result ?? archived?.result;
  result.hidden = !summary?.wins.length;
  result.textContent = summary?.wins.map(win => {
    const fans = win.patterns.filter(pattern => pattern.fan > 0).map(pattern => MAHJONG_FAN_NAMES[pattern.id] ?? pattern.id);
    return `${names[win.seat]} ${formatWinTotal(win.fan, summary.winScores[win.seat])}${fans.length ? `（${fans.join("、")}）` : ""}`;
  }).join(" · ") || "";
}

/** 同步页脚与横屏顶栏的相同入口。 */
function renderControls(snapshot) {
  const room = online.room;
  const inReplay = Boolean(snapshot?.isReplay);
  const isNext = !inReplay && snapshot?.phase === Phase.RoundEnded && (!room || room.phase === RoomPhase.RoundEnded);
  const readySeats = room?.readySeats ?? [];
  const alreadyReady = Boolean(room && readySeats.includes(room.seat));
  const preparing = Boolean(room && room.matchId === preparingMatchId);
  const canStart = isNext ? !alreadyReady && !preparing : room
    ? room.isHost && room.phase === RoomPhase.Waiting && room.onlinePlayers === room.capacity
    : !snapshot || inReplay || snapshot.phase === Phase.GameOver;
  const next = byId("mj-next-round");
  next.hidden = !isNext;
  next.textContent = alreadyReady ? "已准备" : isNext && preparing ? "正在准备…" : "下一局";
  const nextStatus = byId("mj-next-status");
  nextStatus.hidden = !isNext || !room;
  nextStatus.textContent = nextStatus.hidden ? "" : `真人已准备 ${readySeats.length} / ${room.humanCount}`;
  byId("mj-start-label").textContent = isNext ? "下一局" : "开始游戏";
  byId("mj-quick-start").hidden = room ? room.phase !== RoomPhase.Waiting || !room.isHost
    : Boolean(snapshot && !inReplay && snapshot.phase !== Phase.GameOver);
  for (const button of document.querySelectorAll("[data-start]")) button.disabled = !canStart;
  byId("mj-restart").disabled = Boolean(room) || !snapshot || inReplay;
  byId("mj-import").disabled = Boolean(room);
  byId("mj-bot-delay").disabled = Boolean(room);
  byId("mj-export").disabled = room ? ![RoomPhase.RoundEnded, RoomPhase.Finished].includes(room.phase)
    : !snapshot && !downloadedReplay;
  byId("mj-replay-controls").hidden = !inReplay;
  byId("mj-play").textContent = session.playing ? "暂停" : "播放";
  byId("mj-play").disabled = Boolean(snapshot?.isReplayFinished);
  byId("mj-step").disabled = Boolean(snapshot?.isReplayFinished);
  byId("mj-replay-progress").textContent = inReplay ? `${snapshot.actionCount} / ${replayLength ?? 0}` : "";
  swapButton.hidden = Boolean(room) || inReplay;
  swapButton.disabled = !canTestSwap(snapshot);
  if (swapDialog.open && (swapButton.disabled || swapRevision !== swapKey(snapshot))) swapDialog.close();
}

/** 只有当前单机玩家在自己的打牌阶段可以换牌。 */
function canTestSwap(snapshot) {
  return !online.room && !snapshot?.isReplay && snapshot?.phase === Phase.Discard
    && snapshot.self?.seat === snapshot.currentSeat && !getMahjongAutomaticDiscard(snapshot);
}

/** 防止上一场对局或上一个回合打开的弹窗提交到当前牌桌。 */
function swapKey(snapshot) {
  return `${revision}/${snapshot?.actionCount}`;
}

/** 将实际可交换的同面值牌按张数归组，以牌图作为单选项。 */
function renderSwapTiles(options, field) {
  return options.map(({ tile, count }) => {
    const line = document.createElement("label");
    line.className = "mj-swap-tile";
    const input = document.createElement("input");
    input.type = "radio";
    input.name = field;
    input.value = tile;
    const face = tileElement(tile, state.wildTile);
    input.setAttribute("aria-label", `${face.getAttribute("aria-label")}，${count} 张`);
    const quantity = document.createElement("small");
    quantity.textContent = `${count} 张`;
    line.append(input, face, quantity);
    return line;
  });
}

/** 打开测试弹窗时才读取墙内仍可交换的牌。 */
function openTestingSwap() {
  if (!canTestSwap(state)) return;
  const wall = session.testingSwapOptions;
  if (!wall.length) throw new Error(NO_SWAP_TILES);
  const handCounts = new Map();
  for (const tile of state.self.hand) handCounts.set(tile, (handCounts.get(tile) ?? 0) + 1);
  const hand = [...handCounts].sort(([a], [b]) => a - b).map(([tile, count]) => ({ tile, count }));
  byId("mj-swap-hand").replaceChildren(...renderSwapTiles(hand, SWAP_HAND_FIELD));
  byId("mj-swap-wall").replaceChildren(...renderSwapTiles(wall, SWAP_WALL_FIELD));
  swapSubmit.disabled = true;
  swapRevision = swapKey(state);
  swapDialog.showModal();
  swapForm.querySelector("input").focus({ preventScroll: true });
}

/** 确认前分别读取两个单选组。 */
function selectedSwap() {
  const hand = swapForm.querySelector(`input[name="${SWAP_HAND_FIELD}"]:checked`);
  const wall = swapForm.querySelector(`input[name="${SWAP_WALL_FIELD}"]:checked`);
  return hand && wall ? [Number(hand.value), Number(wall.value)] : null;
}

/** 将结算加入历史。一份回放回退后仍只显示播放到的各局。 */
function rememberResult(snapshot, names) {
  if (!snapshot) return;
  if (snapshot.isReplay && rounds.some(round => round.number > snapshot.roundNumber || snapshot.phase === Phase.Ready)) {
    rounds = rounds.filter(round => round.number < snapshot.roundNumber);
    finishedKeys = new Set(rounds.map(round => round.key));
  }
  if (!snapshot.result) return;
  const key = `${online.room?.id ?? revision}/${snapshot.roundNumber}`;
  if (finishedKeys.has(key)) return;
  finishedKeys.add(key);
  rounds.push({ key, names, number: snapshot.roundNumber, result: snapshot.result, wildTile: snapshot.wildTile });
  return true;
}

/** 刷新当前对局及由玩法、房间状态控制的界面。 */
function refresh() {
  if (roomId && !online.room) {
    settings.unlock();
    roomId = null;
    requestedReplay = false;
  }
  const room = online.room;
  if (!room || room.matchId !== preparingMatchId || room.readySeats?.includes(room.seat)) preparingMatchId = null;
  const snapshot = room ? online.snapshot?.state ?? null : state;
  const seats = seatDisplay(snapshot);
  if (room && snapshot?.roundNumber) {
    if (lastOnlineScore?.roomId !== room.id) {
      resetHistory();
      downloadedReplay = null;
    }
    lastOnlineScore = { roomId: room.id, names: seats.names, players: snapshot.players, result: snapshot.result };
  }
  const labels = tableLabels(snapshot, seats.names);
  renderLobby();
  renderInfo(snapshot, seats.names, seats.viewer, labels);
  renderControls(snapshot);
  view.render({
    ...seats, ...labels, state: snapshot, rules: room ? room.rules : effectiveRules,
    scorePlayers: snapshot?.players ?? lastOnlineScore?.players,
    identity: room ? `${room.id}/${room.matchId}` : revision,
    canAct: !snapshot?.isReplay && !online.pending,
    modeLabel: variantLabel(snapshot?.variant ?? room?.variant ?? settings.variant),
  });
  const newResult = rememberResult(snapshot, seats.names);
  if (newResult && !snapshot.isReplay) openHistory("river");
  else if (historyDialog.open) renderHistory(historyMode, snapshot, seats.names);
}

/** 显示各家的弃牌或已结算小局和各座位得失分。 */
function renderHistory(mode, snapshot, names) {
  const box = byId("mj-history-content");
  byId("mj-history-title").textContent = mode === "river" ? "各家牌河" : "对局历史";
  const nodes = mode === "river" ? renderRoundRiver(snapshot, names)
    : [...rounds].reverse().map(({ number, names: roundNames, result, wildTile }) => {
      const entry = document.createElement("div");
      entry.className = "mj-history-entry";
      const header = document.createElement("strong");
      header.textContent = `第 ${number} 局 · ${result.wins.length ? "胡牌" : "流局"}`;
      const kongHistory = renderHistoryKongs(result.kongRecords, roundNames, wildTile);
      entry.append(header, renderHistoryScores("本局净分", result.scores));
      if (kongHistory && result.wins.length) entry.append(renderHistoryScores("胡牌净分", result.winScores));
      entry.append(...result.wins.map(win => renderHistoryWinner(win, roundNames[win.seat], wildTile, result.winScores[win.seat])));
      if (kongHistory) entry.append(kongHistory);
      return entry;
    });
  if (!nodes.length) {
    const note = document.createElement("p");
    note.className = "mj-note";
    note.textContent = mode === "river" ? "当前尚未开局。" : "尚无已结算的小局。";
    nodes.push(note);
  }
  box.replaceChildren(...nodes);
}

/** 活跃小局只展示弃牌，结算后在牌河上方展示四家手牌与该局计分。 */
function renderRoundRiver(snapshot, names) {
  if (!snapshot?.roundNumber) return [];
  const { players, result, wildTile, roundNumber } = snapshot;
  const seatNames = names.map((name, seat) => `${WINDS[seat]}位 · ${name}`);
  const rivers = players.map((player, seat) => {
    const entry = document.createElement("div");
    entry.className = "mj-history-entry";
    const title = document.createElement("strong");
    title.textContent = `${seatNames[seat]}的牌河`;
    const tiles = document.createElement("div");
    const discards = player.discardHistory ?? player.discards;
    tiles.append(...(discards.length ? discards.map(tile => tileElement(tile, wildTile)) : ["暂无弃牌"]));
    entry.append(title, tiles);
    return entry;
  });
  if (!result) return rivers;

  const settlement = document.createElement("section");
  settlement.className = "mj-history-entry mj-river-settlement";
  const title = document.createElement("h3");
  title.textContent = `第 ${roundNumber} 局 · ${result.wins.length ? "胡牌结算" : "流局"}`;
  settlement.append(title);
  const scoredKongs = getScoredKongRecords(result.kongRecords ?? []);
  for (const player of players) {
    const { seat } = player;
    const win = result.wins.find(entry => entry.seat === seat);
    const card = win ? renderHistoryWinner(win, seatNames[seat], wildTile, result.winScores[seat])
      : document.createElement("section");
    if (!win) {
      card.className = "mj-history-win";
      const heading = document.createElement("strong");
      heading.textContent = seatNames[seat];
      card.append(heading, renderHistoryHand(player.hand, player.melds, wildTile));
    }
    card.classList.toggle("mj-river-winner", Boolean(win));
    const scores = [`本局净分 ${formatScore(result.scores[seat], true)}`];
    const kongScore = result.kongScores[seat];
    if (kongScore !== 0) scores.push(`杠分净额 ${formatScore(kongScore, true)}`);
    for (const record of scoredKongs) {
      if (record.seat === seat) scores.push(`${KONG_LABELS[record.type] ?? "杠牌"} ${formatScore(record.scores[seat], true)}`);
    }
    const detail = document.createElement("small");
    detail.textContent = scores.join(" · ");
    card.append(detail);
    settlement.append(card);
  }
  return [settlement, ...rivers];
}

/** 按东南西北展示每个座位的得失分。 */
function renderHistoryScores(label, scores) {
  const row = document.createElement("p");
  row.textContent = `${label}　${scores.map((score, seat) => `${WINDS[seat]} ${formatScore(score, true)}`).join("　")}`;
  return row;
}

/** 同时显示番数和赢家实际收到的胡分。 */
function formatWinTotal(fan, score) {
  return `${formatScore(fan)} 番 · 胡分 ${formatScore(score, true)}`;
}

/** 比赛历史展示有得分的杠牌记录。 */
function renderHistoryKongs(records, names, wildTile) {
  const listedRecords = getScoredKongRecords(records ?? []);
  if (!listedRecords.length) return null;
  const section = document.createElement("section");
  section.className = "mj-history-kongs";
  const title = document.createElement("strong");
  title.textContent = "杠分记录";
  const summary = document.createElement("p");
  summary.className = "mj-history-kong-summary";
  const gains = WINDS.map((_, seat) => ({
    seat,
    score: listedRecords.reduce((sum, record) => sum + Math.max(record.scores[seat], 0), 0),
  })).filter(({ score }) => score > 0);
  summary.textContent = `获分玩家：${gains.map(({ seat, score }) =>
    `${names[seat] ?? `${WINDS[seat]}位`} +${formatScore(score)}`).join("、")}`;
  const list = document.createElement("ul");
  list.className = "mj-history-kong-list";
  for (const record of listedRecords) {
    const item = document.createElement("li");
    item.className = "mj-history-kong";
    const name = names[record.seat] ?? `${WINDS[record.seat]}位`;
    const label = KONG_LABELS[record.type] ?? "杠牌";
    const heading = document.createElement("strong");
    heading.textContent = `${name} · ${label}`;
    const tiles = document.createElement("span");
    tiles.className = "mj-history-kong-tiles";
    tiles.setAttribute("aria-label", "杠牌");
    tiles.append(...record.tiles.map(tile => tileElement(tile, wildTile)));
    const transfers = document.createElement("small");
    transfers.textContent = record.scores.map((score, seat) => score === 0
      ? null : `${names[seat] ?? `${WINDS[seat]}位`} ${formatScore(score, true)}`).filter(Boolean).join(" · ");
    item.append(heading, tiles, transfers);
    list.append(item);
  }
  section.append(title, summary, list);
  return section;
}

/** 用实体牌展示赢家的手牌和鸣牌，并列出采用的牌型和正番。 */
function renderHistoryWinner(win, name, wildTile, score) {
  const card = document.createElement("section");
  card.className = "mj-history-win";
  const title = document.createElement("strong");
  const shape = HAND_KIND_LABELS[win.shape?.kind];
  title.textContent = `${name} · ${winLabel(win)} · ${formatWinTotal(win.fan, score)}${shape ? ` · ${shape}` : ""}`;
  const fans = document.createElement("ul");
  fans.className = "mj-history-win-fans";
  fans.setAttribute("aria-label", "符合的番型");
  for (const { id, fan } of win.patterns) {
    if (fan <= 0) continue;
    const item = document.createElement("li");
    item.textContent = `${MAHJONG_FAN_NAMES[id] ?? id} ${formatScore(fan)} 番`;
    fans.append(item);
  }
  card.append(title, renderHistoryHand(win.hand, win.melds, wildTile, win.winningTile), fans);
  return card;
}

/** 展示手牌、独立的胡张和已公开的鸣牌。 */
function renderHistoryHand(hand, melds, wildTile, winningTile = null) {
  const tiles = document.createElement("div");
  tiles.className = "mj-history-win-tiles";
  const group = (faces, label) => {
    const span = document.createElement("span");
    span.className = "mj-history-win-group";
    span.setAttribute("role", "group");
    span.setAttribute("aria-label", label);
    span.append(...faces.map(tile => tileElement(tile, wildTile)));
    return span;
  };
  const remaining = [...hand];
  const winningIndex = remaining.lastIndexOf(winningTile);
  if (winningIndex >= 0) remaining.splice(winningIndex, 1);
  tiles.append(group(remaining.sort((a, b) => a - b), "手牌"));
  if (winningIndex >= 0) tiles.append(group([winningTile], "胡张"));
  for (const meld of melds) tiles.append(group(meld.tiles, "鸣牌"));
  return tiles;
}

/** 打开历史窗口并使用当前牌桌视角。 */
function openHistory(mode) {
  historyMode = mode;
  const snapshot = online.room ? online.snapshot?.state : state;
  renderHistory(mode, snapshot, seatDisplay(snapshot).names);
  if (!historyDialog.open) historyDialog.showModal();
  historyDialog.scrollTop = 0;
}

/** 生成浏览器下载，回放只在用户点击导出后写出。 */
function downloadReplay(dataset) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(dataset)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `mahjong-${Date.now()}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 从文件加载可逐步播放的本地回放。 */
async function importReplay(file) {
  if (!file) return;
  const request = ++fileRequest;
  try {
    if (file.size > MAX_REPLAY_BYTES) throw new Error("回放文件须小于 8 MB。");
    const dataset = JSON.parse(await file.text());
    if (request !== fileRequest || online.room) return;
    session.loadReplay(dataset);
    resetHistory();
    effectiveRules = dataset.rules;
    replayLength = dataset.actions.length;
    session.stepReplay();
    const drawer = byId("mj-settings");
    if (drawer.matches(":popover-open")) drawer.hidePopover();
  } catch (error) {
    if (request === fileRequest || request === fileRequest - 1) showError(error);
  }
}

for (const button of document.querySelectorAll("[data-start]")) button.addEventListener("click", () => run(start));
for (const button of document.querySelectorAll("[data-open-history]")) button.addEventListener("click", () => openHistory("match"));
swapButton.addEventListener("click", () => run(openTestingSwap));
swapForm.addEventListener("change", () => { swapSubmit.disabled = !selectedSwap(); });
swapForm.addEventListener("submit", event => {
  event.preventDefault();
  if (!swapDialog.open || !canTestSwap(state) || swapRevision !== swapKey(state)) return;
  const tiles = selectedSwap();
  if (tiles && session.swapTileForTesting(...tiles) && swapDialog.open) swapDialog.close();
});
byId("mj-discard-history").addEventListener("click", () => openHistory("river"));
byId("mj-settings-form").addEventListener("submit", event => event.preventDefault());
byId("mj-create-room").addEventListener("click", () => run(() => online.send(Request.Create, {
  variant: settings.variant, rules: settings.read(), humanCount: Number(byId("mj-human-count").value),
})));
byId("mj-leave-room").addEventListener("click", () => run(() => online.send(Request.Leave)));
byId("mj-restart").addEventListener("click", () => run(startLocal));
byId("mj-export").addEventListener("click", () => run(() => {
  if (online.room) {
    online.send(Request.Export, { matchId: online.room.matchId });
    requestedReplay = true;
  } else {
    const dataset = session.dataset ?? downloadedReplay;
    if (dataset) downloadReplay(dataset);
  }
}));
byId("mj-import").addEventListener("click", () => byId("mj-replay-file").click());
byId("mj-replay-file").addEventListener("change", event => {
  const [file] = event.target.files;
  event.target.value = "";
  void importReplay(file);
});
byId("mj-bot-delay").addEventListener("change", event => session.setBotDelay(Number(event.target.value)));
byId("mj-play").addEventListener("click", () => session.toggleReplay());
byId("mj-step").addEventListener("click", () => session.stepReplay());
byId("mj-rewind").addEventListener("click", () => { if (session.rewindReplay()) session.stepReplay(); });
byId("mj-replay-view").append(...WINDS.map((wind, seat) => new Option(`${wind}位`, seat)));
byId("mj-replay-view").addEventListener("change", event => {
  replayView = Number(event.target.value);
  session.setView(replayView);
});
initializeMahjongLayout();
preloadGameMedia([...mahjongImageUrls(), ...mahjongSoundUrls()]);
void initializeUserBar(account => {
  user = account;
  online.refreshAuthentication();
  refresh();
});
refresh();
