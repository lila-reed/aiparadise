import config from "../../../../config/board_rules.json" with { type: "json" };
import * as gomoku from "./gomoku.js";
import * as reversi from "./reversi.js";
import * as jungle from "./jungle.js";
import * as halma from "./halma.js";
import * as chess from "./chess.js";
import * as xiangqi from "./xiangqi.js";
import * as junqi from "./junqi.js";

/** 只有明确注册的规则可创建对局或导入棋谱。策略独立加载，页面主线程不启动搜索。 */
const ENGINES = { gomoku, reversi, jungle, halma, chess, xiangqi, junqi };
export const DEFAULT_VARIANT = config.defaultVariant;
export const DEFAULT_LEVEL = config.defaultLevel;
/** 为观战保留可读的落子间隔。等待在搜索线程外进行，不占用计算名额。 */
export const MIN_BOT_MOVE_MS = 300;
export const BOARD_SEATS = Object.freeze(["first", "second", "third", "fourth", "fifth", "sixth"]);
export const BOARD_LEVELS = Object.freeze(Object.entries(config.levels)
  .map(([id, level]) => Object.freeze({ id, ...level })));
export const BOARD_VARIANTS = Object.freeze(Object.entries(config.variants).map(([id, item]) => {
  if (!Object.hasOwn(ENGINES, id)) throw new Error("未注册的棋类规则 " + id);
  return Object.freeze({ id, ...item, sides: Object.freeze(item.sides), rules: Object.freeze(item.rules),
    extraSides: Object.freeze(item.extraSides ?? []), defaults: Object.freeze(item.defaults ?? {}),
    maxPlayers: item.maxPlayers ?? 2 });
}));

/** 读取玩法的公开说明、尺寸和座位名称。 */
export function getBoardVariant(id) {
  const variant = BOARD_VARIANTS.find(item => item.id === id);
  if (!variant) throw new RangeError("请选择有效的棋类玩法。");
  return variant;
}

/** 统一校验本地、联机与回放的桌规。旧谱与未传参数的房间均为双人桌。 */
export function getBoardOptions(variant, options = {}) {
  const spec = getBoardVariant(variant);
  const { playerCount = 2 } = options;
  if (!Number.isInteger(playerCount) || playerCount < 2 || playerCount > spec.maxPlayers) {
    throw new RangeError("棋局人数无效。");
  }
  function flag(key) {
    const value = options[key] === undefined ? spec.defaults[key] ?? false : options[key];
    if (typeof value !== "boolean") throw new TypeError("五子棋规则开关必须是布尔值。");
    return variant === "gomoku" && value;
  }
  return Object.freeze({ playerCount, forbidden: flag("forbidden"), warnThree: flag("warnThree"), warnFour: flag("warnFour") });
}

/** 各玩家颜色按座位固定，视角、换座和回放均不改变棋谱颜色。 */
export function boardSides(variant, playerCount = 2) {
  const spec = getBoardVariant(variant);
  return [...spec.sides, ...spec.extraSides].slice(0, playerCount);
}

/** 返回纯规则模块。禁止使用联机请求拼接导入路径。 */
export function getBoardRules(id) {
  return ENGINES[getBoardVariant(id).id];
}

/** 从固定档位读取搜索预算，联机玩家不能自定服务器计算时间。 */
export function getBoardLevel(id) {
  const level = BOARD_LEVELS.find(item => item.id === id);
  if (!level) throw new RangeError("请选择有效的棋力。");
  return level;
}
