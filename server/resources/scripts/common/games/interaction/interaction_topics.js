/** 低难度每个题材的候选词数上限，也是低难度额头猜词的人数上限。 */
export const EASY_WORD_LIMIT = 12;

/**
 * @typedef {{ category: string|null, words: string[] }} InteractionWordRecord
 */

/**
 * 按首次出现顺序取得词库中的题材名称。
 * @param {readonly InteractionWordRecord[]} bank 卧底或额头猜词词库。
 * @returns {string[]} 去重后的题材名称。
 */
export function getTopics(bank) {
  if (!Array.isArray(bank)) throw new TypeError("词库必须是数组。");
  const topics = [];
  const seen = new Set();
  for (const record of bank) {
    const topic = record?.category;
    if (typeof topic === "string" && topic.trim() !== "" && !seen.has(topic)) {
      seen.add(topic);
      topics.push(topic);
    }
  }
  return topics;
}

/**
 * 按题材和难度筛选交互玩法词库。结果及其 words 数组均为新对象。
 * 两词记录始终作为完整配对保留；多词记录按类别筛选并可截取简单词。
 * @param {readonly InteractionWordRecord[]} bank 卧底或额头猜词词库。
 * @param {readonly string[]|undefined} topics 题材；undefined 表示全部题材。
 * @param {"easy"|"hard"} difficulty 难度；hard 保留完整合规词条，easy 每类最多保留 12 个不同词。
 * @param {number} minWords 每条记录至少需要的不同词数；卧底传 2，额头猜词传玩家数。
 * @returns {InteractionWordRecord[]} 可传给对应玩法引擎的独立词库副本。
 * @throws {TypeError|RangeError} 参数不合法或筛选后没有合规题材时抛出中文错误。
 */
export function filterWordBank(bank, topics, difficulty, minWords) {
  if (!Array.isArray(bank)) throw new TypeError("词库必须是数组。");
  if (difficulty !== "easy" && difficulty !== "hard") {
    throw new TypeError("难度必须是 easy 或 hard。");
  }
  if (!Number.isInteger(minWords) || minWords < 1) {
    throw new RangeError("最少词数必须是正整数。");
  }

  let selectedTopics;
  if (topics === undefined) {
    selectedTopics = null;
  } else {
    if (!Array.isArray(topics) || topics.length === 0
      || topics.some((topic) => typeof topic !== "string" || topic.trim() === "")
      || new Set(topics).size !== topics.length) {
      throw new TypeError("题材必须是非空且不重复的合法题材数组，或 undefined。");
    }
    const available = new Set(getTopics(bank));
    if (topics.some((topic) => !available.has(topic))) {
      throw new TypeError("题材数组包含词库中不存在的题材。");
    }
    selectedTopics = new Set(topics);
  }

  const result = [];
  const easyWordCounts = new Map();
  for (const record of bank) {
    if (record === null || typeof record !== "object" || Array.isArray(record)
      || !Array.isArray(record.words)) {
      throw new TypeError("词库记录必须包含 words 数组。");
    }
    const category = record.category;
    if (selectedTopics !== null && !selectedTopics.has(category)) continue;

    const words = [...new Set(record.words)];
    if (words.length < minWords) continue;

    // 同类卧底词对共享额度，剩余额度不足一对时整对略过。
    const used = easyWordCounts.get(category) ?? 0;
    const filteredWords = difficulty === "easy" ? words.slice(0, EASY_WORD_LIMIT - used) : words;
    if (filteredWords.length < minWords) continue;
    if (difficulty === "easy") easyWordCounts.set(category, used + filteredWords.length);
    result.push({ ...record, words: filteredWords });
  }

  if (result.length === 0) {
    throw new RangeError("没有符合所选题材、难度和玩家人数的词条。");
  }
  return result;
}
