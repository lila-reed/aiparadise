/** 只含公开标识和界面文案。物理参数由 tank_engine 统一提供。 */
export const TANK_GAME = 'tank';
export const TANK_FIELD = Object.freeze({ width: 960, height: 576 });
export const TANK_ARENAS = Object.freeze({
  depot: '边境仓库',
  canal: '双塔河谷',
  maze: '折线迷城',
  fort: '随机要塞',
});
export const TANK_TEST_MODES = Object.freeze({ duel: '单挑', team: '组队', melee: '混战' });
export const TANK_POWER_NAMES = Object.freeze({ shield: '护盾', rapid: '速射', spread: '散射' });
/** 录像只保存输入，不保存或重放 Agent 源码。 */
export const TANK_REPLAY_VERSION = 1;
export const TANK_MAX_GAMES = 30;
export const TANK_MAX_SEATS = 6;
