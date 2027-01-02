import { bindPlayerCard } from '../../shared/player_card.js';
import { DeductionSpeechChannel } from "../../../common/games/deduction/index.js";
import { AVALON_QUEST_WIN_COUNT, AVALON_REJECTION_LIMIT, AvalonDecisionType, AvalonPhase } from "../../../common/games/deduction/avalon/index.js";
import { WEREWOLF_NIGHT_RESULT, WerewolfDecisionType, WerewolfFaction, WerewolfPhase, WerewolfPotion, WerewolfRole } from "../../../common/games/deduction/werewolf/index.js";
import { renderDecision } from "./deduction_actions.js";
import { avatar, button, byId, element } from "./deduction_dom.js";
import { ELIMINATION_LABEL, FACTION_LABEL, HISTORY_TAB, MODES, MODE, REQUEST_LABEL, ROLE_LABEL, SPEECH_LABEL } from "./deduction_page_config.js";

/** 头像围绕圆桌中心均匀排列所用的水平和垂直半径。 */
const TABLE_RADIUS_X = 39;
const TABLE_RADIUS_Y = 36;
const TABLE_CENTER = 50;

/** 狼人杀日夜徽记及可读名称。 */
const WEREWOLF_PERIOD = Object.freeze({
  Day: { id: "day", mark: "☀︎", label: "白天" },
  Night: { id: "night", mark: MODES[MODE.Werewolf].mark, label: "夜晚" },
});

/** 猎人行动沿用触发它的时段，夜间猎人的行动结束后才公布夜晚结果。 */
function getWerewolfPeriod(state) {
  switch (state.phase) {
    case WerewolfPhase.Night: return WEREWOLF_PERIOD.Night;
    case WerewolfPhase.DayDiscussion:
    case WerewolfPhase.DayVote: return WEREWOLF_PERIOD.Day;
    case WerewolfPhase.Hunter:
      return state.nightResults.at(-1)?.round === state.round ? WEREWOLF_PERIOD.Day : WEREWOLF_PERIOD.Night;
    default: return null;
  }
}

/** 用于身份列表和规则弹窗的阵营配色图例。 */
export function createFactionLegend(mode) {
  const legend = element("ul", "faction-legend");
  legend.setAttribute("aria-label", "阵营配色");
  for (const faction of MODES[mode].factions) {
    const key = element("li", "faction-card", FACTION_LABEL[faction]);
    key.dataset.faction = faction;
    legend.append(key);
  }
  return legend;
}

/** 将固定标识转换成页面上的坐席序号。 */
export function getSeatLabel(seats, id) {
  return seats.get(id)?.label ?? "—";
}

/** 为任意来源的一局根据座次建立固定的头像与显示名称。 */
export function createSeats(ids, members = [], aiNames = {}) {
  return new Map(ids.map((id, index) => {
    const member = members[index];
    const name = member?.ai ? member.name : aiNames?.[id];
    const ai = typeof name === "string" && name.length > 0;
    const label = ai ? `${index + 1} 号 · ${name} (AI)` : `${index + 1} 号座`;
    return [id, { id, index, label, ai, name: member?.name ?? name, userId: member?.userId, isAI: ai, avatarPath: member?.avatarPath }];
  }));
}

/** 构建轮次或计数卡。 */
function stat(label, value) {
  const card = element("div", "stat");
  card.append(element("dt", "", label), element("dd", "", value));
  return card;
}

/** 公开的状态标签，根据玩法展示队伍席位或玩家存活状况。 */
function seatStatus(mode, state, player, observedPlayers) {
  const revealedRole = player.role ?? observedPlayers.get(player.playerId)?.role;
  if (revealedRole) return mode === MODE.Werewolf && !player.alive ? `${ROLE_LABEL[revealedRole]} · 出局` : ROLE_LABEL[revealedRole];
  if (mode === MODE.Werewolf) return player.alive ? "存活" : "出局";
  const captain = player.playerId === state.leaderId;
  const onTeam = state.teamIds.includes(player.playerId);
  if (captain && onTeam) return "队长 · 队员";
  if (captain) return "队长";
  return onTeam ? "任务队员" : "在场";
}

/** 比对刚发生的发言与当前座位可见的最后一条记录。 */
function visibleSpeech(state, lastSpeech) {
  const speech = state.speechHistory.at(-1);
  if (!lastSpeech || !speech?.text) return null;
  return speech.requestId === lastSpeech.requestId ? speech : null;
}

/** 从已公开身份、旁观权限或个人线索推导座位标签。 */
function knownSeatIdentity(state, player, observedPlayers) {
  const self = state.self;
  const id = player.playerId;
  const revealedRole = player.role ?? observedPlayers.get(id)?.role;
  if (revealedRole) return ROLE_LABEL[revealedRole];
  if (id === self?.playerId && self.role !== null) return ROLE_LABEL[self.role];
  if (id === state.hunterId) return ROLE_LABEL[WerewolfRole.Hunter];
  if (self?.wolfTeammateIds?.includes(id)) return ROLE_LABEL[WerewolfRole.Werewolf];
  if (self?.inspections?.some(({ targetId, faction }) => targetId === id && faction === WerewolfFaction.Wolves)) {
    return ROLE_LABEL[WerewolfRole.Werewolf];
  }
  if (self?.knownEvilIds?.includes(id)) return "邪恶阵营";
  if (self?.merlinCandidateIds?.includes(id)) return "梅林候选";
  return null;
}

/** 将当前视角可见的技能结果定位到圆桌座位。 */
function getWerewolfSeatClues(state, seats) {
  const clues = new Map();
  const actions = state.observer?.actionHistory ?? state.self?.actionHistory ?? [];

  /** 为一个座位添加不重复的简短线索。 */
  function add(id, text) {
    if (id === null) return;
    if (!clues.has(id)) clues.set(id, new Set());
    clues.get(id).add(text);
  }

  for (const action of actions) {
    if (action.type === WerewolfDecisionType.Inspect) {
      add(action.targetId, `查验：${action.faction === WerewolfFaction.Wolves ? "狼人" : "好人"}`);
    }
    if (action.round !== state.round) continue;
    if (action.type === WerewolfDecisionType.WolfVote) {
      const target = seats.get(action.targetId);
      add(action.playerId, target ? `袭击 → ${target.index + 1} 号` : "袭击弃票");
      add(action.targetId, "袭击票");
    } else if (action.type === WerewolfDecisionType.Guard) {
      add(action.targetId, "守护目标");
    } else if (action.type === WerewolfDecisionType.Witch && action.potion !== null) {
      add(action.targetId, action.potion === WerewolfPotion.Save ? "解药目标" : "毒杀目标");
    }
  }
  const witch = state.self ?? state.observer?.players.find((player) => player.request?.type === WerewolfDecisionType.Witch);
  if (witch?.request?.type === WerewolfDecisionType.Witch) add(witch.request.wolfVictimId, "遭狼人袭击");
  return clues;
}

/** 圆桌只使用当前座位可见的数据绘制玩家、行动标记和发言气泡。 */
function renderTable(view, observedPlayers) {
  const { state, mode, seats, viewerId, visibleActor, visibleSpeaker, actionPrompt, privateAction, lastSpeech } = view;
  const config = MODES[mode];
  const round = mode === MODE.Werewolf ? state.round : state.questNumber;
  const won = state.winner !== null;
  const runoff = mode === MODE.Werewolf && state.runoffCandidateIds.length > 0;
  const phase = runoff
    ? (state.phase === WerewolfPhase.DayVote ? "加投表决" : "平票发言")
    : config.phases[state.phase];
  byId("board-panel").dataset.mode = mode;
  byId("board-panel").dataset.phase = state.phase;
  byId("table-title").textContent = config.title;
  byId("mode-mark").textContent = config.mark;
  const period = mode === MODE.Werewolf ? getWerewolfPeriod(state) : null;
  const emblem = byId("table-emblem");
  emblem.textContent = period?.mark ?? config.mark;
  if (period) emblem.dataset.period = period.id;
  else delete emblem.dataset.period;
  byId("table-status").textContent = `${seats.size} 人 · ${view.replaying ? "回放" : "联机"}`;
  let title = phase;
  if (won) title = `${FACTION_LABEL[state.winner]}获胜`;
  else if (visibleSpeaker !== null) title = `正在等待 ${seats.get(visibleSpeaker).index + 1} 号位玩家发言`;
  else if (privateAction && actionPrompt) title = `正在等待${actionPrompt}`;
  byId("table-phase").textContent = title;
  const turn = byId("table-actor");
  turn.hidden = visibleActor === null || visibleSpeaker !== null;
  turn.textContent = turn.hidden ? "" : `${getSeatLabel(seats, visibleActor)} · 行动中`;
  const showTeamSize = mode === MODE.Avalon && state.phase !== AvalonPhase.Assassination && !won;
  const roundLabel = mode === MODE.Werewolf ? `第 ${round} 轮` : `第 ${round} 项任务`;
  const roundDetail = period?.label ?? (showTeamSize ? `${state.teamSize} 人组队` : null);
  byId("table-round").textContent = round === 0 ? "" : [roundLabel, roundDetail].filter(Boolean).join(" · ");

  const speech = visibleSpeech(state, lastSpeech);
  const latest = byId("table-latest-message");
  latest.hidden = !speech;
  latest.textContent = speech ? `${getSeatLabel(seats, speech.playerId)} · ${speech.text}` : "";
  const seatClues = mode === MODE.Werewolf ? getWerewolfSeatClues(state, seats) : new Map();
  const items = state.players.map((player) => {
    const seat = seats.get(player.playerId);
    const angle = -Math.PI / 2 + seat.index * (2 * Math.PI / seats.size);
    const item = element("li", "table-seat");
    item.style.setProperty("--x", `${TABLE_CENTER + TABLE_RADIUS_X * Math.cos(angle)}%`);
    item.style.setProperty("--y", `${TABLE_CENTER + TABLE_RADIUS_Y * Math.sin(angle)}%`);
    item.classList.toggle("is-selected", player.playerId === viewerId);
    item.classList.toggle("is-acting", player.playerId === visibleActor);
    item.classList.toggle("is-out", player.alive === false);
    const leader = player.playerId === state.leaderId && !won;
    const teammate = (state.teamIds?.includes(player.playerId) ?? false) && !won;
    item.classList.toggle("is-on-team", teammate);
    const portrait = bindPlayerCard(avatar(seat.index, "seat-avatar", seat.avatarPath), seat.name ? seat : null);
    const name = element("span", "table-seat-name", seat.label);
    if (seat.ai) {
      name.classList.add("is-ai");
      name.title = seat.label;
    }
    item.append(portrait, name);
    const knownIdentity = knownSeatIdentity(state, player, observedPlayers);
    const identity = knownIdentity ?? (player.playerId === visibleSpeaker ? "未知" : null);
    const status = player.playerId === visibleActor ? "行动中"
      : player.alive === false ? "出局" : leader ? "队长" : teammate ? "任务队员"
      : player.playerId === viewerId && !identity ? "当前视角" : null;
    const marker = [status, identity].filter(Boolean).join(" · ");
    const clues = [...(seatClues.get(player.playerId) ?? [])];
    const notes = element("div", "table-seat-notes");
    const below = Math.sin(angle) <= 0.45;
    item.dataset.notes = below ? "below" : "above";
    if (marker) notes.append(element("span", "table-seat-marker", marker));
    if (clues.length > 0) notes.append(element("span", "table-seat-clue", clues.join(" · ")));
    if (notes.childElementCount > 0) {
      item.dataset.noteCount = String(notes.childElementCount);
      item.append(notes);
    }
    if (speech?.playerId === player.playerId) {
      const bubble = element("blockquote", "speech-bubble");
      bubble.append(element("p", "", speech.text));
      const side = Math.cos(angle);
      bubble.dataset.placement = item.dataset.notes;
      bubble.dataset.align = side < -0.45 ? "from-left" : side > 0.45 ? "from-right" : "center";
      item.classList.add("has-speech");
      item.append(bubble);
    }
    return item;
  });
  byId("table-seats").replaceChildren(...items);
}

/** 将当前座位可见的身份线索整理为简短的页面说明。 */
function identityFacts(self, seatLabel) {
  const facts = [];
  const lists = [
    ["狼人队友", self.wolfTeammateIds], ["已知邪恶", self.knownEvilIds], ["梅林候选", self.merlinCandidateIds],
  ];
  for (const [label, ids] of lists) {
    if (ids?.length > 0) facts.push(`${label} · ${ids.map(seatLabel).join("、")}`);
  }
  for (const result of self.inspections ?? []) {
    facts.push(`第 ${result.round} 夜查验 · ${seatLabel(result.targetId)} · ${FACTION_LABEL[result.faction]}`);
  }
  if (self.potions) {
    facts.push(`解药 ${self.potions.antidote ? "可用" : "已用"} · 毒药 ${self.potions.poison ? "可用" : "已用"}`);
  }
  if (self.lastGuardTargetId !== null && self.lastGuardTargetId !== undefined) {
    facts.push(`最近守护 · ${seatLabel(self.lastGuardTargetId)}`);
  }
  return facts;
}

/** 显示当前座位的私有身份，旁观及发牌之前显示空状态。 */
function renderIdentity({ state, seats, viewerId, onlineRoom }) {
  const card = byId("player-identity");
  if (onlineRoom?.spectator) {
    card.replaceChildren(element("span", "identity-seat", "观战席"), element("strong", "", "仅显示公共信息"));
    return;
  }
  if (state.observer) {
    card.replaceChildren(element("strong", "", "全知旁观"), element("span", "identity-seat", "查看回放文件中的身份、发言和行动记录"));
    return;
  }
  const self = state.self;
  if (!self || self.role === null) {
    const text = viewerId === null ? "旁观视角" : getSeatLabel(seats, viewerId);
    card.replaceChildren(element("span", "identity-seat", text), element("strong", "", state.phase === "ready" ? "身份待分配" : "公开信息"));
    return;
  }
  const label = (id) => getSeatLabel(seats, id);
  const headline = element("div", "identity-headline");
  headline.append(avatar(seats.get(viewerId).index, "mini-avatar"));
  const role = element("div", "identity-role");
  role.append(element("span", "identity-seat", label(viewerId)), element("strong", "", ROLE_LABEL[self.role]));
  headline.append(role);
  const list = element("ul", "identity-facts");
  for (const fact of identityFacts(self, label)) list.append(element("li", "", fact));
  card.replaceChildren(headline, element("span", "identity-faction", FACTION_LABEL[self.faction]), list);
}

/** 显示任务积分或公开的存活统计。 */
function renderStats({ mode, state }) {
  let stats;
  if (mode === MODE.Werewolf) {
    const alive = state.players.filter((player) => player.alive).length;
    stats = [stat("存活", alive), stat("出局", state.players.length - alive)];
  } else {
    const passed = state.quests.filter((quest) => quest.success).length;
    stats = [stat("任务成功", `${passed} / ${AVALON_QUEST_WIN_COUNT}`), stat("任务失败", `${state.quests.length - passed} / ${AVALON_QUEST_WIN_COUNT}`)];
    if (state.rejectedTeams > 0) stats.push(stat("连续否决", `${state.rejectedTeams} / ${AVALON_REJECTION_LIMIT}`));
  }
  byId("match-stats").replaceChildren(...stats);
}

/** 根据公私阶段和当前视角显示同一个行动座位。 */
function renderTurn({ mode, state, seats, viewerId, activeActor, visibleActor, actionPrompt, replaying }) {
  const phase = MODES[mode].phases[state.phase];
  const result = state.winner !== null ? `${FACTION_LABEL[state.winner]}获胜` : null;
  const label = visibleActor === null ? result ?? (actionPrompt ? `正在等待${actionPrompt}` : phase) : getSeatLabel(seats, visibleActor);
  let note = "";
  if (visibleActor !== null) {
    note = actionPrompt || phase;
  } else if (activeActor !== null) {
    note = "切换到行动座位可查看操作。";
  } else if (replaying && state.phase === "ready") {
    note = "点击「下一步」开始发牌。";
  }
  byId("turn-player").textContent = label;
  byId("turn-note").textContent = note;
  const handoff = byId("switch-turn");
  handoff.hidden = !replaying || activeActor === null || activeActor === viewerId;
}

/** 构建可切换的玩家列表和旁观入口。 */
function renderSeats(view, onSwitch, observedPlayers) {
  const { mode, state, seats, viewerId, visibleActor, replaying, onlineRoom, sessionActive } = view;
  byId("spectate").hidden = !replaying || viewerId === null;
  const items = state.players.map((player) => {
    const seat = seats.get(player.playerId);
    const selected = seat.id === viewerId;
    const item = element("li", "seat-list-item");
    item.classList.toggle("is-selected", selected);
    item.classList.toggle("is-acting", seat.id === visibleActor);
    const details = element("div", "seat-details");
    const member = onlineRoom?.seats[seat.index];
    const name = member?.name && !seat.ai ? `${seat.label} · ${member.name}${selected ? "（你）" : ""}` : seat.label;
    const status = onlineRoom && !sessionActive ? (member?.name ? "已入座" : "空座") : seatStatus(mode, state, player, observedPlayers);
    details.append(element("strong", "", name), element("small", "", status));
    item.append(bindPlayerCard(avatar(seat.index, "mini-avatar", seat.avatarPath), seat.name ? seat : null), details);
    if (replaying) {
      const switcher = button(selected ? "当前" : "切换", () => onSwitch(seat.id), "button button-small seat-switch");
      switcher.setAttribute("aria-label", selected ? `${seat.label}当前视角` : `切换到 ${seat.label}`);
      switcher.disabled = selected;
      item.append(switcher);
    }
    return item;
  });
  byId("seat-list").replaceChildren(...items);
}

/** 根据操作权和模式显示交互控件或对应的等待说明。 */
function renderActions(view, onDecision) {
  const { state, seats, sessionActive, replaying, viewerId, activeActor, visibleActor, onlineRoom } = view;
  const seatLabel = (id) => getSeatLabel(seats, id);
  byId("action-view").textContent = state.observer ? "全知旁观" : viewerId === null ? "旁观视角" : `${seatLabel(viewerId)}视角`;
  const body = byId("player-actions");
  if (!replaying && activeActor !== null && activeActor === viewerId && state.self?.request) {
    // 房间成员变化不应中断尚未发出的录音或重建发言表单。
    const key = JSON.stringify([onlineRoom.matchId, state.self.request.id]);
    if (body.dataset.request === key) return;
    body.dataset.request = key;
    body.replaceChildren(renderDecision(state.self.request, seatLabel, onDecision));
    return;
  }
  delete body.dataset.request;
  let message;
  if (replaying) message = "使用下方「下一步」播放一条发言或操作。";
  else if (!sessionActive) message = onlineRoom ? "等待房主开局。" : "创建或加入房间后开始对局。";
  else if (state.winner !== null) message = "可在对局记录中回顾发言和投票结果。";
  else if (visibleActor !== null) message = `等待 ${seatLabel(visibleActor)}操作。`;
  else message = "请等待当前行动结束。";
  const wait = element("div", "action-empty");
  wait.append(element("p", "", message));
  body.replaceChildren(wait);
}

/** 将当前完整视图同步到设置旁的身份卡、圆桌、状态栏和操作区。 */
export function renderDeductionView(view, { onSwitch, onDecision }) {
  const observedPlayers = new Map(view.state.observer?.players.map((player) => [player.playerId, player]));
  renderTable(view, observedPlayers);
  renderIdentity(view);
  renderStats(view);
  renderTurn(view);
  renderSeats(view, onSwitch, observedPlayers);
  renderActions(view, onDecision);
}

/** 将当前可见的发言按实际顺序显示在记录弹窗。 */
function speechRecords(view) {
  return view.state.speechHistory.map((speech) => {
    const item = element("li", "history-item");
    const channel = speech.channel === DeductionSpeechChannel.Private ? " · 私聊" : "";
    const label = `${getSeatLabel(view.seats, speech.playerId)} · 第 ${speech.round} 轮 · ${SPEECH_LABEL[speech.topic]}${channel}`;
    const heading = element("div", "voice-history");
    heading.append(element("strong", "", label));
    const clip = view.clips?.get(speech.requestId);
    if (clip) heading.append(button("重播语音", () => view.replayVoice(clip), "button button-small"));
    item.append(heading, element("p", "", speech.text ?? "跳过发言"));
    return item;
  });
}

/** 根据公开快照生成逐轮任务、组队票和终局结果。 */
function avalonResults(state, label) {
  const records = [];
  for (let round = 1; round <= state.questNumber; round += 1) {
    for (const vote of state.teamVotes.filter((entry) => entry.questNumber === round)) {
      const details = vote.votes.map(({ playerId, approved }) => `${label(playerId)} ${approved ? "同意" : "否决"}`);
      records.push([`任务 ${round} · 队伍${vote.approved ? "通过" : "未通过"}`,
        `${label(vote.leaderId)}提名 ${vote.teamIds.map(label).join("、")}。${details.join("，")}。`]);
    }
    const quest = state.quests.find((entry) => entry.questNumber === round);
    if (quest) records.push([`任务 ${round} · ${quest.success ? "成功" : "失败"}`, `${quest.failCount} 张失败票 · 失败门槛 ${quest.failsRequired} 张`]);
  }
  if (state.assassination) {
    const { assassinId, targetId, hit } = state.assassination;
    records.push([hit ? "刺中梅林" : "刺杀失手", `${label(assassinId)}选择了 ${label(targetId)}。`]);
  }
  return records;
}

/** 根据公开快照生成逐轮放逐票与出局结果。 */
function werewolfResults(state, label) {
  const records = [];
  for (let round = 1; round <= state.round; round += 1) {
    const deaths = state.eliminations.filter((entry) => entry.round === round);
    const votes = state.dayVotes.filter((entry) => entry.round === round);
    const night = deaths.filter((entry, index) => entry.source === "night" || (entry.source === "hunt" && deaths[index - 1]?.source === "night"));
    const outcome = state.nightResults.find((entry) => entry.round === round);
    if (outcome?.deadIds.length === 0) records.push([`第 ${round} 夜 · 平安夜`, describeNightResult(outcome, label)]);
    for (const death of night) records.push([`第 ${round} 轮 · ${ELIMINATION_LABEL[death.source]}`, label(death.playerId)]);
    for (const vote of votes) {
      const result = vote.exiledId ? `${label(vote.exiledId)}被放逐` : vote.leadingIds.length > 1 ? "平票" : "无人获得有效票";
      const selections = vote.votes.map(({ playerId, targetId }) => `${label(playerId)} → ${targetId === null ? "弃票" : label(targetId)}`);
      records.push([`第 ${round} 轮 · ${vote.runoff ? "加投" : "放逐投票"} · ${result}`, selections.join("，")]);
    }
    for (const death of deaths.filter((entry) => !night.includes(entry))) {
      if (death.source !== "exile") records.push([`第 ${round} 轮 · ${ELIMINATION_LABEL[death.source]}`, label(death.playerId)]);
    }
  }
  return records;
}

/** 用可见的技能记录展示实际发生的效果或选项。 */
function describeWerewolfAction(action, seatLabel) {
  const target = seatLabel(action.targetId);
  switch (action.type) {
    case WerewolfDecisionType.Inspect: return `${target} · ${FACTION_LABEL[action.faction]}`;
    case WerewolfDecisionType.Guard: return action.targetId === null ? "空守" : `守护 ${target}`;
    case WerewolfDecisionType.Hunt: return action.targetId === null ? "放弃开枪" : `对 ${target} 开枪`;
    case WerewolfDecisionType.Witch:
      if (action.potion === WerewolfPotion.Save) return `对 ${target} 使用解药`;
      if (action.potion === WerewolfPotion.Poison) return `对 ${target} 使用毒药`;
      return "未用药";
    default: return action.targetId === null ? "弃票" : `投给 ${target}`;
  }
}

/** 描述当前阿瓦隆座位自己提交的选项。 */
function describeAvalonAction(action, seatLabel) {
  switch (action.type) {
    case AvalonDecisionType.ProposeTeam: return action.value.map(seatLabel).join("、");
    case AvalonDecisionType.TeamVote: return action.value ? "同意队伍" : "否决队伍";
    case AvalonDecisionType.QuestVote: return action.value ? "任务成功票" : "任务失败票";
    default: return seatLabel(action.value);
  }
}

/** 根据裁判已经过滤的操作记录生成行动历史。 */
function actionRecords(view, seatLabel) {
  const describe = view.mode === MODE.Werewolf ? describeWerewolfAction : describeAvalonAction;
  const actions = view.state.observer?.actionHistory ?? view.state.self?.actionHistory ?? [];
  return actions.map((action) => action.type === WEREWOLF_NIGHT_RESULT
    ? [`第 ${action.round} 夜 · 夜晚结果`, describeNightResult(action, seatLabel)]
    : [`第 ${action.round} 轮 · ${seatLabel(action.playerId)} · ${REQUEST_LABEL[action.type]}`, describe(action, seatLabel)]);
}

/** 渲染记录弹窗，发言和行动都来自已选视角。 */
export function renderDeductionHistory(view, tab) {
  byId("history-view").textContent = view.onlineRoom?.spectator ? "观战席 · 公开记录"
    : view.state.observer ? "全知旁观" : `${getSeatLabel(view.seats, view.viewerId)}视角`;
  for (const name of Object.values(HISTORY_TAB)) byId(`${name}-tab`).setAttribute("aria-pressed", String(name === tab));
  const list = element("ol", "history-list");
  const target = byId("history-content");
  const empty = {
    [HISTORY_TAB.Speech]: "当前视角暂无发言记录。",
    [HISTORY_TAB.Actions]: "当前视角暂无行动记录。",
    [HISTORY_TAB.Results]: "暂无公开结算结果。",
  };
  if (tab === HISTORY_TAB.Speech) {
    list.append(...speechRecords(view));
  } else {
    const label = (id) => getSeatLabel(view.seats, id);
    const results = view.mode === MODE.Avalon ? avalonResults : werewolfResults;
    const records = tab === HISTORY_TAB.Actions ? actionRecords(view, label) : results(view.state, label);
    for (const [heading, detail] of records) {
      const item = element("li", "history-item");
      item.append(element("strong", "", heading), element("p", "", detail));
      list.append(item);
    }
  }
  target.replaceChildren(list.childElementCount ? list : element("p", "muted", empty[tab]));
}

/** 公开描述当晚结果，避免泄露出局原因。 */
function describeNightResult(result, seatLabel) {
  return result.deadIds.length === 0 ? "平安夜，无事发生。" : `${result.deadIds.map(seatLabel).join("、")}出局。`;
}

/** 为每个已结算的夜晚生成一次公告。 */
export function renderNightResult(result, seats) {
  const title = (id) => getSeatLabel(seats, id);
  byId("night-title").textContent = `第 ${result.round} 夜结果`;
  const body = byId("night-content");
  const summary = element("p", "night-summary", describeNightResult(result, title));
  const portraits = element("div", "night-portraits");
  for (const id of result.deadIds) {
    const portrait = avatar(seats.get(id).index, "mini-avatar", seats.get(id).avatarPath);
    const seat = element("div", "night-seat");
    seat.append(portrait, element("span", "", title(id)));
    portraits.append(seat);
  }
  body.replaceChildren(summary, portraits);
}

/** 把规则配置的标题和文本渲染到说明弹窗。 */
export function renderRuleGuide(mode, guide, message) {
  const config = MODES[mode];
  byId("rules-title").textContent = `${config.title}规则说明`;
  const content = byId("rules-content");
  if (!guide) {
    content.replaceChildren(element("p", "muted", message));
    return;
  }
  content.replaceChildren(...[["游戏流程", guide.rules, false], ["身份与能力", guide.roles, true]].map(([heading, entries, showFactions]) => {
    const section = element("section", "rules-group");
    const list = element("dl", "guide-list");
    for (const { role, title: name, text } of entries) {
      const entry = element("div", "history-item");
      if (role) {
        entry.classList.add("faction-card");
        entry.dataset.faction = config.getFaction(role);
      }
      entry.append(element("dt", "", name), element("dd", "", text));
      list.append(entry);
    }
    section.append(element("h3", "", heading));
    if (showFactions) section.append(createFactionLegend(mode));
    section.append(list);
    return section;
  }));
}
