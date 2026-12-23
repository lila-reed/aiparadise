import { loadInteractionWordBank, requireNonEmptyText } from "../interaction_rules.js";

/** 谁是卧底最少玩家人数。 */
export const UNDERCOVER_MIN_PLAYERS = 4;

/** 默认按最少人数开局。 */
export const UNDERCOVER_DEFAULT_PLAYERS = UNDERCOVER_MIN_PLAYERS;

/** 卧底人数占总人数的百分比范围（15%–35%）。 */
export const UNDERCOVER_MIN_PERCENT = 15;
export const UNDERCOVER_MAX_PERCENT = 35;
const PERCENT_BASE = 100;

/** 同票触发第二轮加投的人数比例阈值（50%）。 */
export const UNDERCOVER_TIE_RUNOFF_PERCENT = 50;

/** 谁是卧底默认词库配置文件地址。 */
export const UNDERCOVER_WORD_BANK_URL = new URL("../../../../../config/undercover_words.json", import.meta.url);

/** 谁是卧底身份。 */
export const UndercoverRole = Object.freeze({
  Civilian: "civilian",
  Undercover: "undercover",
});

/** 公开对局阶段。 */
export const UndercoverPhase = Object.freeze({
  Ready: "ready",
  Speak: "speak",
  Vote: "vote",
  RunoffVote: "runoff_vote",
  Finished: "finished",
  Reflection: "reflection",
});

/** 谁是卧底玩法特定决策类型（发言复用 INTERACTION_SPEAK）。 */
export const UndercoverDecisionType = Object.freeze({
  Vote: "vote",
});

/** 谁是卧底发言场景。 */
export const UndercoverSpeechTopic = Object.freeze({
  Describe: "describe",
});

/** @typedef {typeof UndercoverRole[keyof typeof UndercoverRole]} UndercoverRoleValue */

/**
 * @typedef {object} UndercoverWordEntry
 * @property {string|null} category 词条分类，未配置时为 null。
 * @property {string[]} words 同类相近词组（至少两个互不相同的词）。
 * @property {string[]} [clues] 本组词共用的 Bot 备用线索。
 */

/**
 * 校验并标准化谁是卧底词库。
 * @param {unknown} raw 从 JSON 加载或传入的词库。
 * @returns {UndercoverWordEntry[]} 标准化的词库数组。
 */
export function validateUndercoverWordBank(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new TypeError("谁是卧底词库必须是非空数组。");
  }
  return raw.map((entry, index) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new TypeError(`谁是卧底词库第 ${index + 1} 项必须是对象。`);
    }
    const rawEntry = /** @type {{ category?: unknown, words?: unknown, clues?: unknown }} */ (entry);
    const category = rawEntry.category === undefined || rawEntry.category === null
      ? null
      : requireNonEmptyText(rawEntry.category, `谁是卧底词库第 ${index + 1} 项的分类无效。`);
    if (!Array.isArray(rawEntry.words)) {
      throw new TypeError(`谁是卧底词库第 ${index + 1} 项缺少 words 数组。`);
    }
    const words = rawEntry.words.map((word) => requireNonEmptyText(word, `谁是卧底词库第 ${index + 1} 项包含无效词条。`));
    const uniqueWords = [...new Set(words)];
    if (uniqueWords.length < 2) {
      throw new RangeError(`谁是卧底词库第 ${index + 1} 项至少需要 2 个不同的词。`);
    }
    if (rawEntry.clues === undefined) return { category, words: uniqueWords };
    if (!Array.isArray(rawEntry.clues)) throw new TypeError(`谁是卧底词库第 ${index + 1} 项的 clues 必须是数组。`);
    const clues = rawEntry.clues.map(value => requireNonEmptyText(value, `谁是卧底词库第 ${index + 1} 项包含空线索。`));
    return { category, words: uniqueWords, clues: [...new Set(clues)] };
  });
}

/**
 * 从独立的 JSON 文件加载并校验谁是卧底词库。
 * @param {URL|string} [url=UNDERCOVER_WORD_BANK_URL] 词库 JSON 文件路径。
 * @returns {Promise<UndercoverWordEntry[]>} 校验通过的词库。
 */
export function loadUndercoverWordBank(url = UNDERCOVER_WORD_BANK_URL) {
  return loadInteractionWordBank(UNDERCOVER_WORD_BANK_URL, validateUndercoverWordBank, url);
}

/**
 * 计算指定玩家人数下允许设置的所有卧底数量（占总人数 15%–35%）。
 * @param {number} playerCount 玩家人数。
 * @returns {number[]} 升序排列的合法卧底数量列表。
 */
export function getAllowedUndercoverCounts(playerCount) {
  if (!Number.isInteger(playerCount) || playerCount < UNDERCOVER_MIN_PLAYERS) {
    throw new RangeError(`谁是卧底至少需要 ${UNDERCOVER_MIN_PLAYERS} 名玩家。`);
  }
  const minCount = Math.ceil((playerCount * UNDERCOVER_MIN_PERCENT) / PERCENT_BASE);
  const maxCount = Math.floor((playerCount * UNDERCOVER_MAX_PERCENT) / PERCENT_BASE);
  const counts = [];
  for (let count = minCount; count <= maxCount; count += 1) {
    counts.push(count);
  }
  return counts;
}

/**
 * 解析并校验本局使用的卧底数量。
 * @param {number} playerCount 玩家人数。
 * @param {number} [undercoverCount] 可选的卧底数量，省略时取允许最小值。
 * @returns {number} 合法的卧底数量。
 */
export function resolveUndercoverCount(playerCount, undercoverCount) {
  const allowed = getAllowedUndercoverCounts(playerCount);
  if (undercoverCount === undefined) {
    return allowed[0];
  }
  if (!Number.isInteger(undercoverCount) || !allowed.includes(undercoverCount)) {
    throw new RangeError(`当玩家数为 ${playerCount} 时，卧底人数必须在 ${allowed.join("、")} 中选择。`);
  }
  return undercoverCount;
}

/**
 * 生成未洗牌的平民与卧底身份牌组。
 * @param {number} playerCount 玩家总数。
 * @param {number} undercoverCount 卧底数量。
 * @returns {UndercoverRoleValue[]} 身份牌组。
 */
export function createUndercoverRoles(playerCount, undercoverCount) {
  const validCount = resolveUndercoverCount(playerCount, undercoverCount);
  return [
    ...Array(validCount).fill(UndercoverRole.Undercover),
    ...Array(playerCount - validCount).fill(UndercoverRole.Civilian),
  ];
}

/**
 * 校验回放中的身份发牌与本局卧底数量配置一致。
 * @param {unknown} roles 待校验的身份数组。
 * @param {number} playerCount 玩家总数。
 * @param {number} undercoverCount 卧底数量。
 * @returns {UndercoverRoleValue[]} 校验后的身份数组副本。
 */
export function requireUndercoverDeal(roles, playerCount, undercoverCount) {
  if (!Array.isArray(roles) || roles.length !== playerCount) {
    throw new TypeError("谁是卧底身份牌组长度与人数不匹配。");
  }
  let actualUndercovers = 0;
  for (const role of roles) {
    if (role !== UndercoverRole.Civilian && role !== UndercoverRole.Undercover) {
      throw new TypeError("谁是卧底身份牌包含无效身份。");
    }
    if (role === UndercoverRole.Undercover) {
      actualUndercovers += 1;
    }
  }
  if (actualUndercovers !== undercoverCount) {
    throw new RangeError("谁是卧底身份牌数量与设置不匹配。");
  }
  return /** @type {UndercoverRoleValue[]} */ ([...roles]);
}

/**
 * 统计指定候选人的累计票数并找出最高票候选人。
 * @param {{ playerId: string, value: string }[]} primaryVotes 第一轮投票。
 * @param {{ playerId: string, value: string }[]} secondaryVotes 第二轮加投（无加投时为空数组）。
 * @param {readonly string[]} candidateIds 按座位顺序排列的候选玩家。
 * @returns {{ totals: Record<string, number>, topIds: string[] }} 各候选人累计票数和最高票玩家列表。
 */
export function tallyUndercoverVotes(primaryVotes, secondaryVotes, candidateIds) {
  /** @type {Record<string, number>} */
  const totals = Object.fromEntries(candidateIds.map((id) => [id, 0]));
  for (const { value } of [...primaryVotes, ...secondaryVotes]) {
    if (Object.hasOwn(totals, value)) {
      totals[value] += 1;
    }
  }
  const maxVotes = Math.max(0, ...Object.values(totals));
  const topIds = maxVotes === 0 ? [] : candidateIds.filter((id) => totals[id] === maxVotes);
  return { totals, topIds };
}
