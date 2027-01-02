import { deflateRawSync, inflateRawSync } from 'node:zlib';

/** @typedef {{count:number,totalUs:number,meanUs:number,medianUs:number,maxUs:number,histogram:string}} DecisionTime */

/** 频数表只由本地决策计时器生成。每席仅压缩一次，写赛程快照时无需反复遍历长数组。 */
export function decisionHistogram(value) {
  if (!value?.histogram) return [];
  if (Array.isArray(value.histogram)) return value.histogram;
  return JSON.parse(inflateRawSync(Buffer.from(value.histogram, 'base64'), { maxOutputLength: 16 * 1024 * 1024 }).toString());
}

/** 按实际调用数合并微秒频数。保留整数微秒的每个样本，偶数样本的中位数取中间两项的平均。 */
export function decisionTotals() {
  const counts = new Map();
  let count = 0, totalUs = 0, maxUs = 0;

  /** @param {number} us */
  function add(us, n = 1) {
    counts.set(us, (counts.get(us) ?? 0) + n);
    count += n;
    totalUs += us * n;
    maxUs = Math.max(maxUs, us);
  }

  /** @param {DecisionTime | null | undefined} value */
  function merge(value) {
    for (const [us, n] of decisionHistogram(value)) add(us, n);
  }

  /** @returns {DecisionTime | null} */
  function summary(includeHistogram = true) {
    if (!count) return null;
    const histogram = [...counts].sort(([a], [b]) => a - b);
    let seen = 0, left, right;
    for (const [us, n] of histogram) {
      seen += n;
      if (seen > (count - 1) / 2) left ??= us;
      if (seen > count / 2) { right = us; break; }
    }
    return { count, totalUs, meanUs: totalUs / count, medianUs: (left + right) / 2, maxUs,
      histogram: includeHistogram ? deflateRawSync(JSON.stringify(histogram), { level: 1 }).toString('base64') : '' };
  }
  return { add, merge, summary };
}

/** 只计实际决策回调。失败调用也计时，异常原样传出。 */
export function decisionTimer() {
  const { add, summary } = decisionTotals();
  return {
    /** @template T @param {() => T} fn @returns {T} */
    measure(fn) {
      const begin = performance.now();
      try { return fn(); }
      finally { add(Math.round((performance.now() - begin) * 1000)); }
    },
    summary,
  };
}
