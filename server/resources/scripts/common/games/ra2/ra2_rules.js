/** 规则中的比赛时间按标准模拟钟表示，启动速度只影响现实用时。 */
export const RA2_TICKS_PER_MINUTE = 15 * 60;
export const RA2_LIMITS = Object.freeze({
  ticks: 120 * RA2_TICKS_PER_MINUTE, minutes: 120, games: 256,
  training: 32, reads: 128, batch: 4, title: 64, category: 32,
});
export const TIMEOUT_LABELS = Object.freeze({
  draw: '超时判平', remaining: '按剩余单位价值', destroyed: '按摧毁敌军价值',
});
export const PARTNER_LABELS = Object.freeze({
  fixed: '整届固定 · 团队积分', preset: '预设搭档 · 个人积分',
  game: '每场随机 · 个人积分', round: '每轮固定 · 个人积分',
});
export const DEFAULT_OPENING = Object.freeze({
  minutes: 20, training: 3, matchesPerTest: 2, opponents: false, knowledge: 24, reviews: 32,
});
export const DEFAULT_BREAK = Object.freeze({
  ...DEFAULT_OPENING, every: 5, minutes: 15, opponents: true,
});

/** 版本由全局报名席位和改稿前的正式局数标识，不包含账号、文件名或代码摘要。 */
export const ra2Version = (player, after) => 'P' + (player + 1) + '-G' + after;

/** 以阶段内已完成的实际对局数判定改稿点。最后一局后没有下一张签表，因而不再启动付费任务。 */
export function ra2CodingWindow(stage, stageIndex, completed) {
  if (completed === 0) return stageIndex > 0 ? stage.opening : undefined;
  return stage.intermission && completed % stage.intermission.every === 0 ? stage.intermission : undefined;
}
