import { DEDUCTION_SPEAK } from "../../../common/games/deduction/index.js";
import {
  AVALON_DEFAULT_PLAYERS, AVALON_MAX_PLAYERS, AVALON_MIN_PLAYERS,
  AvalonDecisionType, AvalonFaction, AvalonGame, AvalonGameInput, AvalonPhase, AvalonRole, AvalonSpeechTopic,
} from "../../../common/games/deduction/avalon/index.js";
import { createAvalonDeck, getAvalonFaction } from "../../../common/games/deduction/avalon/avalon_rules.js";
import {
  WEREWOLF_DEFAULT_PLAYERS, WEREWOLF_MAX_PLAYERS, WEREWOLF_MIN_PLAYERS,
  WerewolfDecisionType, WerewolfElimination, WerewolfFaction, WerewolfGame, WerewolfGameInput,
  WerewolfPhase, WerewolfRole, WerewolfSpeechTopic,
} from "../../../common/games/deduction/werewolf/index.js";
import { createWerewolfDeck, getWerewolfFaction } from "../../../common/games/deduction/werewolf/werewolf_rules.js";

/** 页面可选择的玩法。 */
export { DEDUCTION_MODE as MODE } from "../../../common/games/deduction/deduction_online_protocol.js";
import { DEDUCTION_MODE as MODE } from "../../../common/games/deduction/deduction_online_protocol.js";

/** 玩法模块、人数范围及规则简介。 */
export const MODES = Object.freeze({
  [MODE.Werewolf]: {
    title: "狼人杀", mark: "☾", Game: WerewolfGame, Input: WerewolfGameInput,
    min: WEREWOLF_MIN_PLAYERS, max: WEREWOLF_MAX_PLAYERS, defaultCount: WEREWOLF_DEFAULT_PLAYERS,
    buildDeck: createWerewolfDeck, getFaction: getWerewolfFaction, factions: [WerewolfFaction.Village, WerewolfFaction.Wolves],
    phases: {
      [WerewolfPhase.Ready]: "等待开局", [WerewolfPhase.Night]: "夜晚行动", [WerewolfPhase.DayDiscussion]: "白天讨论",
      [WerewolfPhase.DayVote]: "放逐投票", [WerewolfPhase.Hunter]: "猎人抉择", [WerewolfPhase.Finished]: "对局结束",
    },
  },
  [MODE.Avalon]: {
    title: "阿瓦隆", mark: "♜", Game: AvalonGame, Input: AvalonGameInput,
    min: AVALON_MIN_PLAYERS, max: AVALON_MAX_PLAYERS, defaultCount: AVALON_DEFAULT_PLAYERS,
    buildDeck: createAvalonDeck, getFaction: getAvalonFaction, factions: [AvalonFaction.Good, AvalonFaction.Evil],
    phases: {
      [AvalonPhase.Ready]: "等待开局", [AvalonPhase.TeamDiscussion]: "组队讨论", [AvalonPhase.TeamProposal]: "队长组队",
      [AvalonPhase.TeamVote]: "组队表决", [AvalonPhase.Quest]: "任务结算", [AvalonPhase.Assassination]: "刺杀梅林",
      [AvalonPhase.Finished]: "对局结束",
    },
  },
});

/** 裁判身份值对应的页面名称。 */
export const ROLE_LABEL = Object.freeze({
  [WerewolfRole.Werewolf]: "狼人", [WerewolfRole.Villager]: "平民", [WerewolfRole.Seer]: "先知",
  [WerewolfRole.Witch]: "女巫", [WerewolfRole.Hunter]: "猎人", [WerewolfRole.Guard]: "守卫",
  [AvalonRole.Merlin]: "梅林", [AvalonRole.Percival]: "派西维尔", [AvalonRole.LoyalServant]: "忠臣",
  [AvalonRole.Assassin]: "刺客", [AvalonRole.Morgana]: "莫甘娜", [AvalonRole.Mordred]: "莫德雷德",
  [AvalonRole.Oberon]: "奥伯伦", [AvalonRole.Minion]: "爪牙",
});

/** 两种玩法的阵营名称。 */
export const FACTION_LABEL = Object.freeze({
  [WerewolfFaction.Village]: "好人阵营", [WerewolfFaction.Wolves]: "狼人阵营",
  [AvalonFaction.Good]: "正义阵营", [AvalonFaction.Evil]: "邪恶阵营",
});

/** 发言记录的场景名称。 */
export const SPEECH_LABEL = Object.freeze({
  [WerewolfSpeechTopic.Wolves]: "狼人夜谈", [WerewolfSpeechTopic.Day]: "白天讨论", [WerewolfSpeechTopic.Runoff]: "加投发言",
  [AvalonSpeechTopic.Team]: "组队讨论", [AvalonSpeechTopic.Assassination]: "刺杀讨论",
});

/** 狼人杀公开出局来源。 */
export const ELIMINATION_LABEL = Object.freeze({
  [WerewolfElimination.Night]: "夜间出局", [WerewolfElimination.Exile]: "白天放逐", [WerewolfElimination.Hunt]: "猎人带走",
});

/** 决策请求对应的动作名称。 */
export const REQUEST_LABEL = Object.freeze({
  [DEDUCTION_SPEAK]: "发言", [WerewolfDecisionType.WolfVote]: "选择袭击目标", [WerewolfDecisionType.Guard]: "选择守护目标",
  [WerewolfDecisionType.Inspect]: "查验身份", [WerewolfDecisionType.Witch]: "决定是否用药", [WerewolfDecisionType.DayVote]: "投票放逐",
  [WerewolfDecisionType.Hunt]: "决定是否开枪", [AvalonDecisionType.ProposeTeam]: "提议任务队伍",
  [AvalonDecisionType.TeamVote]: "进行组队表决", [AvalonDecisionType.QuestVote]: "提交任务票", [AvalonDecisionType.Assassinate]: "选择刺杀目标",
});


/** 公开可见的夜间职位提示。 */
const NIGHT_ACTOR_LABEL = Object.freeze({
  [WerewolfDecisionType.WolfVote]: ROLE_LABEL[WerewolfRole.Werewolf], [WerewolfDecisionType.Guard]: ROLE_LABEL[WerewolfRole.Guard],
  [WerewolfDecisionType.Inspect]: ROLE_LABEL[WerewolfRole.Seer], [WerewolfDecisionType.Witch]: ROLE_LABEL[WerewolfRole.Witch],
});

/** 记录弹窗的页面。 */
export const HISTORY_TAB = Object.freeze({ Speech: "speech", Actions: "actions", Results: "results" });

/**
 * @param {object} request 当前请求，只读取任务类型。
 * @returns {string} 可以向任何视角显示的行动说明。
 */
export function describePublicAction(request) {
  if (request.type === DEDUCTION_SPEAK && request.topic === AvalonSpeechTopic.Assassination) return "邪恶阵营讨论刺杀";
  if (request.type === AvalonDecisionType.Assassinate) return "刺客选择刺杀目标";
  return `${NIGHT_ACTOR_LABEL[request.type] ?? ""}${REQUEST_LABEL[request.type]}`;
}

/**
 * @param {number} count 阿瓦隆玩家数。
 * @returns {number} 可以加入的附加邪恶角色数。
 */
export function getOptionalEvilLimit(count) {
  return createAvalonDeck(count, []).filter((role) => getAvalonFaction(role) === AvalonFaction.Evil).length - 1;
}

/**
 * @param {string} role 选项中的附加角色。
 * @returns {boolean} 是否消耗附加邪恶席位。
 */
export function isOptionalEvil(role) {
  return role !== AvalonRole.Percival;
}

/** 按房间协议创建玩法预览的座位标识。 */
export { deductionPlayerIds as createPlayerIds } from "../../../common/games/deduction/deduction_online_protocol.js";
