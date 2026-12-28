import { DEDUCTION_SPEAK, DeductionSpeechChannel } from "../../../common/games/deduction/index.js";
import { DEDUCTION_REQUEST } from "../../../common/games/deduction/deduction_online_protocol.js";
import { describeDeductionTurn, findDeductionTurn, isPrivateDeductionPhase } from "../../../common/games/deduction/deduction_turn.js";
import { requireUserBar } from "../../auth/user-bar.js";
import { onAuthSuccess } from "../../auth/auth_dialog.js";
import { collapseGameControls, initializeGamePanels } from "../game_compact_panels.js";
import { byId, element } from "./deduction_dom.js";
import {
  createPlayerIds, describePublicAction, getOptionalEvilLimit, HISTORY_TAB, isOptionalEvil, MODE, MODES, ROLE_LABEL,
} from "./deduction_page_config.js";
import { createFactionLegend, createSeats, renderDeductionHistory, renderDeductionView, renderNightResult, renderRuleGuide } from "./deduction_view.js";
import { DeductionOnline } from "./deduction_online.js";
import { GameVoicePlayer, renderGameASR, withVoiceToggle } from "../game_voice.js";
import { mountRecorder } from "../game_recorder.js";
import { GAME_AUDIO, validateGameAudio } from "../../../common/games/shared/game_audio.js";

/** 下载的回放格式及释放临时 URL 的等待时间。 */
const JSON_MEDIA_TYPE = "application/json";
const DOWNLOAD_URL_LIFETIME_MS = 1000;
/** 规则说明和简述由静态配置提供。 */
const RULE_GUIDE_URL = new URL("../../../../config/deduction_rules.json", import.meta.url);

const settings = byId("deduction-settings");
const modePicker = settings.elements.namedItem("deduction-mode");
const countPicker = byId("player-count");
const optionalRolesField = byId("optional-roles");
const rolePickers = [...optionalRolesField.querySelectorAll("input")];
const replayFile = byId("replay-file");
const history = byId("history-dialog");
const rulesDialog = byId("rules-dialog");
const nightDialog = byId("night-dialog");

/** @typedef {object} GameConfiguration
 * @property {string} mode 页面对应的裁判标识。
 * @property {string[]} playerIds 按座位排列的标识。
 * @property {string[]} optionalRoles 阿瓦隆附加身份牌。
 */

/** @typedef {object} PageSession
 * @property {GameConfiguration} configuration 当前对局配置。
 * @property {object} game 当前玩法的裁判。
 * @property {Map} seats 座位对应的显示信息。
 * @property {string|null} viewerId 当前视角，null 表示全知旁观。
 * @property {object|null} binding 当前视角的注册接口与取消句柄。
 * @property {object|null} lastSpeech 最近一次实时提交或回放应用的发言。
 * @property {{ dataset: object, step: number }|null} replay 回放数据和已播放的记录数。
 * @property {number} announcedNight 已弹窗公布的最近夜晚。
 */

/** @type {PageSession|null} 当前页面对局，设置阶段为 null。 */
let session = null;
/** 当前联机对局的播放器、最新视角帧和夜晚公告进度。 */
let onlineMatch = null;
/** 房间关闭后仍可导出的裁判记录。 */
let endedReplay = null;
/** 文件读取异步完成时，与该标识比对以避免覆盖较新的选择。 */
let importRevision = 0;
/** 对局记录弹窗当前显示的页面。 */
let historyTab = HISTORY_TAB.Speech;
/** 已载入的玩法规则配置。 */
let ruleGuides = null;
/** 供界面初次加载及规则按钮共用的请求。 */
let ruleGuideRequest = null;
/** 房主尚未提交的 AI 选座，真人座为空。 */
let aiUserIds = [];
/** 已关闭语音的 AI 账号，避免调整座位时继承别人的开关。 */
const mutedAI = new Set();
let asrId;
/** 录音与当次发言请求绑定。 */
let recorder = null;
let recordingKey = null;

/** 提示设置、回放或玩家操作的错误。 */
function showError(id, error = null) {
  const target = byId(id);
  target.hidden = error === null;
  target.textContent = error === null ? "" : error instanceof Error ? error.message : String(error);
}

/** 根据人数、真人占座及角色的 SDK 可用性刷新房主选项。 */
function renderAISeats(current, fill = false) {
  const field = byId("ai-settings");
  field.hidden = !online.aiEnabled || byId("match-settings").disabled;
  if (field.hidden) {
    aiUserIds = [];
    mutedAI.clear();
    asrId = undefined;
    return;
  }
  if (current) {
    asrId = current.asrId;
    mutedAI.clear();
    current.aiUserIds?.forEach((id, i) => {
      if (id && current.aiVoices?.[i] === false) mutedAI.add(id);
    });
  }
  const users = online.aiUsers.filter(user => user.modes.includes(modePicker.value));
  const draft = current ? current.aiUserIds ?? [] : aiUserIds;
  const reserved = index => {
    const member = online.room?.seats[index];
    return (!online.room && index === 0) || (member?.name && !member.ai);
  };
  aiUserIds = Array.from({ length: Number(countPicker.value) }, (_, i) => reserved(i) ? null : draft[i] ?? null);
  const available = users.filter(user => !aiUserIds.includes(user.id));
  if (fill) {
    for (let i = 0; i < aiUserIds.length && available.length; i++) {
      if (!reserved(i) && !aiUserIds[i]) aiUserIds[i] = available.shift().id;
    }
  }
  const rows = [];
  aiUserIds.forEach((selected, i) => {
    if (reserved(i)) return;
    const row = element("label", "setting-row");
    const picker = element("select");
    picker.dataset.aiSeat = String(i);
    picker.add(new Option("等待真人", ""));
    for (const user of online.aiUsers) {
      const usable = users.includes(user);
      const option = new Option(usable ? user.name : `${user.name}（无可用连接）`, String(user.id));
      option.disabled = !usable || (user.id !== selected && aiUserIds.includes(user.id));
      picker.add(option);
    }
    if (selected && !online.aiUsers.some(user => user.id === selected)) {
      picker.add(new Option("角色已失效，请重选", String(selected)));
    }
    picker.value = String(selected ?? "");
    row.append(element("span", "", `${i + 1} 号座`), picker);
    const user = online.aiUsers.find(user => user.id === selected);
    rows.push(withVoiceToggle(row, user, i, !mutedAI.has(selected), true));
  });
  renderGameASR(online.asrEntries, asrId, aiUserIds.some(Boolean), true);
  byId("ai-help").textContent = users.length
    ? "AI 行动、语音识别和合成会使用相应的模型额度。"
    : "暂无可用 AI，请先为 AI 用户配置本玩法支持的模型连接。";
  byId("ai-seats").replaceChildren(...rows);
  byId("fill-ai-seats").disabled = !available.length || !aiUserIds.some((id, i) => !id && !reserved(i));
}

/** 更新人数选项，并保持阿瓦隆附加恶方角色在人数允许的范围内。 */
function renderSettings(current = null) {
  if (current) {
    modePicker.value = current.mode;
    if (current.mode === MODE.Avalon) {
      for (const input of rolePickers) input.checked = current.optionalRoles.includes(input.value);
    }
  }
  const mode = modePicker.value;
  const config = MODES[mode];
  if (countPicker.dataset.mode !== mode) {
    countPicker.dataset.mode = mode;
    const choices = Array.from({ length: config.max - config.min + 1 }, (_, index) => {
      const value = config.min + index;
      return new Option(`${value} 人`, String(value));
    });
    countPicker.replaceChildren(...choices);
    countPicker.value = String(config.defaultCount);
  }
  if (current) countPicker.value = String(current.playerCount);

  byId("match-settings").disabled = Boolean(session || (online.room && (!online.room.host || online.room.matchId)));
  renderAISeats(current);
  optionalRolesField.hidden = optionalRolesField.disabled = mode !== MODE.Avalon;
  if (mode === MODE.Avalon) {
    const limit = getOptionalEvilLimit(Number(countPicker.value));
    const evilChoices = rolePickers.filter((option) => isOptionalEvil(option.value));
    const selected = evilChoices.filter((option) => option.checked);
    for (const option of selected.slice(limit)) option.checked = false;
    for (const option of evilChoices) option.disabled = selected.length >= limit && !option.checked;
  }
  const roles = readSettings().optionalRoles;
  const lineup = new Map();
  for (const role of config.buildDeck(Number(countPicker.value), roles)) {
    lineup.set(role, (lineup.get(role) ?? 0) + 1);
  }
  const pairs = [...lineup].map(([role, count]) => {
    const pair = element("div", "faction-card");
    pair.dataset.faction = config.getFaction(role);
    pair.append(element("dt", "", ROLE_LABEL[role]), element("dd", "", count));
    return pair;
  });
  byId("rule-lineup").replaceChildren(...pairs);
  byId("rule-factions").replaceChildren(createFactionLegend(mode));
  renderRuleSummary();
}

/** 更新设置侧栏中的当前玩法简述。 */
function renderRuleSummary() {
  byId("rule-note").textContent = ruleGuides?.[modePicker.value]?.summary ?? "";
}

/** 读取两款玩法的静态说明，失败时可从规则按钮重试。 */
function loadRuleGuides() {
  if (ruleGuideRequest === null) {
    ruleGuideRequest = fetch(RULE_GUIDE_URL).then((response) => {
      if (!response.ok) throw new Error("规则说明加载失败。");
      return response.json();
    }).then((guides) => {
      ruleGuides = guides;
      renderRuleSummary();
      return guides;
    }).catch((error) => {
      ruleGuideRequest = null;
      throw error;
    });
  }
  return ruleGuideRequest;
}

/** 打开与当前玩法对应的规则说明。 */
async function openRules() {
  const mode = modePicker.value;
  rulesDialog.dataset.mode = mode;
  const guide = ruleGuides?.[mode];
  renderRuleGuide(mode, guide, "正在载入规则说明…");
  rulesDialog.showModal();
  if (guide) return;

  try {
    const guides = await loadRuleGuides();
    if (rulesDialog.open && rulesDialog.dataset.mode === mode) renderRuleGuide(mode, guides[mode], "暂无规则说明。");
  } catch {
    if (rulesDialog.open && rulesDialog.dataset.mode === mode) renderRuleGuide(mode, null, "规则说明加载失败，请重新打开。");
  }
}

/** 读取设置栏及其对应的固定座位。 */
function readSettings() {
  const mode = modePicker.value;
  return {
    mode,
    playerIds: createPlayerIds(Number(countPicker.value)),
    optionalRoles: mode === MODE.Avalon ? rolePickers.filter((option) => option.checked).map((option) => option.value) : [],
  };
}

/** 将当前表单转换成房主可提交的设置。 */
function roomSettings() {
  const { mode, playerIds, optionalRoles } = readSettings();
  const base = { mode, playerCount: playerIds.length, optionalRoles };
  if (!aiUserIds.some(Boolean)) return base;
  const aiVoices = aiUserIds.map(id => Boolean(id && !mutedAI.has(id)));
  return { ...base, aiUserIds, aiVoices, asrId };
}

/** 判断表单配置与服务端确认的配置是否一致。 */
function sameSettings(left, right) {
  return left?.mode === right.mode && left.playerCount === right.playerCount
    && left.asrId === right.asrId
    && Array.from({ length: right.playerCount }, (_, i) => left.aiUserIds?.[i] ?? null)
      .every((id, i) => id === (right.aiUserIds?.[i] ?? null)
        && (!id || (left.aiVoices?.[i] ?? true) === (right.aiVoices?.[i] ?? true)))
    && left.optionalRoles.length === right.optionalRoles.length && left.optionalRoles.every((role) => right.optionalRoles.includes(role));
}

/** 在回放中绑定被查看座位的 Input。 */
function bindView(match, viewerId) {
  match.binding?.inputHandle.cancel();
  match.viewerId = viewerId;
  match.binding = null;
  if (viewerId === null) return;
  const { game, configuration: { mode } } = match;
  const { Input } = MODES[mode];
  const input = new Input();
  const inputHandle = game.registerInput(input, viewerId);
  match.binding = { input, inputHandle };
}

/** 安装本地回放，初次导入时从旁观视角开始。 */
function installSession(game, configuration, replay, viewerId) {
  voice.reset();
  replay.clips = new Map();
  session?.binding?.inputHandle.cancel();
  session = { game, configuration, seats: createSeats(configuration.playerIds, [], replay.dataset.aiNames), replay, binding: null, viewerId, lastSpeech: null, announcedNight: 0 };
  bindView(session, viewerId);
  renderSettings({ ...configuration, playerCount: configuration.playerIds.length });
  showError("action-error");
  showError("control-error");
  refresh();
}

/** 把已按权限过滤的行动提示转换成桌面信息。 */
function turnView(turn) {
  const visibleActor = turn?.playerId ?? null;
  const visibleSpeaker = turn?.type === DEDUCTION_SPEAK ? visibleActor : null;
  const actionPrompt = visibleSpeaker !== null ? "发言" : turn ? describePublicAction(turn) : "";
  return { visibleActor, visibleSpeaker, actionPrompt };
}

/** 联机读取已绑定快照，只有导入回放可在本地推导各个视角。 */
function readView() {
  const room = online.room;
  if (room && onlineMatch) {
    const { game, frame } = onlineMatch;
    return {
      mode: room.settings.mode, state: room.spectator ? frame.state : game.getState(room.seat),
      seats: createSeats(room.seats.map(({ id }) => id), room.seats), viewerId: room.seat,
      activeActor: frame.state.self?.request ? room.seat : frame.turn?.playerId ?? null,
      ...turnView(frame.turn), privateAction: frame.privateAction, lastSpeech: frame.lastSpeech,
      replaying: false, sessionActive: true, onlineRoom: room,
      clips: onlineMatch.clips, replayVoice: clip => voice.replay(clip.id),
    };
  }
  if (!session) {
    const { mode, playerIds, optionalRoles } = room
      ? { ...room.settings, playerIds: room.seats.map(({ id }) => id) } : readSettings();
    const game = new MODES[mode].Game({ playerIds, optionalRoles });
    return {
      mode, seats: createSeats(playerIds, room?.seats), viewerId: room?.seat ?? null, state: game.getState(room?.seat ?? null),
      activeActor: null, visibleActor: null, visibleSpeaker: null, actionPrompt: "", privateAction: false,
      lastSpeech: null, replaying: false, sessionActive: false, onlineRoom: room,
    };
  }
  const { configuration: { mode, playerIds }, game, seats, viewerId, binding, lastSpeech } = session;
  const state = viewerId === null ? game.getObserverState() : binding.input.getState();
  const pending = findDeductionTurn(mode, state.phase, playerIds, (id) => game.getState(id).self?.request ?? null);
  return {
    mode, state, seats, viewerId, activeActor: pending?.playerId ?? null,
    ...turnView(pending && describeDeductionTurn(mode, state, pending)), privateAction: isPrivateDeductionPhase(mode, state.phase),
    lastSpeech, replaying: true, sessionActive: true, onlineRoom: null,
    clips: session.replay.clips, replayVoice: clip => voice.receive({ clip, manual: true }),
  };
}

/** 仅在真人获得发言请求时开放录音，保留提交失败后的重录机会。 */
function syncRecorder(view) {
  const body = byId("player-actions");
  const key = body.dataset.request ?? null;
  if (recordingKey === key) return;
  recorder?.dispose();
  recorder = null;
  recordingKey = key;
  const request = view.state.self?.request;
  if (!key || request?.type !== DEDUCTION_SPEAK) return;
  const { aiUserIds, asrId } = view.onlineRoom.settings;
  if (aiUserIds?.some(Boolean) && !asrId) {
    body.append(element("p", "muted", "本局未选择语音识别连接，请使用文字发言。"));
    return;
  }
  recorder = mountRecorder(body, online, DEDUCTION_REQUEST.Voice, request.id, error => showError("action-error", error));
  const privateChat = request.channel === DeductionSpeechChannel.Private;
  const audience = privateChat ? "仅本次私聊成员可收听。" : "所有玩家和观众均可收听。";
  const recognition = aiUserIds?.some(Boolean) ? "录音将发送至百炼转写。" : "";
  body.append(element("p", "muted", audience + recognition));
}

/** 同步页面及手动回放控制。 */
function refresh() {
  const view = readView();
  renderDeductionView(view, {
    onSwitch: switchView,
    onDecision: (decision, requestId) => submitDecision(decision, requestId),
  });
  syncRecorder(view);
  showError("voice-warning", onlineMatch?.frame.voiceWarning ?? null);
  if (history.open) renderDeductionHistory(view, historyTab);
  const room = online.room;
  const editable = Boolean(room?.host && !room.matchId);
  const saved = !room || sameSettings(roomSettings(), room.settings);
  const count = onlineMatch?.frame.aiFallbackCount;
  byId("ai-status").hidden = !count;
  byId("ai-status").textContent = count ? `AI 未返回有效操作，已由系统代行 ${count} 次。` : "";
  byId("save-room-settings").hidden = !editable;
  byId("save-room-settings").disabled = saved;
  byId("start-game").disabled = !editable || !saved || room.seats.some(({ online }) => !online);
  byId("export-game").disabled = !(onlineMatch?.frame.canExport || endedReplay);
  byId("import-replay").disabled = room !== null;
  byId("return-settings").hidden = session === null;
  byId("open-history").disabled = !view.sessionActive;
  const replay = session?.replay;
  byId("replay-controls").hidden = replay == null;
  if (replay) {
    byId("replay-progress").textContent = `回放进度 ${replay.step} / ${replay.dataset.actions.length}${session.game.isReplayFinished ? " · 已结束" : ""}`;
    byId("step-replay").disabled = session.game.isReplayFinished;
    byId("rewind-replay").disabled = replay.step === 0;
  }
  const latestNight = view.state.nightResults?.at(-1);
  const match = onlineMatch ?? session;
  if (match && latestNight && latestNight.round > match.announcedNight) {
    match.announcedNight = latestNight.round;
    renderNightResult(latestNight, view.seats);
    if (!nightDialog.open) nightDialog.showModal();
  }
}

/** 视角切换只改已注册座位，裁判状态保持不变。 */
function switchView(id) {
  if (!session || id === session.viewerId) return;
  voice.reset();
  bindView(session, id);
  showError("action-error");
  refresh();
}

/** 读取一条已接受的发言，用当前视角的可见记录决定是否在圆桌展示。 */
function rememberSpeech(game, playerId, decision) {
  return decision?.type === DEDUCTION_SPEAK ? game.getState(playerId).speechHistory.at(-1) ?? null : null;
}

/** 将本座位的输入交给服务端裁判，等待下一帧。 */
function submitDecision(decision, requestId) {
  if (!onlineMatch || nightDialog.open) return;
  online.send(DEDUCTION_REQUEST.Move, { matchId: online.room.matchId, decision, requestId });
}

/** 下载可重新载入的裁判回放数据。 */
function downloadReplay(dataset) {
  const blob = new Blob([JSON.stringify(dataset, null, 2)], { type: JSON_MEDIA_TYPE });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${dataset.gameId}-replay.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS);
}

/** 读取文件后验证玩法及数据格式，成功时再替换当前对局。 */
async function importReplay(file) {
  if (online.room) return;
  const revision = ++importRevision;
  try {
    const dataset = JSON.parse(await file.text());
    if (revision !== importRevision) return;
    const mode = dataset?.gameId;
    if (!Object.hasOwn(MODES, mode)) throw new TypeError("文件不是狼人杀或阿瓦隆的回放数据。");
    let audioBytes = 0;
    for (const action of dataset.actions) {
      if (!action?.audio) continue;
      if (action.decision?.type !== DEDUCTION_SPEAK) throw new Error("回放中的语音必须对应发言。");
      audioBytes += validateGameAudio(action.audio).byteLength;
      if (audioBytes > GAME_AUDIO.maxMatchBytes) throw new Error("回放语音超出本局容量上限。");
    }
    const game = MODES[mode].Game.createReplay(dataset);
    const optionalRoles = mode === MODE.Avalon ? dataset.options.optionalRoles ?? [] : [];
    const configuration = { mode, playerIds: dataset.playerIds, optionalRoles };
    installSession(game, configuration, { dataset, step: 0 }, null);
  } catch (error) {
    if (revision === importRevision) showError("control-error", error);
  }
}

/** 每次点击恰好应用一条回放记录。 */
function advanceReplay() {
  if (!session?.replay || nightDialog.open) return;
  const { game, replay } = session;
  try {
    if (!game.advanceReplay()) return;
    const action = replay.dataset.actions[replay.step];
    replay.step += 1;
    session.lastSpeech = rememberSpeech(game, action.playerId, action.decision);
    if (action.audio && session.lastSpeech) {
      const speech = session.lastSpeech;
      const clip = { ...speech, audio: action.audio, label: session.seats.get(speech.playerId).label };
      replay.clips.set(speech.requestId, clip);
      // 全知回放也只持有导出者有权收到的音频，切换到玩家视角后再按该座位过滤。
      if (session.viewerId === null || session.binding.input.getState().speechHistory.at(-1)?.requestId === speech.requestId) {
        voice.receive({ clip });
      }
    }
    showError("control-error");
    refresh();
  } catch (error) {
    showError("control-error", error);
  }
}

/** 重建回放起点并保留观看座位。 */
function rewindReplay() {
  if (!session?.replay) return;
  const { configuration, replay: { dataset }, viewerId } = session;
  try {
    const game = MODES[configuration.mode].Game.createReplay(dataset);
    installSession(game, configuration, { dataset, step: 0 }, viewerId);
  } catch (error) {
    showError("control-error", error);
  }
}

/** 退出实时或回放对局，保留当前设置供下一局调整。 */
function returnToSettings() {
  voice.reset();
  importRevision += 1;
  session.binding?.inputHandle.cancel();
  session = null;
  showError("control-error");
  showError("action-error");
  renderSettings();
  refresh();
}

/** 应用服务端确认的设置与座位，首次入房时退出本地回放。 */
function receiveRoom(room, previous) {
  // 观众进出只更新大厅数量，保留玩家正在编辑的发言和队伍选择。
  if (room.matchId && room.matchId === previous?.matchId && room.finished === previous.finished
    && room.spectators !== previous.spectators) return;
  importRevision += 1;
  session?.binding?.inputHandle.cancel();
  session = null;
  if (previous?.id !== room.id) {
    endedReplay = null;
    voice.reset();
  }
  if (previous?.matchId !== room.matchId) onlineMatch = null;
  if (!previous || !sameSettings(previous.settings, room.settings)) renderSettings(room.settings);
  else renderSettings();
  showError("control-error");
  refresh();
}

/** 用当前座位的服务端帧推进只读播放器。 */
function receiveState(frame) {
  const { settings, seats, seat } = online.room;
  const starting = onlineMatch === null;
  const game = online.room.spectator ? null : onlineMatch?.game
    ?? new MODES[settings.mode].Game({ playerIds: seats.map(({ id }) => id), optionalRoles: settings.optionalRoles });
  game?.applyNetworkState(seat, frame.state);
  const clips = new Map((frame.voiceClips ?? []).map(clip => [clip.requestId, clip]));
  onlineMatch = { game, frame, clips, announcedNight: onlineMatch?.announcedNight ?? 0 };
  if (starting) collapseGameControls();
  showError("action-error");
  showError("control-error");
  refresh();
}

/** 房间关闭或断线后清理对局视图，保留可导出的终局记录。 */
function leaveRoom(event) {
  voice.reset();
  mutedAI.clear();
  asrId = undefined;
  if (event.dataset) endedReplay = event.dataset;
  onlineMatch = null;
  aiUserIds = [];
  if (nightDialog.open) nightDialog.close();
  renderSettings();
  showError("control-error", event.message ?? null);
  refresh();
}

const online = new DeductionOnline({ room: receiveRoom, state: receiveState, left: leaveRoom, replay: downloadReplay,
  voice: message => voice.receive(message),
  settings: roomSettings,
  aiUsers: () => {
    if (session || onlineMatch) return;
    renderAISeats();
    refresh();
  },
  error: (error) => {
    recorder?.retry();
    showError(onlineMatch ? "action-error" : "control-error", error);
  } });
const voice = new GameVoicePlayer(online, DEDUCTION_REQUEST.ReplayVoice);
window.addEventListener("pagehide", () => {
  recorder?.dispose();
  voice.reset();
});

settings.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!byId("start-game").disabled) online.send(DEDUCTION_REQUEST.Start);
});
settings.addEventListener("change", ({ target }) => {
  if (target.id === "asr-connection") asrId = Number(target.value) || undefined;
  if (target.dataset.voiceIndex !== undefined) {
    const id = aiUserIds[Number(target.dataset.voiceIndex)];
    if (target.checked) mutedAI.delete(id);
    else mutedAI.add(id);
  }
  if (target.dataset.aiSeat) aiUserIds[Number(target.dataset.aiSeat)] = Number(target.value) || null;
  if (target.name === "deduction-mode") {
    aiUserIds = aiUserIds.map(id => online.aiUsers.some(user => user.id === id && user.modes.includes(target.value)) ? id : null);
  }
  renderSettings();
  refresh();
});
byId("fill-ai-seats").addEventListener("click", () => {
  renderAISeats(null, true);
  refresh();
});
byId("save-room-settings").addEventListener("click", () => online.send(DEDUCTION_REQUEST.Configure, { settings: roomSettings() }));
byId("return-settings").addEventListener("click", returnToSettings);
byId("export-game").addEventListener("click", () => {
  if (onlineMatch?.frame.canExport) online.send(DEDUCTION_REQUEST.Export, { matchId: online.room.matchId });
  else if (endedReplay) downloadReplay(endedReplay);
});
byId("import-replay").addEventListener("click", () => replayFile.click());
byId("step-replay").addEventListener("click", advanceReplay);
byId("rewind-replay").addEventListener("click", rewindReplay);
byId("spectate").addEventListener("click", () => switchView(null));
byId("switch-turn").addEventListener("click", () => {
  const { activeActor } = readView();
  if (activeActor !== null) switchView(activeActor);
});
replayFile.addEventListener("change", () => {
  const [file] = replayFile.files;
  replayFile.value = "";
  if (file) void importReplay(file);
});
byId("open-history").addEventListener("click", () => {
  historyTab = HISTORY_TAB.Speech;
  renderDeductionHistory(readView(), historyTab);
  history.showModal();
});
byId("open-rules").addEventListener("click", openRules);
for (const tab of Object.values(HISTORY_TAB)) {
  byId(`${tab}-tab`).addEventListener("click", () => {
    historyTab = tab;
    renderDeductionHistory(readView(), historyTab);
  });
}

if (await requireUserBar()) {
  onAuthSuccess(() => online.refreshAuthentication());
  renderSettings();
  refresh();
  initializeGamePanels("game-settings");
  void loadRuleGuides().catch(() => {});
  online.connect();
}
