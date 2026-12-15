import { HEARTS_PASS_COUNT, HeartsPhase } from "../../../common/games/poker/hearts/index.js";
import {
  beatsLandloadCombination, classifyLandloadCards, LANDLOAD_MAX_BID, LandloadCombinationType, LandloadPhase,
} from "../../../common/games/poker/landload/index.js";
import {
  HUOLONG_DEFAULT_DECK_COUNT, HUOLONG_MAX_DECK_COUNT, HUOLONG_MIN_DECK_COUNT, HuolongPhase,
} from "../../../common/games/poker/huolong/index.js";
import { POKER_EVENT, POKER_MOVE, POKER_REQUEST, RANDOM_BIDDER } from "../../../common/games/poker/poker_online_protocol.js";
import { initializeUserBar } from "../../auth/user-bar.js";
import { collapseGameControls, initializeGamePanels } from "../game_compact_panels.js";
import { preloadGameMedia } from "../game_media.js";
import { COMMAND, createSeats, LOCAL_POSITION, MODE, MODES, PLAYER_TYPE, SEAT_NAMES } from "./poker_page_config.js";
import { isPokerHistoryOpen, openMatchHistory, openPlayHistory, updatePokerHistory } from "./poker_history.js";
import { declarationWindow, describeHuolongTurn, hintHuolongPlay, huolongSelection } from "./poker_huolong.js";
import { initializePokerLandscape } from "./poker_landscape.js";
import { PokerOnline } from "./poker_online.js";
import { getCombinationLabel, pokerImageUrls, renderPokerView } from "./poker_view.js";

const REPLAY_DELAY_MS = 425;
const HUOLONG_DRAW_DELAY_MS = 30;
const JSON_MEDIA_TYPE = "application/json";
const HAND_DRAG_THRESHOLD = 4;
const HAND_DRAG_SAMPLE_STEP = 8;
const HAND_DOUBLE_TAP_MS = 400;
const HAND_DOUBLE_TAP_DISTANCE = 8;
const SELECTABLE_HAND_CARD = 'button[data-card][aria-disabled="false"]';

/** 在当前页面查找指定元素。 */
const byId = (id) => document.getElementById(id);
const settings = byId("poker-settings");
const matchSettings = byId("match-settings");
const seatSettings = byId("seat-settings");
const scoreLimit = byId("score-limit");
const firstBidder = byId("first-bidder");
const huolongRules = byId("huolong-rules");
const huolongDecks = byId("huolong-decks");
const huolongTrump = byId("huolong-trump");
const huolongConstantTwo = byId("huolong-constant-two");
const huolongPlanting = byId("huolong-planting");
const huolongDowngrade = byId("huolong-downgrade");
const botDelay = byId("bot-delay");
const autoplayButton = byId("toggle-autoplay");
const replayFile = byId("replay-file");
const replayViewer = byId("replay-viewer");
const selectedCards = new Set();
const handCards = byId("hand-cards");
const handSelectionBox = byId("hand-selection-box");
const playerActions = byId("player-actions");
let handGesture = null;
let lastTap = null;
let localUser = null;
let hasReceivedInitialUser = false;
let southType = PLAYER_TYPE.Human;
let session = null;
let timer = null;
let importRequest = 0;
let lastInteraction = "";
let singlePlayerSettings = null;

const online = new PokerOnline({
  create: () => run(createRoom),
  room: receiveRoom,
  state: receiveNetworkState,
  left: leaveRoom,
  error: (error) => {
    if (online.room && !online.room.matchId) {
      applySettings(online.room.settings);
      refresh();
    }
    showError(error);
  },
  replay: ({ matchId, dataset }) => {
    if (session?.network?.id === matchId) downloadReplay(dataset);
  },
});

/** 读取攉龙设置，供实时对局构造和预览使用。 */
function readHuolongRules() {
  return {
    deckCount: Number(huolongDecks.value),
    trumpMode: huolongTrump.value,
    constantTrumpTwo: huolongConstantTwo.checked,
    allowJokerPlanting: huolongPlanting.checked,
    allowDowngrade: huolongDowngrade.checked,
  };
}

/** 返回设置栏当前选择的玩法。 */
function selectedMode() {
  return settings.elements.namedItem("poker-mode").value;
}

/** 读取开始或修改房间时生效的设置。 */
function readSettings() {
  const mode = selectedMode();
  return {
    mode,
    types: MODES[mode].positions.map((position) => online.room
      ? seatSettings.querySelector(`select[data-seat="${position}"]`)?.value ?? roomSeat(position)?.type ?? PLAYER_TYPE.Human
      : position === LOCAL_POSITION ? southType : PLAYER_TYPE.Bot),
    rule: mode === MODE.Huolong ? readHuolongRules()
      : mode === MODE.Hearts ? scoreLimit.valueAsNumber : firstBidder.value,
    botDelay: Number(botDelay.value),
  };
}

/** 查找房间中这个位置最新的成员及控制方式。 */
function roomSeat(position) {
  return online.room?.seats.find((seat) => seat.id === position);
}

/** 刷新当前玩法的规则输入和玩家身份选项。 */
function renderSettings() {
  const mode = selectedMode();
  byId("hearts-rule").hidden = mode !== MODE.Hearts;
  scoreLimit.disabled = mode !== MODE.Hearts;
  byId("landload-rule").hidden = mode !== MODE.Landload;
  huolongRules.hidden = huolongRules.disabled = mode !== MODE.Huolong;
  byId("rule-note").textContent = MODES[mode].note;
  seatSettings.replaceChildren(...MODES[mode].positions.map((position) => {
    const seat = roomSeat(position);
    const canChooseType = online.room ? online.room.host && position !== LOCAL_POSITION && !seat?.occupied
      : position === LOCAL_POSITION;
    const label = document.createElement(canChooseType ? "label" : "div");
    label.className = "setting-row";
    const text = document.createElement("span");
    text.textContent = SEAT_NAMES[position];
    label.append(text);
    if (canChooseType) {
      const select = document.createElement("select");
      if (online.room) select.dataset.seat = position;
      else select.id = "south-player-type";
      select.append(new Option(online.room ? "开放给玩家" : "本地玩家", PLAYER_TYPE.Human), new Option("初学者 Bot", PLAYER_TYPE.Bot));
      select.value = online.room ? seat?.type ?? PLAYER_TYPE.Human : southType;
      label.append(select);
    } else {
      const type = document.createElement("span");
      type.className = "fixed-player-type";
      type.textContent = !online.room || seat?.type === PLAYER_TYPE.Bot ? "初学者 Bot" : seat?.name || "等待加入";
      label.append(type);
    }
    return label;
  }));
  byId("seat-login-note").hidden = true;
}

/** 将服务端房间或之前的单机规则填回设置栏。 */
function applySettings({ mode, rule, botDelay: delay }) {
  settings.elements.namedItem("poker-mode").value = mode;
  if (mode === MODE.Hearts) scoreLimit.value = rule;
  else if (mode === MODE.Landload) firstBidder.value = rule;
  else {
    huolongDecks.value = rule.deckCount;
    huolongTrump.value = rule.trumpMode;
    huolongConstantTwo.checked = rule.constantTrumpTwo;
    huolongPlanting.checked = rule.allowJokerPlanting;
    huolongDowngrade.checked = rule.allowDowngrade;
  }
  botDelay.value = delay;
  renderSettings();
}

/** 使用当前玩法创建房间，空位可由真人加入，房主可随后设为 Bot。 */
function createRoom() {
  if (!settings.reportValidity()) return;
  const configuration = readSettings();
  const types = MODES[configuration.mode].positions.map(() => PLAYER_TYPE.Human);
  online.send(POKER_REQUEST.Create, { settings: { ...configuration, types } });
}

/** 用服务器确认的规则、成员和开局状态更新房间设置。 */
function receiveRoom(room) {
  if (!singlePlayerSettings) {
    singlePlayerSettings = readSettings();
    importRequest += 1;
    showSession(null);
  }
  applySettings(room.settings);
  showError();
  refresh();
}

/** 创建只播放服务器快照的引擎，并将真人决策端口接到 WebSocket。 */
function receiveNetworkState(message) {
  const { matchId, state, autoplay, declarationReady, canExport } = message;
  if (session?.network?.id === matchId) {
    session.game.applyNetworkState(state);
    if (session.network.autoplay !== autoplay) selectedCards.clear();
    Object.assign(session.network, { autoplay, declarationReady, canExport });
    refresh();
    return;
  }
  const room = online.room;
  const { mode } = room.settings;
  const { Game, Output, positions } = MODES[mode];
  const game = new Game({ playerIds: positions });
  game.applyNetworkState(state);
  const output = new Output();
  const registration = output._attach(Object.fromEntries([
    POKER_MOVE.SubmitPass, POKER_MOVE.PlayCard, POKER_MOVE.SubmitBid, POKER_MOVE.PlayCards,
    POKER_MOVE.DeclareTrump, POKER_MOVE.ReturnBottom, POKER_MOVE.PlantJokers, POKER_MOVE.TakeBottom,
  ].map((command) => [command, (value) => sendNetworkMove(command, value)])));
  showSession({
    mode, game, seats: roomSeats(room), local: { id: room.seat, output, registration }, bots: new Map(),
    configuration: room.settings, replay: null, selectedBottomDeal: null,
    network: { id: matchId, autoplay, declarationReady, canExport },
  });
}

/** 将房间中的显示名和头像映射到牌桌座位。 */
function roomSeats(room) {
  return room.seats.map((seat) => ({ ...seat, name: seat.name || SEAT_NAMES[seat.id] }));
}

/** 上报当前快照上的玩家操作，由服务端绑定真实座位并校验。 */
function sendNetworkMove(command, value) {
  const { actionCount, roundNumber } = session.game.getState();
  online.send(POKER_REQUEST.Move, {
    matchId: session.network.id, command, value, revision: actionCount, round: roundNumber,
  });
}

/** 离房后恢复单机设置，房间实际解散时保留最后状态及可用回放。 */
function leaveRoom({ type, message, dataset }) {
  if (singlePlayerSettings) applySettings(singlePlayerSettings);
  singlePlayerSettings = null;
  if (type === POKER_EVENT.Ended && session?.network) {
    Object.assign(session.network, { ended: true, dataset, canExport: Boolean(dataset) });
    selectedCards.clear();
    refresh();
  } else showSession(null);
  showError(message ?? null);
}

/** 清除动作错误或用可读文字显示错误。 */
function showError(error = null) {
  const message = byId("poker-error");
  message.hidden = error === null;
  message.textContent = error === null ? "" : error instanceof Error ? error.message : String(error);
}

/** 停止已经排定的机器人或回放步骤。 */
function cancelTimer() {
  clearTimeout(timer);
  timer = null;
}

/** 安装新对局并清理旧对局的页面交互。 */
function showSession(next) {
  cancelTimer();
  clearHandGesture();
  lastTap = null;
  session?.local?.registration?.cancel();
  for (const bot of session?.bots.values() ?? []) bot.unregister();
  session = next;
  selectedCards.clear();
  lastInteraction = "";
  if (next?.replay) {
    replayViewer.replaceChildren(new Option("旁观", ""), ...next.seats.map((seat) => new Option(seat.name, seat.id)));
  } else if (next) {
    collapseGameControls();
  }
  if (!next) renderSettings();
  showError();
  refresh();
  scheduleNextAction();
}

/** 按设置创建实时对局，并将本地和机器人控制器绑到各座位。 */
function startGame() {
  if (!settings.reportValidity()) return;
  const configuration = session?.configuration ?? readSettings();
  const { mode, types, rule } = configuration;
  const { Game, Output, Container, Bot, positions } = MODES[mode];
  const rules = mode === MODE.Huolong ? rule : mode === MODE.Hearts ? { scoreLimit: rule }
    : rule === RANDOM_BIDDER ? {} : { firstBidder: rule };
  const game = new Game({ playerIds: positions, ...rules });
  const seats = createSeats(mode, types, positions, localUser);
  let local = null;
  const bots = new Map();
  for (const seat of seats) {
    if (seat.type === PLAYER_TYPE.Human) {
      const output = new Output();
      local = { id: seat.id, output, registration: game.registerOutput(output, seat.id) };
    } else {
      const bot = new Container(new Bot());
      bot.registerToGame(game, seat.id);
      bots.set(seat.id, bot);
    }
  }
  game.start();
  importRequest += 1;
  showSession({
    mode, game, seats, local, bots, configuration, replay: null, selectedBottomDeal: null, skippedDeclaration: null,
  });
}

/** 将本地座位的决策端口在玩家和初学者 Bot 之间切换。 */
function toggleAutoplay() {
  const match = session;
  const local = match?.local;
  if (!local) return;
  if (match.network) {
    if (!match.network.ended) online.send(POKER_REQUEST.Autoplay, { matchId: match.network.id, enabled: !match.network.autoplay });
    return;
  }
  if (local.registration) {
    const { Container, Bot } = MODES[match.mode];
    const bot = new Container(new Bot());
    bot.registerToGame(match.game, local.id);
    local.registration.cancel();
    local.registration = null;
    match.bots.set(local.id, bot);
  } else {
    local.registration = match.game.registerOutput(local.output, local.id);
    match.bots.get(local.id).unregister();
    match.bots.delete(local.id);
  }
  match.skippedDeclaration = null;
  selectedCards.clear();
  showError();
  refresh();
  scheduleNextAction();
}

/**
 * 找到当前等待操作的人类或机器人座位。红心大战待换牌时按座位顺序检查。
 * @param {object} match 要查询的对局。
 * @param {object} state 公开快照。
 * @param {(playerId: string) => boolean} accepts 可接受操作的座位。
 * @returns {string|null} 玩家标识。
 */
function findTurn(match, state, accepts) {
  if (match.mode === MODE.Hearts && state.phase === HeartsPhase.Passing) {
    return state.players.find((player) => !player.hasPassed && accepts(player.playerId))?.playerId ?? null;
  }
  const id = state.currentPlayerId;
  return id !== null && accepts(id) ? id : null;
}

/** 查询是否轮到未托管的本地座位操作。 */
function findHumanTurn(match, state) {
  return hasManualControl(match) ? findTurn(match, state, (id) => id === match.local.id) : null;
}

/** 真人座位可以手动操作的条件。 */
function hasManualControl(match) {
  return Boolean(match?.local?.registration && !match.network?.ended && !match.network?.autoplay);
}

/** 联机时由房主控制局间操作。 */
function canContinueRound(match) {
  return match.network ? online.room?.host && hasManualControl(match) : !match.local || hasManualControl(match);
}

/** 返回当前对局可以继续或重发时用到的按钮描述。 */
function getRoundAction(mode, phase) {
  if (mode === MODE.Hearts && phase === HeartsPhase.RoundEnded) {
    return { command: COMMAND.NextRound, label: "下一轮", note: "已结算本轮" };
  }
  if (mode === MODE.Huolong && phase === HuolongPhase.RoundEnded) {
    return { command: COMMAND.NextRound, label: "继续游戏", note: "本局得分与等级已结算" };
  }
  if (mode === MODE.Landload && phase === LandloadPhase.GameOver) {
    return { command: COMMAND.NextRound, label: "继续游戏", note: "已结算本局" };
  }
  if ((mode === MODE.Landload && phase === LandloadPhase.Redeal) || (mode === MODE.Huolong && phase === HuolongPhase.Redeal)) {
    return { command: COMMAND.Redeal, label: "重新发牌", note: mode === MODE.Huolong ? "本次发牌未定主" : "等待重新发牌" };
  }
  return null;
}

/** 查询是否需要在摸牌中暂停，等待本地座位决定是否定主。 */
function waitingForDeclaration(match) {
  if (!hasManualControl(match)) return false;
  if (match.network) return match.network.declarationReady;
  const local = match.local;
  const state = match.game.getState(local.id);
  return state.self.canDeclareTrump && match.skippedDeclaration !== declarationWindow(state);
}

/** 根据公开快照生成牌桌阶段和行动提示。 */
function describeTurn(mode, state, seats, replay, rules) {
  const status = replay ? "对局回放" : `${seats.length} 人 · ${online.room || session?.network ? "联机对局" : "本地对局"}`;
  if (session?.network?.ended) {
    return { status, title: "联机对局已结束", note: "显示结束时的牌桌", scoreLimit: rules };
  }
  if (!state || state.phase === HeartsPhase.Ready) {
    return { status, title: "等待开局", note: online.room ? "由房主开始游戏" : "发牌后显示当前行动", scoreLimit: rules > 0 ? rules : "—" };
  }
  if (mode === MODE.Huolong) {
    const nameFor = (id) => seats.find((seat) => seat.id === id)?.name ?? id;
    return { status, ...describeHuolongTurn(state, nameFor, !replay && waitingForDeclaration(session)) };
  }
  if (mode === MODE.Landload && state.phase === LandloadPhase.GameOver) {
    return { status, title: "本局结束", note: "本局得分已计入总分" };
  }
  if (state.phase === HeartsPhase.GameOver) return { status, title: "对局结束", note: "最终积分已结算" };
  if (mode === MODE.Hearts && state.phase === HeartsPhase.Passing) {
    const pending = state.players.filter((player) => !player.hasPassed).length;
    return { status, title: "换牌阶段", note: `等待 ${pending} 位玩家提交` };
  }
  if (mode === MODE.Hearts && state.phase === HeartsPhase.RoundEnded) {
    return { status, title: "本轮结束", note: "本轮罚分已计入总分" };
  }
  if (mode === MODE.Landload && state.phase === LandloadPhase.Redeal) {
    return { status, title: "等待重发", note: "三位玩家均未叫分" };
  }
  const seat = seats.find((entry) => entry.id === state.currentPlayerId);
  const note = mode === MODE.Landload && state.phase === LandloadPhase.Bidding ? "正在叫分"
    : mode === MODE.Landload && state.currentPlay ? "待跟牌或过牌" : "待出牌";
  return { status, title: seat?.name ?? "等待操作", note };
}

/** 返回当前手牌视角和这一阶段可用的操作。 */
function getHand(mode, state, humanPlayer) {
  const hand = { title: "手牌", note: "发牌后显示", cards: [], selectable: new Set() };
  const actions = [];
  if (!session) return { hand, actions };
  const replay = session.replay;
  const viewer = replay ? replayViewer.value : session.local?.id;
  const privateState = viewer ? session.game.getState(viewer) : null;
  const self = privateState?.self;
  const canAct = humanPlayer !== null && viewer === humanPlayer && !replay;
  const roundAction = getRoundAction(mode, state.phase);
  if (self) {
    hand.cards = self.hand;
  }
  if (replay) {
    hand.note = viewer ? "回放视角" : "可在下方切换手牌视角";
  } else if (session.network?.ended || (state.phase === HeartsPhase.GameOver && !roundAction)) {
    hand.note = "对局已结束";
  } else if (session.local && !hasManualControl(session)) {
    hand.note = "托管中 · 初学者 Bot 操作";
  } else if (mode === MODE.Huolong && state.phase === HuolongPhase.Drawing) {
    const waiting = waitingForDeclaration(session);
    hand.note = waiting ? "可以亮王，或继续摸牌" : "自动摸牌中";
    if (waiting) actions.push(
      { command: COMMAND.DeclareTrump, label: "亮王定主", primary: true },
      { command: COMMAND.SkipDeclaration, label: "继续摸牌" },
    );
  } else if (roundAction) {
    const canContinue = canContinueRound(session);
    hand.note = canContinue ? roundAction.note : `${roundAction.note} · 等待房主`;
    if (canContinue) actions.push({ ...roundAction, primary: true });
  } else if (!canAct) {
    hand.note = viewer ? "等待其他玩家" : "观看机器人对局";
  } else if (mode === MODE.Huolong) {
    const selection = huolongSelection(privateState, selectedCards,
      (cards) => session.game.canPlantJokers(viewer, cards));
    hand.title = selection.title || hand.title;
    hand.cards = selection.cards;
    hand.selectable = selection.selectable;
    hand.note = selection.note;
    actions.push(...selection.actions);
  } else if (mode === MODE.Hearts) {
    const canPass = self.canPass;
    hand.selectable = new Set(canPass ? self.hand : self.legalCards);
    hand.note = canPass ? `已选 ${selectedCards.size}/${HEARTS_PASS_COUNT} 张` : "选择一张牌";
    actions.push({
      command: COMMAND.Confirm,
      label: canPass ? "确认换牌" : "出牌",
      primary: true,
      enabled: selectedCards.size === (canPass ? HEARTS_PASS_COUNT : 1),
    });
    actions.push({ command: COMMAND.Hint, label: "提示", enabled: hand.selectable.size > 0 });
  } else if (state.phase === LandloadPhase.Bidding) {
    hand.note = "请选择叫分";
    for (let score = 0; score <= LANDLOAD_MAX_BID; score += 1) {
      actions.push({ command: `bid-${score}`, label: score ? `${score} 分` : "不叫", enabled: self.legalBids.includes(score) });
    }
  } else {
    hand.selectable = new Set(self.hand);
    const combination = classifyLandloadCards([...selectedCards]);
    const incumbent = privateState.currentPlay?.combination;
    const canPlay = combination !== null && (!incumbent || beatsLandloadCombination(combination, incumbent));
    hand.note = "选择要打出的牌";
    if (selectedCards.size > 0) {
      const detail = combination === null ? "未组成牌型" : canPlay ? getCombinationLabel(combination.type) : "无法压过前手";
      hand.note = `已选 ${selectedCards.size} 张 · ${detail}`;
    }
    actions.push(
      { command: COMMAND.Confirm, label: "出牌", primary: true, enabled: canPlay },
      { command: COMMAND.Pass, label: "过牌", enabled: self.canPass },
      { command: COMMAND.Hint, label: "提示", enabled: self.legalPlays.length > 0 },
      { command: COMMAND.Clear, label: "清除选择", enabled: selectedCards.size > 0 },
    );
  }
  return { hand, actions, privateState };
}

/** 从游戏快照刷新全页，包括控制按钮和当前手牌视角。 */
function refresh() {
  const room = online.room;
  const configuration = session?.configuration ?? room?.settings ?? readSettings();
  const mode = session?.mode ?? configuration.mode;
  const state = session?.game.getState() ?? null;
  const seats = session?.seats ?? (room ? roomSeats(room) : createSeats(mode, configuration.types, MODES[mode].positions, localUser));
  const replay = session?.replay;
  const humanPlayer = findHumanTurn(session, state);
  const interaction = `${state?.phase}:${humanPlayer}`;
  if (interaction !== lastInteraction) {
    clearHandGesture();
    lastTap = null;
    selectedCards.clear();
    lastInteraction = interaction;
  }
  if (session && mode === MODE.Landload && state.phase === LandloadPhase.Playing
    && session.local?.id === state.landlordId && session.selectedBottomDeal !== state.dealNumber) {
    if (humanPlayer === state.landlordId) {
      for (const cardId of state.bottomCards) selectedCards.add(cardId);
    }
    session.selectedBottomDeal = state.dealNumber;
  }
  if (humanPlayer !== null && mode === MODE.Huolong && state?.phase === HuolongPhase.ReturningBottom
    && humanPlayer === state.dealerId && session.selectedBottomDeal !== state.dealNumber) {
    for (const cardId of state.dealtBottomCards) selectedCards.add(cardId);
    session.selectedBottomDeal = state.dealNumber;
  }
  const { hand, actions, privateState } = getHand(mode, state, humanPlayer);
  const turn = describeTurn(mode, state, seats, replay, configuration.rule);
  renderPokerView({
    mode, state, privateState, seats, turn, hand, selected: selectedCards,
    actions: handGesture ? actions.map((action) => ({ ...action, enabled: false })) : actions,
    rules: configuration.rule,
    viewer: replay ? replayViewer.value : session?.local?.id ?? room?.seat,
    isActionAvailable: hand.selectable.size > 0,
  });
  const local = session?.local;
  const autoplay = Boolean(local && !hasManualControl(session));
  autoplayButton.hidden = !local || session.network?.ended === true;
  autoplayButton.disabled = Boolean(local && !autoplay && state.phase === HeartsPhase.GameOver && mode !== MODE.Landload);
  autoplayButton.classList.toggle("button-primary", autoplay);
  autoplayButton.textContent = autoplay ? "取消托管" : "托管";
  matchSettings.disabled = session !== null || Boolean(room && (!room.host || room.matchId));
  const start = byId("start-game");
  start.textContent = room ? "▶ 开始联机游戏" : "▶ 开始单机游戏";
  start.disabled = session !== null || Boolean(room && (!room.host || room.matchId
    || room.seats.some((seat) => seat.type === PLAYER_TYPE.Human && !seat.online)));
  byId("landscape-start-game").disabled = start.disabled;
  botDelay.disabled = Boolean(room && (!room.host || room.matchId));
  byId("restart-game").disabled = session === null || Boolean(room || session.network);
  byId("setup-game").hidden = session === null || Boolean(room);
  byId("import-replay").disabled = Boolean(room);
  byId("export-game").disabled = session?.network ? !session.network.canExport : state === null || state.phase === HeartsPhase.Ready;
  byId("replay-controls").hidden = !replay;
  if (replay) {
    byId("replay-progress").textContent = `${replay.position} / ${replay.dataset.actions.length}`;
    byId("toggle-replay").textContent = replay.playing ? "暂停" : "播放";
    byId("toggle-replay").disabled = session.game.isReplayFinished;
    byId("step-replay").disabled = replay.playing || session.game.isReplayFinished;
  }
  updatePokerHistory(mode, session, state);
}

/**
 * @param {object} match 当前攉龙对局。
 * @param {string} drawingSeat 正在摸牌的座位。
 * @param {() => boolean} isCurrent 当前定时任务是否仍有效。
 */
async function takeHuolongDrawStep(match, drawingSeat, isCurrent) {
  for (const [id, bot] of match.bots) {
    if (id !== drawingSeat && bot.getState().self.canDeclareTrump && await bot.takeTurn()) return;
    if (!isCurrent()) return;
  }
  const currentBot = match.bots.get(drawingSeat);
  if (currentBot) await currentBot.takeTurn();
  else match.local.output.drawCard();
}

/** 执行一项由对局主持方发起的局间操作。 */
function performRoundAction(game, command) {
  if (command === COMMAND.NextRound) game.startNextRound();
  else game.redeal();
}

/** 安排下一次机器人操作或回放步骤，每次只安排一项。 */
function scheduleNextAction() {
  cancelTimer();
  const current = session;
  if (!current || current.network || isPokerHistoryOpen()) return;
  if (current.replay) {
    if (current.replay.playing && !current.game.isReplayFinished) {
      timer = setTimeout(() => stepReplay(current), REPLAY_DELAY_MS);
    }
    return;
  }
  const state = current.game.getState();
  const drawing = current.mode === MODE.Huolong && state.phase === HuolongPhase.Drawing;
  if (drawing && waitingForDeclaration(current)) return;
  const roundAction = current.local && !current.local.registration ? getRoundAction(current.mode, state.phase) : null;
  const botId = findTurn(current, state, (id) => current.bots.has(id));
  if (roundAction || drawing || botId !== null) {
    const scheduled = setTimeout(async () => {
      const isCurrent = () => session === current && timer === scheduled;
      if (!isCurrent()) return;
      try {
        if (roundAction) performRoundAction(current.game, roundAction.command);
        else if (drawing) await takeHuolongDrawStep(current, state.currentPlayerId, isCurrent);
        else await current.bots.get(botId).takeTurn();
        if (!isCurrent()) return;
        refresh();
        scheduleNextAction();
      } catch (error) {
        if (isCurrent()) showError(error);
      }
    }, drawing ? Math.min(HUOLONG_DRAW_DELAY_MS, Number(botDelay.value)) : Number(botDelay.value));
    timer = scheduled;
  }
}

/** 推进回放一条记录，并在到达记录终点时停止播放。 */
function stepReplay(current) {
  if (current !== session || !current?.replay) return;
  try {
    if (current.game.advanceReplay()) current.replay.position += 1;
    if (current.game.isReplayFinished) current.replay.playing = false;
    refresh();
    scheduleNextAction();
  } catch (error) {
    current.replay.playing = false;
    refresh();
    showError(error);
  }
}

/** 校验并载入页面导出的回放或原始玩法回放数据。 */
async function importReplay(file) {
  if (online.room) return;
  const request = ++importRequest;
  try {
    const document = JSON.parse(await file.text());
    if (request !== importRequest) return;
    const dataset = document?.dataset ?? document;
    const inferredMode = Number.isSafeInteger(dataset?.scoreLimit) ? MODE.Hearts
      : Number.isInteger(dataset?.firstBidderIndex) ? MODE.Landload
        : Number.isInteger(dataset?.rules?.deckCount) ? MODE.Huolong : null;
    const mode = document?.game ?? inferredMode;
    if (!Object.hasOwn(MODES, mode)) throw new Error("无法识别此回放的扑克玩法。");
    const { Game, positions } = MODES[mode];
    const validation = Game.createReplay(dataset);
    while (validation.advanceReplay()) {
      // 先检查完整记录，再替换牌桌上的对局。
    }
    const types = positions.map((_, index) => {
      const type = document?.playerTypes?.[index];
      return type === PLAYER_TYPE.Human || type === PLAYER_TYPE.Bot ? type : null;
    });
    const game = Game.createReplay(dataset);
    const seats = createSeats(mode, types, dataset.playerIds).map((seat, index) => {
      const name = document?.playerNames?.[index];
      return typeof name === "string" && name.trim() ? { ...seat, name } : seat;
    });
    settings.elements.namedItem("poker-mode").value = mode;
    if (mode === MODE.Hearts) scoreLimit.value = dataset.scoreLimit;
    else if (mode === MODE.Landload) firstBidder.value = positions[dataset.firstBidderIndex];
    else {
      const rules = dataset.rules;
      huolongDecks.value = rules.deckCount;
      huolongTrump.value = rules.trumpMode;
      huolongConstantTwo.checked = rules.constantTrumpTwo;
      huolongPlanting.checked = rules.allowJokerPlanting;
      huolongDowngrade.checked = rules.allowDowngrade;
    }
    renderSettings();
    showSession({ mode, game, seats, bots: new Map(), local: null, configuration: null, replay: { dataset, position: 0, playing: false } });
  } catch (error) {
    if (request === importRequest) showError(new Error(`无法载入回放。 ${error.message}`));
  }
}

/** 联机结算后向房主引擎请求回放，其余从本地牌桌读取。 */
function exportGame() {
  if (session.network && !session.network.dataset) {
    online.send(POKER_REQUEST.Export, { matchId: session.network.id });
    return;
  }
  downloadReplay(session.network?.dataset ?? session.replay?.dataset ?? session.game.exportReplayDataset());
}

/** 按现有格式下载单机或联机回放。 */
function downloadReplay(dataset) {
  const record = {
    game: session.mode,
    playerTypes: session.seats.map((seat) => seat.type),
    playerNames: session.seats.map((seat) => seat.name),
    dataset,
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], { type: JSON_MEDIA_TYPE }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `poker-${session.mode}-${Date.now()}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 提交玩家操作或更新牌面选择。 */
function handleCommand(command) {
  if (!session || session.replay || handGesture) return;
  lastTap = null;
  const { mode, game, local } = session;
  const state = game.getState();
  const isRoundAction = command === COMMAND.NextRound || command === COMMAND.Redeal;
  const isDeclaration = command === COMMAND.DeclareTrump || command === COMMAND.SkipDeclaration;
  const human = findHumanTurn(session, state);
  if (isRoundAction) {
    if (!canContinueRound(session) || getRoundAction(mode, state.phase)?.command !== command) return;
  } else if (isDeclaration) {
    if (mode !== MODE.Huolong || !waitingForDeclaration(session)) return;
  } else if (human === null) return;

  const output = local?.output;
  showError();
  if (isRoundAction) {
    if (session.network) sendNetworkMove(command);
    else performRoundAction(game, command);
  }
  else if (isDeclaration) {
    if (command === COMMAND.DeclareTrump) output.declareTrump();
    else if (session.network) sendNetworkMove(POKER_MOVE.SkipDeclaration);
    else session.skippedDeclaration = declarationWindow(game.getState(local.id));
  } else if (command === COMMAND.SkipPlanting) {
    output.plantJokers([]);
    selectedCards.clear();
  } else if (command === COMMAND.Confirm) {
    if (mode === MODE.Huolong && state.phase === HuolongPhase.ReturningBottom) output.returnBottomCards([...selectedCards]);
    else if (mode === MODE.Huolong && state.phase === HuolongPhase.PlantingJokers) output.plantJokers([...selectedCards]);
    else if (mode === MODE.Huolong && state.phase === HuolongPhase.TakingBottom) output.takeBottomCards([...selectedCards]);
    else if (mode !== MODE.Hearts) output.playCards([...selectedCards]);
    else if (state.phase === HeartsPhase.Passing) output.submitPass([...selectedCards]);
    else output.playCard([...selectedCards][0]);
    selectedCards.clear();
  } else if (command === COMMAND.Pass) {
    output.playCards([]);
    selectedCards.clear();
  } else if (command === COMMAND.Clear) selectedCards.clear();
  else if (command === COMMAND.Hint) {
    const privateState = game.getState(human);
    let cards;
    if (mode === MODE.Hearts) {
      const available = [...handCards.querySelectorAll(SELECTABLE_HAND_CARD)].map((button) => button.dataset.card);
      const previous = available.findLastIndex((card) => selectedCards.has(card));
      cards = available.length ? [available[(previous + 1) % available.length]] : [];
    } else {
      cards = mode === MODE.Huolong ? hintHuolongPlay(privateState, selectedCards) : privateState.self.legalPlays[0].cardIds;
    }
    selectedCards.clear();
    for (const cardId of cards) selectedCards.add(cardId);
  } else if (command.startsWith("bid-")) {
    output.submitBid(Number(command.slice("bid-".length)));
  }
  refresh();
  if (command !== COMMAND.Clear && command !== COMMAND.Hint) scheduleNextAction();
}

/** 在开始前更新玩法和南位控制方式。 */
settings.addEventListener("change", (event) => {
  if (session) return;
  const { target } = event;
  if (target.name === "poker-mode") renderSettings();
  if (target.id === "south-player-type") southType = target.value;
  if (online.room) run(configureRoom);
  refresh();
});
settings.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!session) run(() => {
    if (online.room) online.send(POKER_REQUEST.Start);
    else startGame();
  });
});

/** 等待开局时提交房主更新后的设置。 */
function configureRoom() {
  if (online.room?.host && !online.room.matchId && settings.reportValidity()) {
    showError();
    online.send(POKER_REQUEST.Configure, { settings: readSettings() });
  }
}

/** 在点击或键盘操作失败时，把错误显示在控制栏。 */
function run(action) {
  try {
    action();
  } catch (error) {
    showError(error);
  }
}

byId("restart-game").addEventListener("click", () => run(startGame));
autoplayButton.addEventListener("click", () => run(toggleAutoplay));
byId("open-huolong-bottom").addEventListener("click", () => byId("huolong-bottom-dialog").showModal());
for (const [history, open] of [["play", openPlayHistory], ["match", openMatchHistory]]) {
  for (const prefix of ["open", "landscape"]) {
    byId(`${prefix}-${history}-history`).addEventListener("click", () => {
      cancelTimer();
      open();
    });
  }
}
for (const id of ["play-history-dialog", "match-history-dialog"]) {
  byId(id).addEventListener("close", scheduleNextAction);
}
byId("setup-game").addEventListener("click", () => {
  importRequest += 1;
  showSession(null);
});
botDelay.addEventListener("change", () => {
  if (online.room) run(configureRoom);
  else if (!session?.replay) scheduleNextAction();
});
byId("export-game").addEventListener("click", () => run(exportGame));
byId("import-replay").addEventListener("click", () => replayFile.click());
replayFile.addEventListener("change", () => {
  const file = replayFile.files[0];
  replayFile.value = "";
  if (file) importReplay(file);
});
byId("toggle-replay").addEventListener("click", () => {
  session.replay.playing = !session.replay.playing;
  refresh();
  scheduleNextAction();
});
byId("step-replay").addEventListener("click", () => stepReplay(session));
byId("rewind-replay").addEventListener("click", () => run(() => {
  session.game = MODES[session.mode].Game.createReplay(session.replay.dataset);
  session.replay.position = 0;
  session.replay.playing = !session.game.isReplayFinished;
  refresh();
  scheduleNextAction();
}));
replayViewer.addEventListener("change", refresh);
playerActions.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]:enabled");
  if (button) run(() => handleCommand(button.dataset.action));
});
/** 清除手势预览并释放指针捕获。 */
function clearHandGesture() {
  if (!handGesture) return;
  const { id } = handGesture;
  handGesture = null;
  handSelectionBox.hidden = true;
  for (const card of handCards.querySelectorAll("[data-gesture-preview]")) card.removeAttribute("data-gesture-preview");
  if (handCards.hasPointerCapture(id)) handCards.releasePointerCapture(id);
}

/** 松手后统一更新选牌，仍按当前回合校验每张要加入的牌。 */
function applyHandSelection(cards) {
  if (!cards.size || !hasManualControl(session)) return;
  const { mode, game } = session;
  const state = game.getState();
  const human = findHumanTurn(session, state);
  const current = getHand(mode, state, human).hand.selectable;
  const available = [...cards].filter((card) => current.has(card));
  if (available.every((card) => selectedCards.has(card))) {
    for (const card of available) selectedCards.delete(card);
    return;
  }
  for (const card of available) {
    if (selectedCards.has(card) || !getHand(mode, state, human).hand.selectable.has(card)) continue;
    if (mode === MODE.Hearts && state.phase === HeartsPhase.Playing) selectedCards.clear();
    if (mode === MODE.Hearts && state.phase === HeartsPhase.Passing && selectedCards.size === HEARTS_PASS_COUNT) break;
    selectedCards.add(card);
  }
}

/** 仅在单张出牌回合中快速提交这张合法手牌。 */
function tryQuickPlay(card) {
  if (!session) return false;
  const { mode, game } = session;
  const human = findHumanTurn(session, game.getState());
  if (human === null) return false;
  const state = game.getState(human);
  const { self } = state;
  if (!self.hand.includes(card)) return false;

  let canPlay = false;
  if (mode === MODE.Hearts && state.phase === HeartsPhase.Playing) {
    canPlay = self.legalCards.includes(card);
  } else if (mode === MODE.Huolong && state.phase === HuolongPhase.Playing) {
    const constraint = self.playConstraint;
    canPlay = constraint.cardCount === 1
      ? constraint.requiredMatchingCount === 0 || constraint.matchingCardIds.includes(card)
      : constraint.cardCount === null && constraint.leadGroups.every((group) => group.length === 1);
  } else if (mode === MODE.Landload && state.phase === LandloadPhase.Playing) {
    const incumbent = state.currentPlay?.combination;
    const single = incumbent?.type === LandloadCombinationType.Single
      || self.legalPlays.every((play) => play.cardIds.length === 1);
    canPlay = single && (!incumbent || beatsLandloadCombination(classifyLandloadCards([card]), incumbent));
  }
  if (!canPlay) return false;

  selectedCards.clear();
  selectedCards.add(card);
  handleCommand(COMMAND.Confirm);
  return true;
}

/** 高亮指针经过的可选牌，牌面在松手前维持原位。 */
function previewHandCard(button) {
  if (!button || !handCards.contains(button)) return;
  handGesture.cards.add(button.dataset.card);
  button.setAttribute("data-gesture-preview", "");
}

handCards.addEventListener("pointerdown", (event) => {
  if (!event.isPrimary || event.button !== 0 || handGesture || !handCards.hasAttribute("data-interactive")) return;
  const start = event.target.closest("button[data-card]");
  if (!start && !lastTap && event.pointerType !== "mouse") return;
  const { clientX: x, clientY: y } = event;
  handGesture = { id: event.pointerId, card: start?.dataset.card, x, y, startX: x, startY: y, moved: false, cards: new Set() };
  if (start?.matches(SELECTABLE_HAND_CARD)) previewHandCard(start);
  for (const button of playerActions.querySelectorAll("button:enabled")) button.disabled = true;
  handCards.setPointerCapture(event.pointerId);
});

/** 返回两个屏幕矩形的重叠部分。 */
function intersectRects(a, b) {
  const rect = {
    left: Math.max(a.left, b.left), right: Math.min(a.right, b.right),
    top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom),
  };
  return rect.left < rect.right && rect.top < rect.bottom ? rect : null;
}

/** 去掉上层牌遮住的部分，只留下下层牌实际露出的区域。 */
function subtractRect(rect, cover) {
  const overlap = intersectRects(rect, cover);
  if (!overlap) return [rect];
  return [
    { ...rect, bottom: overlap.top },
    { ...rect, top: overlap.bottom },
    { ...overlap, left: rect.left, right: overlap.left },
    { ...overlap, left: overlap.right, right: rect.right },
  ].filter(({ left, right, top, bottom }) => left < right && top < bottom);
}

/** 实时按起点和当前鼠标位置划定矩形，重算本次预览的牌。 */
function updateHandSelectionBox(gesture, x, y) {
  const left = Math.min(gesture.startX, x);
  const top = Math.min(gesture.startY, y);
  const width = Math.max(1, Math.abs(x - gesture.startX));
  const height = Math.max(1, Math.abs(y - gesture.startY));
  Object.assign(handSelectionBox.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  handSelectionBox.hidden = false;

  const box = new DOMRect(left, top, width, height);
  const playArea = handCards.closest(".board-play-area").getClientRects()[0];
  const visibleBox = playArea ? intersectRects(box, playArea) : box;
  const cards = [...handCards.querySelectorAll("button[data-card]")];
  const bounds = cards.map((card) => card.getBoundingClientRect());
  const matches = [];
  for (const [index, card] of cards.entries()) {
    const hit = visibleBox && card.matches(SELECTABLE_HAND_CARD) && intersectRects(visibleBox, bounds[index]);
    let exposed = hit ? [hit] : [];
    for (let above = index + 1; exposed.length && above < bounds.length; above += 1) {
      exposed = exposed.flatMap((area) => subtractRect(area, bounds[above]));
    }
    card.toggleAttribute("data-gesture-preview", exposed.length > 0);
    if (exposed.length) {
      const distance = Math.min(...exposed.map((area) => Math.hypot(
        Math.max(area.left - gesture.startX, gesture.startX - area.right, 0),
        Math.max(area.top - gesture.startY, gesture.startY - area.bottom, 0),
      )));
      matches.push({ id: card.dataset.card, distance });
    }
  }
  gesture.cards = new Set(matches.sort((a, b) => a.distance - b.distance).map(({ id }) => id));
}

/** 按屏幕坐标采样，兼容横屏旋转和一次跨过多张牌的指针移动。 */
function traceHandGesture(event) {
  const gesture = handGesture;
  if (gesture?.id !== event.pointerId) return;
  if (event.pointerType === "mouse") {
    const { clientX: x, clientY: y } = event;
    gesture.moved ||= Math.hypot(x - gesture.startX, y - gesture.startY) >= HAND_DRAG_THRESHOLD;
    if (gesture.moved) updateHandSelectionBox(gesture, x, y);
    return;
  }
  const dx = event.clientX - gesture.x;
  const dy = event.clientY - gesture.y;
  const distance = Math.hypot(dx, dy);
  if (!distance) return;
  const steps = Math.max(1, Math.ceil(distance / HAND_DRAG_SAMPLE_STEP));
  for (let step = 1; step <= steps; step += 1) {
    const button = document.elementFromPoint(gesture.x + dx * step / steps, gesture.y + dy * step / steps)
      ?.closest(SELECTABLE_HAND_CARD);
    previewHandCard(button);
  }
  gesture.x = event.clientX;
  gesture.y = event.clientY;
  gesture.moved ||= gesture.cards.size > 1 || Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY) >= HAND_DRAG_THRESHOLD;
}

handCards.addEventListener("pointermove", traceHandGesture);
handCards.addEventListener("pointerup", (event) => {
  const gesture = handGesture;
  if (gesture?.id !== event.pointerId) return;
  traceHandGesture(event);
  clearHandGesture();
  const { clientX: x, clientY: y, pointerType, timeStamp } = event;
  const doubleTap = !gesture.moved && lastTap && pointerType === lastTap.pointerType
    && timeStamp - lastTap.timeStamp <= HAND_DOUBLE_TAP_MS
    && (gesture.card === lastTap.card || Math.hypot(x - lastTap.x, y - lastTap.y) <= HAND_DOUBLE_TAP_DISTANCE);
  const quickCard = doubleTap ? lastTap.card : null;
  lastTap = gesture.moved || doubleTap || !gesture.card ? null : { card: gesture.card, x, y, pointerType, timeStamp };
  run(() => {
    if (quickCard && tryQuickPlay(quickCard)) return;
    applyHandSelection(gesture.cards);
  });
  refresh();
});
for (const type of ["pointercancel", "lostpointercapture"]) {
  handCards.addEventListener(type, (event) => {
    if (handGesture?.id !== event.pointerId) return;
    clearHandGesture();
    lastTap = null;
    refresh();
  });
}
handCards.addEventListener("click", (event) => {
  if (handGesture || event.detail !== 0) return;
  const button = event.target.closest(SELECTABLE_HAND_CARD);
  if (!button) return;
  lastTap = null;
  applyHandSelection(new Set([button.dataset.card]));
  refresh();
});

firstBidder.append(new Option("随机", RANDOM_BIDDER), ...MODES[MODE.Landload].positions.map((position) => new Option(SEAT_NAMES[position], position)));
for (let count = HUOLONG_MIN_DECK_COUNT; count <= HUOLONG_MAX_DECK_COUNT; count += 1) {
  huolongDecks.add(new Option(`${count} 副`, String(count)));
}
huolongDecks.value = String(HUOLONG_DEFAULT_DECK_COUNT);
initializeUserBar((user) => {
  const wasInitial = !hasReceivedInitialUser;
  hasReceivedInitialUser = true;
  localUser = user;
  if (wasInitial && user && !session) settings.elements.namedItem("poker-mode").value = MODE.Huolong;
  renderSettings();
  refresh();
  online.refreshAuthentication();
});
renderSettings();
refresh();
initializePokerLandscape(initializeGamePanels(null, true));
if (byId("game-settings").closest("main").hasAttribute("data-compact-game")) {
  document.querySelector('.landscape-actions [popovertarget="game-settings"]').click();
}
preloadGameMedia(pokerImageUrls());
