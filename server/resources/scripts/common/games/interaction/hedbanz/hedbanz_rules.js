import { loadInteractionWordBank, requireNonEmptyText } from "../interaction_rules.js";

/** 额头猜词最少玩家人数。 */
export const HEDBANZ_MIN_PLAYERS = 2;

/** 默认按最少人数开局。 */
export const HEDBANZ_DEFAULT_PLAYERS = HEDBANZ_MIN_PLAYERS;

/** 默认每位玩家拥有的最大猜测机会次数。 */
export const HEDBANZ_DEFAULT_MAX_GUESSES = 3;

/** 额头猜词默认词库配置文件地址。 */
export const HEDBANZ_WORD_BANK_URL = new URL("../../../../../config/hedbanz_words.json", import.meta.url);

/** 公开对局阶段。 */
export const HedbanzPhase = Object.freeze({
  Ready: "ready",
  AskQuestion: "ask_question",
  AnswerQuestion: "answer_question",
  GuessWord: "guess_word",
  Comment: "comment",
  Reflection: "reflection",
  Finished: "finished",
});

/** 玩家在本局中的状态。 */
export const HedbanzPlayerStatus = Object.freeze({
  Active: "active",
  Guessed: "guessed",
  Exhausted: "exhausted",
  Remaining: "remaining",
});

/** 额头猜词玩法决策类型。 */
export const HedbanzDecisionType = Object.freeze({
  AskQuestion: "ask_question",
  AnswerQuestion: "answer_question",
  GuessWord: "guess_word",
});

/** 常用二元回答示例，玩法同时支持任意非空二元回答文本。 */
export const HedbanzBinaryAnswer = Object.freeze({
  Yes: "是",
  No: "否",
  Correct: "对",
  Incorrect: "不对",
  Have: "有",
  HaveNot: "没有",
  Big: "大",
  Small: "小",
});

/** 一轮问答全部完成后的公开记录类型。 */
export const HEDBANZ_QA_RESULT = "qa_result";

/**
 * @typedef {object} HedbanzWordGroup
 * @property {string} category 词组类别名称。
 * @property {string[]} words 同类且互不相同的词条列表。
 */

/**
 * 校验并标准化额头猜词词库。
 * @param {unknown} raw 从 JSON 加载或传入的词库。
 * @returns {HedbanzWordGroup[]} 标准化的词库数组。
 */
export function validateHedbanzWordBank(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new TypeError("额头猜词词库必须是非空数组。");
  }
  return raw.map((entry, index) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new TypeError(`额头猜词词库第 ${index + 1} 项必须是对象。`);
    }
    const rawEntry = /** @type {{ category?: unknown, words?: unknown }} */ (entry);
    const category = requireNonEmptyText(rawEntry.category, `额头猜词词库第 ${index + 1} 项缺少有效分类。`);
    if (!Array.isArray(rawEntry.words)) {
      throw new TypeError(`额头猜词词库第 ${index + 1} 项缺少 words 数组。`);
    }
    const words = rawEntry.words.map((word) => requireNonEmptyText(word, `额头猜词词库第 ${index + 1} 项包含无效词条。`));
    const uniqueWords = [...new Set(words)];
    if (uniqueWords.length < HEDBANZ_MIN_PLAYERS) {
      throw new RangeError(`额头猜词词库第 ${index + 1} 项至少需要 ${HEDBANZ_MIN_PLAYERS} 个不同的词。`);
    }
    return { category, words: uniqueWords };
  });
}

/**
 * 从独立的 JSON 文件加载并校验额头猜词词库。
 * @param {URL|string} [url=HEDBANZ_WORD_BANK_URL] 词库 JSON 文件路径。
 * @returns {Promise<HedbanzWordGroup[]>} 校验通过的词库。
 */
export function loadHedbanzWordBank(url = HEDBANZ_WORD_BANK_URL) {
  return loadInteractionWordBank(HEDBANZ_WORD_BANK_URL, validateHedbanzWordBank, url);
}

/**
 * 选出单词数量足以覆盖当前玩家人数的同类词组。
 * @param {readonly HedbanzWordGroup[]} wordBank 校验过的词库。
 * @param {number} playerCount 玩家数量。
 * @returns {HedbanzWordGroup[]} 符合人数要求的词组。
 */
export function getEligibleHedbanzGroups(wordBank, playerCount) {
  const groups = wordBank.filter((group) => group.words.length >= playerCount);
  if (groups.length === 0) {
    throw new RangeError(`额头猜词词库中没有包含至少 ${playerCount} 个不同词条的同类词组。`);
  }
  return groups;
}

/**
 * 校验并解析最大猜测机会次数。
 * @param {number} maxGuesses 猜测次数设置。
 * @returns {number} 合法的正整数猜测次数。
 */
export function resolveHedbanzMaxGuesses(maxGuesses) {
  if (!Number.isInteger(maxGuesses) || maxGuesses < 1) {
    throw new RangeError("猜测机会次数必须是正整数。");
  }
  return maxGuesses;
}

/**
 * 统一规范猜测词和答案以便比对。
 * @param {string} word 待比较词条。
 * @returns {string} 去除首尾空白并转为小写的词条。
 */
export function normalizeHedbanzWord(word) {
  return word.trim().toLowerCase();
}
