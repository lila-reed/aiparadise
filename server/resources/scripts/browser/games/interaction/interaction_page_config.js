import { INTERACTION_SPEAK } from "../../../common/games/interaction/index.js";
import {
  INTERACTION_MODE,
  INTERACTION_MAX_ROOM_PLAYERS,
  INTERACTION_SEAT_TYPE,
} from "../../../common/games/interaction/interaction_online_protocol.js";
import { EASY_WORD_LIMIT } from "../../../common/games/interaction/interaction_topics.js";
import {
  UNDERCOVER_DEFAULT_PLAYERS,
  UNDERCOVER_MIN_PLAYERS,
  UndercoverDecisionType,
  UndercoverGame,
  UndercoverGameInput,
  UndercoverGameOutput,
  UndercoverPhase,
  UndercoverRole,
} from "../../../common/games/interaction/undercover/index.js";
import {
  HEDBANZ_DEFAULT_MAX_GUESSES,
  HEDBANZ_MIN_PLAYERS,
  HedbanzBinaryAnswer,
  HedbanzDecisionType,
  HedbanzGame,
  HedbanzGameInput,
  HedbanzGameOutput,
  HedbanzPhase,
  HedbanzPlayerStatus,
} from "../../../common/games/interaction/hedbanz/index.js";

/** 页面支持的联机玩法与座位类型枚举。 */
export const MODE = INTERACTION_MODE;
export const SEAT_TYPE = INTERACTION_SEAT_TYPE;

/** 猜词要求每人分到不同的词，低难度需同时限制人数。 */
export function maxPlayers(mode, difficulty) {
  return mode === MODE.Hedbanz && difficulty === "easy" ? EASY_WORD_LIMIT : INTERACTION_MAX_ROOM_PLAYERS;
}

/** 默认建房人数（谁是卧底默认 6 人以演示双卧底/单卧底调节）。 */
export const DEFAULT_UNDERCOVER_ROOM_PLAYERS = 6;
export const DEFAULT_HEDBANZ_ROOM_PLAYERS = 4;

/** 两种互动社交玩法的页面元数据与引擎映射。 */
export const MODES = Object.freeze({
  [MODE.Undercover]: {
    title: "谁是卧底",
    mark: "◉",
    minPlayers: UNDERCOVER_MIN_PLAYERS,
    defaultPlayers: Math.max(UNDERCOVER_DEFAULT_PLAYERS, DEFAULT_UNDERCOVER_ROOM_PLAYERS),
    note: "4 人以上 · 卧底占 15%–35%。结算前仅知自己词条，不知身份，平票达 50% 触发加投累加。",
    Game: UndercoverGame,
    Input: UndercoverGameInput,
    Output: UndercoverGameOutput,
    phases: {
      [UndercoverPhase.Ready]: "等待开局",
      [UndercoverPhase.Speak]: "轮流发言",
      [UndercoverPhase.Vote]: "投票淘汰",
      [UndercoverPhase.RunoffVote]: "第二轮加投",
      [UndercoverPhase.Reflection]: "赛后感言",
      [UndercoverPhase.Finished]: "对局结束",
    },
  },
  [MODE.Hedbanz]: {
    title: "额头猜词",
    mark: "?",
    minPlayers: HEDBANZ_MIN_PLAYERS,
    defaultPlayers: Math.max(HEDBANZ_MIN_PLAYERS, DEFAULT_HEDBANZ_ROOM_PLAYERS),
    note: "2 人以上 · 看得见别人词、看不见自己词。二元问答后可选择猜词，剩 1 人时全局结束。",
    Game: HedbanzGame,
    Input: HedbanzGameInput,
    Output: HedbanzGameOutput,
    phases: {
      [HedbanzPhase.Ready]: "等待开局",
      [HedbanzPhase.AskQuestion]: "轮流提问",
      [HedbanzPhase.AnswerQuestion]: "二元解答",
      [HedbanzPhase.GuessWord]: "选择猜词",
      [HedbanzPhase.Comment]: "猜错点评",
      [HedbanzPhase.Reflection]: "赛后感言",
      [HedbanzPhase.Finished]: "对局结束",
    },
  },
});

/** 谁是卧底身份展示名称。 */
export const UNDERCOVER_ROLE_LABEL = Object.freeze({
  [UndercoverRole.Civilian]: "平民",
  [UndercoverRole.Undercover]: "卧底",
});

/** 额头猜词玩家状态展示名称。 */
export const HEDBANZ_STATUS_LABEL = Object.freeze({
  [HedbanzPlayerStatus.Active]: "猜词中",
  [HedbanzPlayerStatus.Guessed]: "已猜中",
  [HedbanzPlayerStatus.Exhausted]: "机会耗尽",
  [HedbanzPlayerStatus.Remaining]: "最后留场",
});

/** 玩家决策提示名称。 */
export const REQUEST_LABEL = Object.freeze({
  [INTERACTION_SPEAK]: "描述自己拿到的词",
  [UndercoverDecisionType.Vote]: "投票淘汰一名玩家",
  [HedbanzDecisionType.AskQuestion]: "发起二元提问",
  [HedbanzDecisionType.AnswerQuestion]: "给出二元解答",
  [HedbanzDecisionType.GuessWord]: "决定是否猜词",
});

/** 额头猜词常用二元回答快捷选项组。 */
export const BINARY_ANSWER_PRESETS = Object.freeze([
  [HedbanzBinaryAnswer.Yes, HedbanzBinaryAnswer.No],
  [HedbanzBinaryAnswer.Correct, HedbanzBinaryAnswer.Incorrect],
  [HedbanzBinaryAnswer.Have, HedbanzBinaryAnswer.HaveNot],
  [HedbanzBinaryAnswer.Big, HedbanzBinaryAnswer.Small],
]);


export { HEDBANZ_DEFAULT_MAX_GUESSES };

