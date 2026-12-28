import {
  MAHJONG_KONG_TYPES, MahjongAction, MahjongFan, MahjongGroupType, MahjongHandKind, MahjongSpecialMeld,
} from "./mahjong_constants.js";
import { createMahjongRules } from "./mahjong_rules.js";
import {
  DRAGON_TILES, isCallBlocked, isFlower, isHonor, isSuited, isTerminal, MAHJONG_SUITS, RED_CENTER, tileSuit, TILE_KIND_COUNT,
  TILE_HONOR_START, TILE_FLOWER_END, WIND_TILES,
} from "./mahjong_tiles.js";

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

/** 是否为吃、碰或明杠等公开副露。 */
export function isOpenMeld(meld) {
  return [MahjongAction.Chi, MahjongAction.Peng, MahjongAction.ExposedKong, MahjongAction.AddedKong]
    .includes(meld?.type);
}

/** 是否为 2、5、8 数牌。 */
export function isJiangTile(tile) {
  return isSuited(tile) && [1, 4, 7].includes(tile % SUIT_SIZE);
}

/** 是否为幺九牌或字牌。 */
function isTerminalOrHonor(tile) {
  return isHonor(tile) || isTerminal(tile);
}

/** 满足刻子条件的固定组合，不包含单张杠和未成套的普通亮字。 */
export function isPungMeld(meld) {
  return meld.type === MahjongAction.Peng || MAHJONG_KONG_TYPES.includes(meld.type)
    || meld.type === MahjongSpecialMeld.WindKong || meld.type === MahjongSpecialMeld.DragonKong;
}

/** 校验固定组合并返回占用的面子数；附加亮字、花和单张杠不占面子。 */
function meldSlots(meld, wildTile) {
  if (!Array.isArray(meld?.tiles) || !meld.tiles.length) return -1;
  const { type, tiles } = meld;
  if (type === MahjongSpecialMeld.Flower) return tiles.every(isFlower) ? 0 : -1;
  if (type === MahjongSpecialMeld.SingleKong) {
    return tiles.length === 1 && (tiles[0] === RED_CENTER || tiles[0] === wildTile) ? 0 : -1;
  }
  if (type === MahjongSpecialMeld.WindKong) {
    return tiles.length === 4 && WIND_TILES.every(tile => tiles.includes(tile)) ? 1 : -1;
  }
  if (type === MahjongSpecialMeld.DragonKong) {
    return tiles.length === SET_SIZE && DRAGON_TILES.every(tile => tiles.includes(tile)) ? 1 : -1;
  }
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

/** 同时检查手牌张数、固定面子、缺门和实际副本数，胡牌与听口共用这一次校验。 */
function prepare(hand, melds, rules, wildTile, missingTileCount, missingSuit, context = {}) {
  if (!Array.isArray(hand) || !Array.isArray(melds) || !rules) return null;
  if (rules.requireOpen && !melds.some(isOpenMeld)) return null;
  if (!missingTileCount && context.selfDraw === false && Number.isInteger(context.winningTile)
    && isCallBlocked(context.winningTile, rules, wildTile)) return null;
  const absent = rules.requireMissingSuit ? new Set(MAHJONG_SUITS) : null;
  const faces = rules.includeHonors === false ? SUITED_FACES : FACES;
  const enabled = tile => Number.isInteger(tile) && tile >= 0
    && (tile < faces.length || (rules.includeFlowers && isFlower(tile)));
  if (wildTile !== null && !enabled(wildTile)) return null;
  const physical = Array(TILE_FLOWER_END + 1).fill(0);
  const indicatorTile = rules.wildFromNext ? context.indicatorTile : wildTile;
  if (rules.useWildTile && indicatorTile !== null && indicatorTile !== undefined) {
    if (!enabled(indicatorTile)) return null;
    physical[indicatorTile]++; // 预留区展示的指示牌。
  }
  const counts = Array(TILE_KIND_COUNT).fill(0);
  let slots = 0;
  let hasBank = false;
  for (const meld of melds) {
    const size = meldSlots(meld, wildTile);
    if (size < 0) return null;
    slots += size;
    if (meld.type === MahjongSpecialMeld.HonorBank) {
      if (hasBank) return null;
      hasBank = true;
    }
    for (const tile of meld.tiles) {
      if (!enabled(tile) || (meld.type !== MahjongSpecialMeld.SingleKong && isCallBlocked(tile, rules, wildTile))
        || ++physical[tile] > (isFlower(tile) ? 1 : 4)) return null;
      if (meld.type !== MahjongSpecialMeld.SingleKong) absent?.delete(tileSuit(tile));
    }
  }
  const groupsNeeded = SETS_PER_HAND - slots;
  if (groupsNeeded < 0 || hand.length + missingTileCount !== groupsNeeded * SET_SIZE + PAIR_SIZE) return null;
  let wilds = 0;
  for (const tile of hand) {
    if (!enabled(tile) || isFlower(tile) || (rules.redCenterKong && tile === RED_CENTER) || ++physical[tile] > 4) return null;
    absent?.delete(tileSuit(tile));
    if (tile === wildTile) wilds++;
    else counts[tile]++;
  }
  // 单独分析牌型时可以不指定缺门。已有两门时，听口不能补齐第三门。
  let blockedSuit = null;
  if (absent) {
    if (!absent.size || (missingSuit !== null && !absent.has(missingSuit))) return null;
    blockedSuit = missingSuit ?? (absent.size === 1 ? [...absent][0] : null);
  }
  const ordinaryMelds = melds.filter(meld => meld.type !== MahjongSpecialMeld.SingleKong
    && meld.type !== MahjongSpecialMeld.Flower);
  return {
    faces, physical, counts, wilds, groupsNeeded, blockedSuit, melds: ordinaryMelds,
    allowHonorPair: !rules.datongHonors || hasBank,
  };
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
function visitSevenPairs(counts, wilds, faces, collect, distinct) {
  const tiles = [];
  const used = new Set();
  for (const tile of faces) {
    const count = counts[tile];
    if (distinct && count > PAIR_SIZE) return false;
    if (count > 0 && distinct) used.add(tile);
    if (count % PAIR_SIZE) wilds -= 1;
    if (collect) for (let i = 0; i < count + count % PAIR_SIZE; i++) tiles.push(tile);
    if (wilds < 0) return false;
  }
  if (!collect) return true;
  /** 只按非递减顺序为全宝对子选牌，以免枚举相同结果。 */
  function addPairs(remaining, first) {
    if (!remaining) {
      return !!collect(MahjongHandKind.SevenPairs, null, [], tiles);
    }
    for (let i = first; i < faces.length; i++) {
      const tile = faces[i];
      if (distinct && used.has(tile)) continue;
      tiles.push(tile, tile);
      used.add(tile);
      const done = addPairs(remaining - PAIR_SIZE, distinct ? i + 1 : i);
      used.delete(tile);
      tiles.length -= PAIR_SIZE;
      if (done) return true;
    }
    return false;
  }
  return addPairs(wilds, 0);
}

/** 检查十三幺；严格规则要求第十四张也来自十三种幺九字牌。 */
function visitOrphans(counts, wilds, faces, collect, strict = false) {
  if (faces.length !== TILE_KIND_COUNT) return false;
  if (strict && faces.some(tile => !ORPHANS.includes(tile) && counts[tile] > 0)) return false;
  const missing = ORPHANS.filter(tile => counts[tile] === 0);
  if (missing.length > wilds) return false;
  if (strict) {
    const extras = ORPHANS.reduce((sum, tile) => sum + Math.max(0, counts[tile] - 1), 0);
    if (extras > 1 || wilds !== missing.length + 1 - extras) return false;
  }
  if (!collect) return true;
  if (wilds > missing.length) {
    for (const tile of faces) {
      if (!strict || ORPHANS.includes(tile)) collect(MahjongHandKind.ThirteenOrphans, null, [], [...ORPHANS, tile]);
    }
  } else {
    const extra = faces.find(tile => counts[tile] > (ORPHANS.includes(tile) ? 1 : 0));
    collect(MahjongHandKind.ThirteenOrphans, null, [], [...ORPHANS, extra]);
  }
  return false;
}

/** 固定面子与当前拆解合并后的有效牌面。 */
function effectiveTiles(prepared, tiles) {
  return [...tiles, ...prepared.melds.flatMap(meld => meld.tiles)];
}

/** 标准解及其鸣牌是否具备要求的牌型特征。 */
function shapeAllowed(prepared, kind, pair, groups, tiles, rules, context, wildsUsed) {
  const overLimit = wildsUsed > rules.maxWildForSmallWin;
  if (!rules.requirePung && !rules.requireAllSuits && !rules.requireTerminalOrHonor
    && !rules.require258Pair && !rules.redCenterKong && !overLimit) return true;
  const complete = effectiveTiles(prepared, tiles);
  if (rules.redCenterKong && complete.includes(RED_CENTER)) return false;
  const hasPung = groups.some(group => group.type === MahjongGroupType.Triplet)
    || prepared.melds.some(isPungMeld);
  const allPungs = kind === MahjongHandKind.Standard
    && groups.every(group => group.type === MahjongGroupType.Triplet)
    && !prepared.melds.some(meld => meld.type === MahjongAction.Chi || meld.type === MahjongSpecialMeld.HonorBank);
  const suits = new Set(complete.map(tileSuit).filter(Boolean));
  const all258 = complete.length > 0 && complete.every(isJiangTile);
  const allHonors = complete.length > 0 && complete.every(isHonor);
  const pureFlush = suits.size === 1 && complete.every(isSuited);
  const fullCaller = prepared.groupsNeeded === 0 && prepared.melds.length === SETS_PER_HAND
    && prepared.melds.every(isOpenMeld) && !context.selfDraw;
  const bigWin = pureFlush || allPungs || all258 || allHonors || fullCaller
    || (context.afterKong === true && context.selfDraw === true)
    || (context.lastDraw === true && context.selfDraw === true) || context.robKong === true;

  if (rules.requireAllSuits && !MAHJONG_SUITS.every(suit => suits.has(suit))) return false;
  if (rules.requireTerminalOrHonor && !complete.some(isTerminalOrHonor)) return false;
  if (rules.requirePung && !hasPung && !(rules.dragonPairAsPung && DRAGON_TILES.includes(pair))) return false;
  if (rules.require258Pair && kind === MahjongHandKind.Standard && !isJiangTile(pair)
    && !pureFlush && !allPungs && !all258 && !allHonors) return false;
  return !overLimit || bigWin;
}

/** 特殊松型只限制实牌所在类别，宝牌以合法的代表牌面加入返回拆解。 */
function visitLooseShape(prepared, rules, collect, wilds) {
  const { counts } = prepared;
  if (!rules.allowLooseJiang && !rules.allowLooseHonors) return false;
  const natural = prepared.melds.flatMap(meld => meld.tiles);
  const handNatural = [];
  for (const tile of FACES) for (let i = 0; i < counts[tile]; i++) {
    natural.push(tile);
    handNatural.push(tile);
  }
  const looseJiang = rules.allowLooseJiang && natural.every(isJiangTile);
  const looseHonors = rules.allowLooseHonors && natural.every(isHonor);
  if (!looseJiang && !looseHonors) return false;
  const wildTiles = [];
  if (looseJiang) {
    const suits = new Set(natural.map(tileSuit).filter(Boolean));
    for (const suit of MAHJONG_SUITS) {
      if (rules.requireAllSuits && !suits.has(suit)) {
        if (wildTiles.length >= wilds) return false;
        wildTiles.push(MAHJONG_SUITS.indexOf(suit) * SUIT_SIZE + 1);
      }
    }
    while (wildTiles.length < wilds) wildTiles.push(1);
  } else {
    if (rules.requireAllSuits) return false;
    wildTiles.push(...Array(wilds).fill(WIND_TILES[0]));
  }
  if (rules.requireTerminalOrHonor && !looseHonors) return false;
  const hasPungMeld = prepared.melds.some(isPungMeld);
  const hasLoosePung = FACES.some(tile => counts[tile] + wilds >= SET_SIZE);
  const hasLooseDragonPair = rules.dragonPairAsPung && DRAGON_TILES.some(tile => counts[tile] + wilds >= PAIR_SIZE);
  if (rules.requirePung && !hasPungMeld && !hasLoosePung && !hasLooseDragonPair) return false;
  if (collect) {
    const kind = looseJiang ? MahjongHandKind.LooseJiang : MahjongHandKind.LooseHonors;
    collect(kind, null, [], [...handNatural, ...wildTiles]);
  }
  return true;
}

/** 未传 collect 时在首个有效拆解处结束，听口筛选不会分配所有候选牌型。 */
function search(prepared, wilds, fan, rules, context, collect) {
  const { counts, faces, groupsNeeded, allowHonorPair } = prepared;
  // 乱将、乱风与普通拆解可能同时成立。算分时还需保留能叠加碰碰胡的拆法。
  if (visitLooseShape(prepared, rules, collect, wilds) && !collect) return true;
  if (groupsNeeded === SETS_PER_HAND) {
    if (fan?.[MahjongFan.sevenPairs] > 0) {
      let found = false;
      visitSevenPairs(counts, wilds, faces, (kind, pair, groups, tiles) => {
        if (!shapeAllowed(prepared, kind, pair, groups, tiles, rules, context, wilds)) return false;
        found = true;
        if (collect) collect(kind, pair, groups, tiles);
        return !collect;
      }, rules.distinctSevenPairs === true);
      if (found && !collect) return true;
    }
    if (fan?.[MahjongFan.thirteenOrphans] > 0) {
      let found = false;
      const acceptOrphans = (kind, pair, groups, tiles) => {
        if (!shapeAllowed(prepared, kind, pair, groups, tiles, rules, context, wilds)) return false;
        found = true;
        if (collect) collect(kind, pair, groups, tiles);
        return !collect;
      };
      visitOrphans(counts, wilds, faces, acceptOrphans, rules.strictOrphans);
      if (found && !collect) return true;
    }
  }
  const choices = faces === FACES ? GROUPS : SUITED_GROUPS;
  for (const pair of faces) {
    if (!allowHonorPair && isHonor(pair)) continue;
    const natural = Math.min(counts[pair], PAIR_SIZE);
    const remaining = wilds - (PAIR_SIZE - natural);
    if (remaining < 0) continue;
    counts[pair] -= natural;
    const done = visitGroups(counts, remaining, groupsNeeded, choices, [], groups => {
      const resolved = [pair, pair, ...groups.flatMap(group => group.tiles)];
      if (!shapeAllowed(prepared, MahjongHandKind.Standard, pair, groups, resolved, rules, context, wilds)) return false;
      if (!collect) return true;
      collect(MahjongHandKind.Standard, pair, groups, null);
      return false;
    });
    counts[pair] += natural;
    if (done) return true;
  }
  return false;
}

/**
 * @param {number[]} hand 未鸣出的手牌。
 * @param {object[]} [melds] 固定鸣牌。
 * @param {object} [rules] 当前规则池开关。
 * @param {number|null} [wildTile] 万能牌面。
 * @param {string|null} [missingSuit] 定缺花色。
 * @param {{selfDraw?: boolean, afterKong?: boolean, robKong?: boolean, lastDraw?: boolean, indicatorTile?: number|null}} [context] 当前胡牌过程和真实指示牌。
 * @returns {MahjongShape[]} 所有不同的胡牌拆解，返回对象与输入和内部查找表隔离。
 */
export function findWinningHands(hand, melds = [], rules = createMahjongRules(), wildTile = null, missingSuit = null, context = {}) {
  context = context && typeof context === "object" ? context : {};
  const prepared = prepare(hand, melds, rules, wildTile, 0, missingSuit, context);
  if (!prepared) return [];
  const results = new Map();
  search(prepared, prepared.wilds, rules.fan, rules, context, (kind, pair, groups, tiles) => {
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

/**
 * @param {number[]} hand 未鸣出的手牌。
 * @param {object[]} [melds] 固定鸣牌。
 * @param {object} [rules] 当前规则池开关。
 * @param {number|null} [wildTile] 万能牌面。
 * @param {string|null} [missingSuit] 定缺花色。
 * @param {{selfDraw?: boolean, afterKong?: boolean, robKong?: boolean, lastDraw?: boolean, indicatorTile?: number|null}} [context] 当前胡牌过程和真实指示牌。
 * @returns {boolean} 是否可胡，包括允许的特殊胡型。
 */
export function isWinningHand(hand, melds = [], rules = createMahjongRules(), wildTile = null, missingSuit = null, context = {}) {
  context = context && typeof context === "object" ? context : {};
  const prepared = prepare(hand, melds, rules, wildTile, 0, missingSuit, context);
  return !!prepared && search(prepared, prepared.wilds, rules.fan, rules, context);
}

/**
 * 检查听牌中的三张相同牌是否在每一种拆法中都只能作刻子。
 * 立直后暗杠要考虑理论上的第五张，即使它不能成为实际听口。仅模拟补一张时跳过张数上限。
 */
export function isFixedTriplet(hand, melds, tile, rules) {
  const prepared = prepare(hand, melds, rules, null, 1, null);
  if (!prepared || prepared.counts[tile] !== SET_SIZE) return false;
  for (const face of prepared.faces) {
    let split = false;
    prepared.counts[face]++;
    search(prepared, 0, rules.fan, rules, {}, (_kind, _pair, groups) => {
      if (!groups.some(group => group.type === MahjongGroupType.Triplet && group.tiles[0] === tile)) split = true;
    });
    prepared.counts[face]--;
    if (split) return false;
  }
  return true;
}

/**
 * @param {number[]} hand 当前未完成的手牌。
 * @param {object[]} [melds] 固定鸣牌。
 * @param {object} [rules] 当前规则池开关。
 * @param {number|null} [wildTile] 万能牌面。
 * @param {string|null} [missingSuit] 定缺花色。
 * @param {{selfDraw?: boolean, afterKong?: boolean, robKong?: boolean, lastDraw?: boolean, indicatorTile?: number|null}} [context] 胡牌上下文；未指定自摸时同时考虑普通自摸和全求人炮胡。
 * @returns {number[]} 胡口按牌面升序列出，排除己方和宝牌指示牌已用尽的面值。
 */
export function findWaits(hand, melds = [], rules = createMahjongRules(), wildTile = null, missingSuit = null, context = {}) {
  context = context && typeof context === "object" ? context : {};
  const prepared = prepare(hand, melds, rules, wildTile, 1, missingSuit, context);
  if (!prepared) return [];
  const hasFullCaller = prepared.groupsNeeded === 0 && prepared.melds.length === SETS_PER_HAND
    && prepared.melds.every(isOpenMeld);
  const contexts = context.selfDraw === undefined
    ? (hasFullCaller ? [{ ...context, selfDraw: false }, { ...context, selfDraw: true }] : [{ ...context, selfDraw: true }])
    : [context];
  return prepared.faces.filter(tile => {
    if (prepared.blockedSuit && tileSuit(tile) === prepared.blockedSuit) return false;
    if (rules.redCenterKong && tile === RED_CENTER) return false;
    if (prepared.physical[tile] >= 4) return false;
    if (tile === wildTile) return contexts.some(candidateContext =>
      (!rules.blockWildCalls || candidateContext.selfDraw) && search(prepared, prepared.wilds + 1, rules.fan, rules, candidateContext));
    prepared.counts[tile]++;
    const win = contexts.some(candidateContext => search(prepared, prepared.wilds, rules.fan, rules, candidateContext));
    prepared.counts[tile]--;
    return win;
  });
}
