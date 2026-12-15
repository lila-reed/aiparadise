import {
  MAHJONG_KONG_TYPES, MahjongAction, MahjongFan, MahjongGroupType, MahjongHandKind, MahjongSpecialMeld,
} from "./mahjong_constants.js";
import { createMahjongRules } from "./mahjong_rules.js";
import { isFlower, isHonor, isSuited, TILE_KIND_COUNT, TILE_HONOR_START, TILE_FLOWER_END } from "./mahjong_tiles.js";

const SETS_PER_HAND = 4;
const SET_SIZE = 3;
const PAIR_SIZE = 2;
const SUIT_SIZE = 9;
const ORPHANS = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
const FACES = Array.from({ length: TILE_KIND_COUNT }, (_, tile) => tile);
const SUITED_FACES = FACES.slice(0, TILE_HONOR_START);
const SHAPE_KEY_SEPARATOR = ",";

/**
 * @typedef {object} MahjongShape
 * @property {(typeof MahjongHandKind)[keyof typeof MahjongHandKind]} kind 胡型。
 * @property {number|null} pair 普通胡型的将牌面。
 * @property {{type: (typeof MahjongGroupType)[keyof typeof MahjongGroupType], tiles: number[]}[]} groups 手牌拆出的刻、顺，鸣牌保持独立。
 * @property {number[]} tiles 所有手牌在宝牌替代后的牌面，按编号排序。
 */

/** 每种面子的编号唯一。递归只需检查包含当前最小实牌的面子。 */
const GROUPS = FACES.flatMap(tile => {
  const groups = [{ id: TILE_KIND_COUNT + tile, type: MahjongGroupType.Triplet, tiles: [tile, tile, tile] }];
  if (isSuited(tile) && tile % SUIT_SIZE <= SUIT_SIZE - SET_SIZE) {
    groups.push({ id: tile, type: MahjongGroupType.Sequence, tiles: [tile, tile + 1, tile + 2] });
  }
  return groups;
});
const SUITED_GROUPS = GROUPS.filter(group => isSuited(group.tiles[0]));
const GROUPS_BY_FACE = FACES.map(tile => GROUPS.filter(group => group.tiles.includes(tile)));

/** 校验固定组合并返回占用的面子数，非法返回 -1。花与附加亮字不消耗手牌面子。 */
function meldSlots(meld) {
  if (!Array.isArray(meld?.tiles) || !meld.tiles.length) return -1;
  const { type, tiles } = meld;
  if (type === MahjongSpecialMeld.Flower) return tiles.every(isFlower) ? 0 : -1;
  if (type === MahjongSpecialMeld.HonorBank) {
    return Number.isInteger(meld.slots) && meld.slots > 0 && tiles.length >= SET_SIZE * meld.slots
      && tiles.every(isHonor) ? meld.slots : -1;
  }
  if (type === MahjongAction.Chi) {
    const [a, b, c] = tiles.slice().sort((left, right) => left - right);
    return tiles.length === SET_SIZE && isSuited(a) && isSuited(c) && Math.floor(a / SUIT_SIZE) === Math.floor(c / SUIT_SIZE)
      && b === a + 1 && c === b + 1 ? 1 : -1;
  }
  const size = type === MahjongAction.Peng ? SET_SIZE : MAHJONG_KONG_TYPES.includes(type) ? 4 : 0;
  return tiles.length === size && !isFlower(tiles[0]) && tiles.every(tile => tile === tiles[0]) ? 1 : -1;
}

/** 同时检查手牌张数、固定面子、启用牌种和实际副本数；胡牌与听口共用这一次校验。 */
function prepare(hand, melds, rules, wildTile, missingTileCount) {
  if (!Array.isArray(hand) || !Array.isArray(melds) || !rules) return null;
  const faces = rules.includeHonors === false ? SUITED_FACES : FACES;
  const enabled = tile => Number.isInteger(tile) && tile >= 0
    && (tile < faces.length || (rules.includeFlowers && isFlower(tile)));
  if (wildTile !== null && !enabled(wildTile)) return null;
  const physical = Array(TILE_FLOWER_END + 1).fill(0);
  if (rules.useWildTile && wildTile !== null) physical[wildTile]++; // 预留区展示的宝牌。
  const counts = Array(TILE_KIND_COUNT).fill(0);
  let slots = 0;
  let hasBank = false;
  for (const meld of melds) {
    const size = meldSlots(meld);
    if (size < 0) return null;
    slots += size;
    if (meld.type === MahjongSpecialMeld.HonorBank) {
      if (hasBank) return null;
      hasBank = true;
    }
    for (const tile of meld.tiles) {
      if (!enabled(tile) || ++physical[tile] > (isFlower(tile) ? 1 : 4)) return null;
    }
  }
  const groupsNeeded = SETS_PER_HAND - slots;
  if (groupsNeeded < 0 || hand.length + missingTileCount !== groupsNeeded * SET_SIZE + PAIR_SIZE) return null;
  let wilds = 0;
  for (const tile of hand) {
    if (!enabled(tile) || isFlower(tile) || ++physical[tile] > 4) return null;
    if (tile === wildTile) wilds++;
    else counts[tile]++;
  }
  return { faces, physical, counts, wilds, groupsNeeded, allowHonorPair: !rules.datongHonors || hasBank };
}

/** 穷举面子，优先用实牌。某张实牌与代替同面值的宝牌可对调，因此不必枚举同一拆解内的交换。 */
function visitGroups(counts, wilds, left, choices, groups, complete) {
  if (!left) return complete(groups);
  const pivot = counts.findIndex(count => count > 0);
  for (const group of pivot < 0 ? choices : GROUPS_BY_FACE[pivot]) {
    const natural = [];
    for (const tile of group.tiles) {
      if (counts[tile] > 0) {
        counts[tile]--;
        natural.push(tile);
      }
    }
    const needed = SET_SIZE - natural.length;
    let done = false;
    if (needed <= wilds) {
      groups.push(group);
      done = visitGroups(counts, wilds - needed, left - 1, choices, groups, complete);
      groups.pop();
    }
    for (const tile of natural) counts[tile]++;
    if (done) return true;
  }
  return false;
}

/** 七对先补齐单张，余下的成对宝牌可赋给任意牌面，包括已组成的对子。 */
function visitSevenPairs(counts, wilds, faces, collect) {
  const tiles = [];
  for (const tile of faces) {
    const count = counts[tile];
    wilds -= count % PAIR_SIZE;
    if (wilds < 0) return false;
    if (collect) for (let i = 0; i < count + count % PAIR_SIZE; i++) tiles.push(tile);
  }
  if (!collect) return true;
  /** 只按非递减顺序为全宝对子选牌，以免枚举相同结果。 */
  function addPairs(remaining, first) {
    if (!remaining) {
      collect(MahjongHandKind.SevenPairs, null, [], tiles);
      return;
    }
    for (let i = first; i < faces.length; i++) {
      tiles.push(faces[i], faces[i]);
      addPairs(remaining - PAIR_SIZE, i);
      tiles.length -= PAIR_SIZE;
    }
  }
  addPairs(wilds, 0);
  return false;
}

/** 文档规定十三种幺九字牌齐全后，余下的一张可以是任意手牌，包括数牌中张。 */
function visitOrphans(counts, wilds, faces, collect) {
  if (faces.length !== TILE_KIND_COUNT) return false;
  const missing = ORPHANS.filter(tile => counts[tile] === 0);
  if (missing.length > wilds) return false;
  if (!collect) return true;
  if (wilds > missing.length) {
    for (const tile of faces) collect(MahjongHandKind.ThirteenOrphans, null, [], [...ORPHANS, tile]);
  } else {
    const extra = faces.find(tile => counts[tile] > (ORPHANS.includes(tile) ? 1 : 0));
    collect(MahjongHandKind.ThirteenOrphans, null, [], [...ORPHANS, extra]);
  }
  return false;
}

/** 未传 collect 时在首个有效拆解处结束，听口筛选不会分配所有候选牌型。 */
function search(prepared, wilds, fan, collect) {
  const { counts, faces, groupsNeeded, allowHonorPair } = prepared;
  if (groupsNeeded === SETS_PER_HAND) {
    if (fan?.[MahjongFan.sevenPairs] > 0 && visitSevenPairs(counts, wilds, faces, collect)) return true;
    if (fan?.[MahjongFan.thirteenOrphans] > 0 && visitOrphans(counts, wilds, faces, collect)) return true;
  }
  const choices = faces === FACES ? GROUPS : SUITED_GROUPS;
  for (const pair of faces) {
    if (!allowHonorPair && isHonor(pair)) continue;
    const natural = Math.min(counts[pair], PAIR_SIZE);
    const remaining = wilds - (PAIR_SIZE - natural);
    if (remaining < 0) continue;
    counts[pair] -= natural;
    const done = visitGroups(counts, remaining, groupsNeeded, choices, [], groups => {
      if (!collect) return true;
      collect(MahjongHandKind.Standard, pair, groups, null);
      return false;
    });
    counts[pair] += natural;
    if (done) return true;
  }
  return false;
}

/** @returns {MahjongShape[]} 所有不同的胡牌拆解，返回对象与手牌和内部查找表隔离。 */
export function findWinningHands(hand, melds = [], rules = createMahjongRules(), wildTile = null) {
  const prepared = prepare(hand, melds, rules, wildTile, 0);
  if (!prepared) return [];
  const results = new Map();
  search(prepared, prepared.wilds, rules.fan, (kind, pair, groups, tiles) => {
    const ordered = groups.slice().sort((a, b) => a.id - b.id);
    const resolved = tiles ?? [pair, pair, ...ordered.flatMap(group => group.tiles)];
    const key = kind === MahjongHandKind.Standard ? [kind, pair, ...ordered.map(group => group.id)].join(SHAPE_KEY_SEPARATOR)
      : [kind, ...resolved].join(SHAPE_KEY_SEPARATOR);
    if (!results.has(key)) results.set(key, {
      kind, pair, groups: ordered.map(group => ({ type: group.type, tiles: [...group.tiles] })),
      tiles: resolved.slice().sort((a, b) => a - b),
    });
  });
  return [...results.values()];
}

/** @returns {boolean} 是否可胡，包括允许的特殊胡型。 */
export function isWinningHand(hand, melds = [], rules = createMahjongRules(), wildTile = null) {
  const prepared = prepare(hand, melds, rules, wildTile, 0);
  return !!prepared && search(prepared, prepared.wilds, rules.fan);
}

/** @returns {number[]} 胡口按牌面升序列出，排除己方和宝牌指示牌已用尽的面值。 */
export function findWaits(hand, melds = [], rules = createMahjongRules(), wildTile = null) {
  const prepared = prepare(hand, melds, rules, wildTile, 1);
  if (!prepared) return [];
  return prepared.faces.filter(tile => {
    if (prepared.physical[tile] >= 4) return false;
    if (tile === wildTile) return search(prepared, prepared.wilds + 1, rules.fan);
    prepared.counts[tile]++;
    const win = search(prepared, prepared.wilds, rules.fan);
    prepared.counts[tile]--;
    return win;
  });
}
