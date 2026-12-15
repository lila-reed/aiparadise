import { MAHJONG_DEFAULT_PLAYER_IDS, MahjongTileFamily } from "./mahjong_constants.js";

/** 数字牌编号区间：万 0..8、条 9..17、筒 18..26；字牌 27..33；花牌 34..41。 */
export const TILE_CHARACTER_START = 0;
export const TILE_CHARACTER_END = 8;
export const TILE_BAMBOO_START = 9;
export const TILE_BAMBOO_END = 17;
export const TILE_DOT_START = 18;
export const TILE_DOT_END = 26;
export const TILE_HONOR_START = 27;
export const TILE_HONOR_END = 33;
export const TILE_FLOWER_START = 34;
export const TILE_FLOWER_END = 41;
export const TILE_KIND_COUNT = 34;
export const TILE_HONOR_KIND_COUNT = 7;
export const TILE_FLOWER_KIND_COUNT = 8;

const BAMBOO = "bamboo";
const SUITS = [
  { id: "characters", offset: TILE_CHARACTER_START },
  { id: BAMBOO, offset: TILE_BAMBOO_START },
  { id: "dots", offset: TILE_DOT_START },
];
const HONOR_NAMES = [...MAHJONG_DEFAULT_PLAYER_IDS, "red", "green", "white"];
const FLOWER_NAMES = ["spring", "summer", "autumn", "winter", "plum", "orchid", BAMBOO, "chrysanthemum"];

/**
 * 按配置返回启用的牌种，结果依数字编号排序。每项为
 * { tile: 牌编号, family: suited|honor|flower, suit: 花色或 null, rank: 1..9 或 null,
 *   name: 字牌/花牌英文名（仅字牌和花牌有）, copies: 牌墙中的该牌张数 }。
 * 万条筒每种 4 张，字牌每种 4 张，8 种花牌各 1 张；includeHonors=false 时跳过字牌。
 */
export function tileKinds(rules = {}) {
  const kinds = [];
  for (const suit of SUITS) {
    for (let rank = 1; rank <= 9; rank += 1) {
      kinds.push({ tile: suit.offset + rank - 1, family: MahjongTileFamily.Suited, suit: suit.id, rank, copies: 4 });
    }
  }
  if (rules.includeHonors !== false) {
    HONOR_NAMES.forEach((name, index) => {
      kinds.push({ tile: TILE_HONOR_START + index, family: MahjongTileFamily.Honor, suit: null, rank: null, name, copies: 4 });
    });
  }
  if (rules.includeFlowers === true) {
    FLOWER_NAMES.forEach((name, index) => {
      kinds.push({ tile: TILE_FLOWER_START + index, family: MahjongTileFamily.Flower, suit: null, rank: null, name, copies: 1 });
    });
  }
  return kinds;
}

/** 根据 tileKinds 创建未洗牌的完整牌墙；调用方自行洗牌。 */
export function createWall(rules = {}) {
  return tileKinds(rules).flatMap(({ tile, copies }) => Array(copies).fill(tile));
}

/** 判断编号是否为 27..33 的东南西北中发白字牌。 */
export function isHonor(tile) {
  return Number.isInteger(tile) && tile >= TILE_HONOR_START && tile <= TILE_HONOR_END;
}

/** 判断编号是否为 34..41 的八种花牌。 */
export function isFlower(tile) {
  return Number.isInteger(tile) && tile >= TILE_FLOWER_START && tile <= TILE_FLOWER_END;
}

/** 判断编号是否为 0..26 的万、条、筒数字牌。 */
export function isSuited(tile) {
  return Number.isInteger(tile) && tile >= TILE_CHARACTER_START && tile <= TILE_DOT_END;
}

/** 判断万、条、筒数字牌是否为 1 或 9；字牌不算幺九牌。 */
export function isTerminal(tile) {
  return isSuited(tile) && ((tile % 9) === 0 || (tile % 9) === 8);
}

