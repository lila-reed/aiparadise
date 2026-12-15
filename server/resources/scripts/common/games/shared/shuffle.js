/**
 * 从给定数量的位置中随机选择一个索引。
 * @param {number} count 可选位置数，必须是正整数。
 * @param {() => number} [random=Math.random] 返回 [0, 1) 内数值的随机源。
 * @returns {number} 从 0 开始的索引。
 */
export function randomIndex(count, random = Math.random) {
  if (!Number.isSafeInteger(count) || count <= 0) {
    throw new RangeError("随机选择需要正整数个可选位置。");
  }
  const sample = random();
  if (!Number.isFinite(sample) || sample < 0 || sample >= 1) {
    throw new RangeError("随机源必须返回 [0, 1) 内的数值。");
  }
  return Math.floor(sample * count);
}

/**
 * 使用 Fisher–Yates 算法返回洗过的牌组副本。
 * @template Tile
 * @param {readonly Tile[]} deck 原牌组。
 * @param {() => number} [random=Math.random] 返回 [0, 1) 内数值的随机源。
 * @returns {Tile[]} 洗牌后的独立牌组。
 */
export function shuffleDeck(deck, random = Math.random) {
  const shuffled = [...deck];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const targetIndex = randomIndex(index + 1, random);
    [shuffled[index], shuffled[targetIndex]] = [shuffled[targetIndex], shuffled[index]];
  }
  return shuffled;
}
