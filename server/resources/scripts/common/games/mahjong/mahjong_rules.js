import config from "../../../../config/mahjong_rules.json" with { type: "json" };
import {
  MAHJONG_DEFAULT_VARIANT, MAHJONG_KONG_PAYMENT_TYPES, MahjongKongDiscardPolicy, MahjongKongPayer, MahjongWinPolicy,
  MahjongScoreMode,
} from "./mahjong_constants.js";

const VALID_WIN_POLICIES = new Set(Object.values(MahjongWinPolicy));
const VALID_PAYER_TYPES = new Set(Object.values(MahjongKongPayer));
const VALID_KONG_POLICIES = new Set(Object.values(MahjongKongDiscardPolicy));
const VALID_SCORE_MODES = new Set(Object.values(MahjongScoreMode));
const BOOLEAN_FIELDS = [
  "includeHonors", "includeFlowers", "useWildTile", "allowChi", "allowReady",
  "showConcealedKong", "allowRobKong", "datongHonors",
  "exchangeThree", "requireMissingSuit", "continueAfterWin", "firstWinnerDeals", "passWinRestriction",
  "kongAfterDrawOnly", "allowDelayedAddedKong", "kongDrawFromFront", "checkReady", "refundUnreadyKongs",
  "doublePerFan", "dealerBonus",
  "requireOpen", "requireAllSuits", "requireTerminalOrHonor", "requirePung", "dragonPairAsPung",
  "distinctSevenPairs", "strictOrphans", "require258Pair", "allowLooseJiang", "allowLooseHonors",
  "wildFromNext", "redCenterKong", "wildKong", "blockWildCalls", "windKong", "dragonKong",
  "openTanyao", "perMeldFan", "liability", "repeatBonus", "closedPayerDouble",
];
const NUMBER_FIELDS = [
  "reserveTiles", "dealerRounds", "baseScoreMultiplier",
  "discardSourceLossMultiplier", "discardOtherLossMultiplier", "selfDrawLossMultiplier",
  "selfDrawBonus", "flowerPigPenalty", "initialPoints", "paymentLimit",
];
const OVERRIDE_NAME = "overrides";
const MIN_RESERVE_TILES = 0;
const MAX_RESERVE_TILES = 16;
const MAX_FAN_LIMIT = 30;
const DISPLAY_FIELDS = ["icon", "name", "description"];
const FALLBACK_VARIANT_ICON = "牌";
const RULE_ERRORS = {
  invalidVariant: variant => `Unknown Mahjong variant: ${variant}`,
  invalidDisplay: path => `${path} must contain string icon, name, and description fields only`,
  unknownField: path => `Unknown Mahjong rule field: ${path}`,
  expectedObject: path => `${path} must be an object`,
  expectedPlainObject: path => `${path} must be a plain object`,
  expectedScalar: path => `${path} must be a scalar value`,
  expectedBoolean: path => `${path} must be a boolean`,
  expectedNonNegative: path => `${path} must be a non-negative finite number`,
  invalidPayer: path => `${path} is invalid`,
  reserveNotInteger: "reserveTiles must be an integer",
  reserveOutOfRange: `reserveTiles must be between ${MIN_RESERVE_TILES} and ${MAX_RESERVE_TILES}`,
  invalidDealerRounds: "dealerRounds must be a positive integer",
  invalidWinPolicy: "winPolicy is invalid",
  invalidKongPolicy: "kongDiscardPolicy is invalid",
  invalidFanLimit: `fanLimit must be an integer between 0 and ${MAX_FAN_LIMIT}`,
  noIndicator: "启用宝牌时，预留牌数至少为 1 张。",
  conflictingDiscards: "定缺与大同亮字的优先出牌规则冲突，请只启用其中一项。",
};

export { MAHJONG_FAN_NAMES } from "./mahjong_constants.js";

/** @returns {string[]} 按 JSON 中的声明顺序读取可选玩法标识。 */
export function getMahjongVariants() {
  return Object.keys(config.variants);
}

/** @typedef {import("./mahjong_rules.config.js").MahjongVariantDisplay} MahjongVariantDisplay */

/**
 * @param {string} variant 玩法 ID。
 * @returns {MahjongVariantDisplay} 该玩法的纯文本展示信息，未配置时用玩法 ID 作名称。
 */
export function getMahjongVariantDisplay(variant) {
  const fallback = { icon: FALLBACK_VARIANT_ICON, name: String(variant), description: "" };
  if (typeof variant !== "string" || !Object.hasOwn(config.variants, variant)) return fallback;
  const display = config.variants[variant].display;
  if (display === undefined) return fallback;
  const isPlainObject = display !== null && typeof display === "object" && !Array.isArray(display)
    && (Object.getPrototypeOf(display) === Object.prototype || Object.getPrototypeOf(display) === null);
  if (!isPlainObject || Object.keys(display).length !== DISPLAY_FIELDS.length
    || DISPLAY_FIELDS.some(field => !Object.hasOwn(display, field) || typeof display[field] !== "string")) {
    throw new TypeError(RULE_ERRORS.invalidDisplay(`variants.${variant}.display`));
  }
  return { icon: display.icon, name: display.name, description: display.description };
}

/** 递归应用局部覆盖，沿用默认规则结构并拒绝未知字段。 */
function mergeBySchema(target, override, parentPath = "") {
  if (!override || typeof override !== "object" || Array.isArray(override)) {
    throw new TypeError(RULE_ERRORS.expectedObject(parentPath || OVERRIDE_NAME));
  }
  const prototype = Object.getPrototypeOf(override);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(RULE_ERRORS.expectedPlainObject(parentPath || OVERRIDE_NAME));
  }

  for (const key of Object.keys(override)) {
    const path = parentPath ? `${parentPath}.${key}` : key;
    if (!Object.hasOwn(target, key)) throw new TypeError(RULE_ERRORS.unknownField(path));
    const current = target[key];
    const next = override[key];
    const currentIsObject = current !== null && typeof current === "object" && !Array.isArray(current);
    const nextIsObject = next !== null && typeof next === "object" && !Array.isArray(next);
    if (currentIsObject) {
      if (!nextIsObject) throw new TypeError(RULE_ERRORS.expectedObject(path));
      mergeBySchema(current, next, path);
    } else {
      if (nextIsObject || Array.isArray(next)) throw new TypeError(RULE_ERRORS.expectedScalar(path));
      target[key] = next;
    }
  }
}

/** 校验合并后的规则值，包括番数、付款范围及预留张数。 */
function validateRules(rules) {
  for (const field of BOOLEAN_FIELDS) {
    if (typeof rules[field] !== "boolean") throw new TypeError(RULE_ERRORS.expectedBoolean(field));
  }
  for (const field of NUMBER_FIELDS) {
    if (!Number.isFinite(rules[field]) || rules[field] < 0) {
      throw new TypeError(RULE_ERRORS.expectedNonNegative(field));
    }
  }
  if (!Number.isInteger(rules.reserveTiles)) throw new TypeError(RULE_ERRORS.reserveNotInteger);
  if (rules.reserveTiles < MIN_RESERVE_TILES || rules.reserveTiles > MAX_RESERVE_TILES) {
    throw new RangeError(RULE_ERRORS.reserveOutOfRange);
  }
  if (rules.useWildTile && !rules.reserveTiles) throw new RangeError(RULE_ERRORS.noIndicator);
  if (rules.requireMissingSuit && rules.datongHonors) throw new RangeError(RULE_ERRORS.conflictingDiscards);
  for (const field of ["maxWildForSmallWin", "selfDrawEnd"]) {
    if (!Number.isInteger(rules[field]) || rules[field] < 0 || rules[field] > 4) {
      throw new RangeError(`${field} must be an integer between 0 and 4`);
    }
  }
  if (!VALID_SCORE_MODES.has(rules.scoreMode)) throw new TypeError("scoreMode is invalid");
  if (rules.requireMissingSuit && rules.requireAllSuits) throw new RangeError("定缺和三门齐不能同时启用。");
  if ((rules.wildFromNext || rules.wildKong || rules.blockWildCalls) && !rules.useWildTile) {
    throw new RangeError("翻赖子、赖子杠或限制赖子叫牌需要启用宝牌。");
  }
  if ((rules.redCenterKong || rules.windKong || rules.dragonKong) && (!rules.includeHonors || rules.datongHonors)
    || rules.redCenterKong && rules.dragonKong) {
    throw new RangeError("特殊字牌杠需要字牌，不能与亮字或其他占用红中的规则同时启用。");
  }
  if (rules.scoreMode === MahjongScoreMode.Riichi && (rules.reserveTiles !== 14 || !rules.includeHonors
    || rules.useWildTile || rules.includeFlowers || rules.kongDrawFromFront || rules.continueAfterWin
    || rules.selfDrawEnd || rules.datongHonors || rules.windKong || rules.dragonKong || rules.redCenterKong
    || rules.requireMissingSuit || rules.firstWinnerDeals || rules.winPolicy !== MahjongWinPolicy.Nearest)) {
    throw new RangeError("立直计分需要四人无花无万能牌、14 张王牌、牌尾补杠和一炮单响，不支持特殊杠与分张。");
  }
  if (!Number.isInteger(rules.fanLimit) || rules.fanLimit < 0 || rules.fanLimit > MAX_FAN_LIMIT) {
    throw new RangeError(RULE_ERRORS.invalidFanLimit);
  }
  if (!VALID_KONG_POLICIES.has(rules.kongDiscardPolicy)) throw new TypeError(RULE_ERRORS.invalidKongPolicy);
  if (!Number.isSafeInteger(rules.dealerRounds) || rules.dealerRounds < 1) {
    throw new TypeError(RULE_ERRORS.invalidDealerRounds);
  }
  if (!VALID_WIN_POLICIES.has(rules.winPolicy)) throw new TypeError(RULE_ERRORS.invalidWinPolicy);
  for (const [key, value] of Object.entries(rules.fan)) {
    if (!Number.isFinite(value) || value < 0) {
      throw new TypeError(RULE_ERRORS.expectedNonNegative(`fan.${key}`));
    }
  }
  for (const key of MAHJONG_KONG_PAYMENT_TYPES) {
    const payment = rules.kongPayments[key];
    if (!Number.isFinite(payment.amount) || payment.amount < 0) {
      throw new TypeError(RULE_ERRORS.expectedNonNegative(`kongPayments.${key}.amount`));
    }
    if (!VALID_PAYER_TYPES.has(payment.payer)) throw new TypeError(RULE_ERRORS.invalidPayer(`kongPayments.${key}.payer`));
    if (typeof payment.dealerDouble !== "boolean") {
      throw new TypeError(RULE_ERRORS.expectedBoolean(`kongPayments.${key}.dealerDouble`));
    }
  }
}

/**
 * 按默认玩法、指定玩法和调用方覆盖的顺序合并，玩法 ID 从 JSON 动态读取。
 * @param {string} [variant] JSON 中的玩法 ID，省略时使用配置中的默认玩法。
 * @param {import("./mahjong_rules.config.js").MahjongRuleOverrides} [overrides] 调用方的局部规则。
 * @returns {import("./mahjong_rules.config.js").MahjongRuleConfig} 经过校验的独立规则对象。
 */
export function createMahjongRules(variant = MAHJONG_DEFAULT_VARIANT, overrides = {}) {
  if (typeof variant !== "string" || !Object.hasOwn(config.variants, variant)) {
    throw new TypeError(RULE_ERRORS.invalidVariant(String(variant)));
  }
  // Metadata is deliberately excluded from the gameplay schema and replay rule payload.
  const { display: _defaultDisplay, ...defaultRules } = config.variants[MAHJONG_DEFAULT_VARIANT];
  const { display: _variantDisplay, ...variantRules } = config.variants[variant];
  getMahjongVariantDisplay(MAHJONG_DEFAULT_VARIANT);
  getMahjongVariantDisplay(variant);
  const rules = structuredClone(defaultRules);
  if (variant !== MAHJONG_DEFAULT_VARIANT) mergeBySchema(rules, variantRules);
  mergeBySchema(rules, overrides);
  validateRules(rules);
  return rules;
}

export { tileKinds, createWall, isHonor, isFlower, isSuited, isTerminal } from "./mahjong_tiles.js";
