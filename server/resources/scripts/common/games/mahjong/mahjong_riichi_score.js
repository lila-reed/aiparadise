import { MAHJONG_KONG_TYPES, MahjongAction, MahjongGroupType, MahjongHandKind } from "./mahjong_constants.js";
import { isOpenMeld } from "./mahjong_hand.js";
import { DRAGON_TILES as DRAGONS, WIND_TILES as WINDS, isHonor, isSuited, isTerminal } from "./mahjong_tiles.js";

const [EAST, SOUTH] = WINDS;
const GREEN_DRAGON = 32;
const GREEN_TILES = [10, 11, 12, 14, 16, GREEN_DRAGON];
const MANGAN_BASE = 2000;
const YAKUMAN_BASE = 8000;
const YAKUMAN_HAN = 13;

/** 役种和加番牌各用独立标识，避免与可编辑番表重名。 */
export const RIICHI_FAN_NAMES = Object.freeze({
  jpRiichi: "立直",
  jpDoubleRiichi: "两立直",
  jpIppatsu: "一发",
  jpMenzenTsumo: "门前清自摸和",
  jpPinfu: "平和",
  jpIipeikou: "一杯口",
  jpRyanpeikou: "两杯口",
  jpTanyao: "断幺九",
  jpYakuhai: "役牌",
  jpChankan: "抢杠",
  jpRinshan: "岭上开花",
  jpHaitei: "海底摸月",
  jpHoutei: "河底捞鱼",
  jpChiitoitsu: "七对子",
  jpIttsuu: "一气通贯",
  jpSanshokuDoujun: "三色同顺",
  jpSanshokuDoukou: "三色同刻",
  jpToitoi: "对对和",
  jpSanankou: "三暗刻",
  jpSankantsu: "三杠子",
  jpChanta: "混全带幺九",
  jpHonroutou: "混老头",
  jpShousangen: "小三元",
  jpHonitsu: "混一色",
  jpJunchan: "纯全带幺九",
  jpChinitsu: "清一色",
  jpRenhou: "人和",
  jpTenhou: "天和",
  jpChiihou: "地和",
  jpKokushi: "国士无双",
  jpChuuren: "九莲宝灯",
  jpRyuuiisou: "绿一色",
  jpSuuankou: "四暗刻",
  jpSuukantsu: "四杠子",
  jpChinroutou: "清老头",
  jpTsuuiisou: "字一色",
  jpDaisangen: "大三元",
  jpShousuushii: "小四喜",
  jpDaisuushii: "大四喜",
  jpDora: "宝牌",
  jpUraDora: "里宝牌",
});

/** 将手中面子与固定副露统一为含明暗、杠牌标记的计分面子。保留引用以定位荣和的刻子。 */
function normalizeGroup(group, concealed) {
  const tiles = Array.isArray(group?.tiles) ? group.tiles.slice() : [];
  if (tiles.length < 3) return null;
  const type = group.type;
  const isSequence = type === MahjongGroupType.Sequence || type === MahjongAction.Chi;
  const isQuad = MAHJONG_KONG_TYPES.includes(type);
  const isTriplet = type === MahjongGroupType.Triplet || type === MahjongAction.Peng || isQuad;
  if (!isSequence && !isTriplet) return null;
  if (isSequence) tiles.sort((a, b) => a - b);
  return {
    type: isSequence ? "sequence" : "triplet",
    tiles,
    face: tiles[0],
    concealed: Boolean(concealed) || type === MahjongAction.ConcealedKong,
    quad: isQuad,
    source: group,
  };
}

/** 合并拆解面子与副露，暗杠保持门前。 */
function getGroups(shape, melds) {
  const groups = [];
  for (const group of shape?.groups ?? []) {
    const normalized = normalizeGroup(group, true);
    if (normalized) groups.push(normalized);
  }
  for (const meld of melds) {
    const normalized = normalizeGroup(meld, meld.type === MahjongAction.ConcealedKong);
    if (normalized) groups.push(normalized);
  }
  return groups;
}

/** 按牌面统计张数，包含杠牌的第四张。 */
function countsByFace(tiles) {
  const counts = new Map();
  for (const tile of tiles) counts.set(tile, (counts.get(tile) ?? 0) + 1);
  return counts;
}

/** 顺子以第一张牌作键，供一杯口与两杯口判断。 */
function sequenceCounts(groups) {
  const counts = new Map();
  for (const group of groups.filter(item => item.type === "sequence")) {
    const key = group.face;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** 同一张和牌可以进入不同顺子、刻子或雀头，逐种尝试边张、坎张与两面等听法。 */
function winningPlacements(shape, winningTile) {
  const placements = [];
  if (shape.pair === winningTile) placements.push({ type: "pair" });
  for (const group of shape.groups ?? []) {
    if (group.type !== MahjongGroupType.Sequence || !group.tiles.includes(winningTile)) continue;
    const values = group.tiles.slice().sort((a, b) => a - b);
    const rank = winningTile % 9;
    if ((rank === 2 && values[0] % 9 === 0) || (rank === 6 && values[0] % 9 === 6)) {
      placements.push({ type: "edge", group });
    } else if (values[2] - values[0] === 2 && winningTile === values[1]) {
      placements.push({ type: "closed", group });
    } else {
      placements.push({ type: "twoSided", group });
    }
  }
  for (const group of shape.groups ?? []) {
    if (group.type === MahjongGroupType.Triplet && group.tiles[0] === winningTile) {
      placements.push({ type: "triplet", group });
    }
  }
  // 七对子、国士无双没有标准面子，无需计算听牌符。
  return placements.length ? placements : [{ type: "unknown" }];
}

/** 连风雀头也只加两符。 */
function isValuePair(pair, seatWind, roundWind) {
  return pair !== null && (DRAGONS.includes(pair) || pair === seatWind || pair === roundWind);
}

/** 记录成立的役和宝牌加番。 */
function addPattern(patterns, id, fan) {
  if (fan > 0) patterns.push({ id, fan });
}

/** 根据一次合法拆解和具体和张位置计算普通役。 */
function ordinaryPatterns(shape, groups, tiles, context, closed, placement) {
  const patterns = [];
  const seatWind = context.seatWind;
  const roundWind = context.roundWind;
  const sequences = groups.filter(group => group.type === "sequence");
  const triplets = groups.filter(group => group.type === "triplet");
  const suits = new Set(tiles.filter(isSuited).map(tile => Math.floor(tile / 9)));
  const hasHonors = tiles.some(isHonor);
  const allSimple = tiles.length > 0 && tiles.every(tile => isSuited(tile) && tile % 9 >= 1 && tile % 9 <= 7);
  const allTerminalsHonors = tiles.length > 0 && tiles.every(tile => isHonor(tile) || isTerminal(tile));
  const hasTerminalsAndHonors = tiles.some(isTerminal) && hasHonors;
  if (allTerminalsHonors && hasTerminalsAndHonors) addPattern(patterns, "jpHonroutou", 2);

  if (context.doubleRiichi && closed) addPattern(patterns, "jpDoubleRiichi", 2);
  else if (context.declaredReady && closed) addPattern(patterns, "jpRiichi", 1);
  if (context.ippatsu && (context.declaredReady || context.doubleRiichi) && closed
    && !context.afterKong && !context.robKong) {
    addPattern(patterns, "jpIppatsu", 1);
  }
  if (context.selfDraw && closed) addPattern(patterns, "jpMenzenTsumo", 1);
  if (allSimple && (closed || context.openTanyao !== false)) addPattern(patterns, "jpTanyao", 1);

  let valueHan = 0;
  for (const group of triplets) {
    if (DRAGONS.includes(group.face)) valueHan += 1;
    if (group.face === seatWind) valueHan += 1;
    if (group.face === roundWind) valueHan += 1;
  }
  addPattern(patterns, "jpYakuhai", valueHan);
  if (context.robKong) addPattern(patterns, "jpChankan", 1);
  if (context.afterKong && context.selfDraw) addPattern(patterns, "jpRinshan", 1);
  if (context.lastDraw && context.selfDraw && !context.afterKong) addPattern(patterns, "jpHaitei", 1);
  if (context.lastDiscard && !context.selfDraw) addPattern(patterns, "jpHoutei", 1);

  if (shape.kind === MahjongHandKind.SevenPairs) addPattern(patterns, "jpChiitoitsu", 2);
  const seqCounts = sequenceCounts(groups);
  const duplicatePairs = [...seqCounts.values()].reduce((sum, count) => sum + Math.floor(count / 2), 0);
  if (closed && duplicatePairs >= 2) addPattern(patterns, "jpRyanpeikou", 3);
  else if (closed && duplicatePairs >= 1) addPattern(patterns, "jpIipeikou", 1);

  if (shape.kind === MahjongHandKind.Standard) {
    if (closed && groups.length === 4 && sequences.length === 4 && !isValuePair(shape.pair, seatWind, roundWind)
      && placement.type === "twoSided") addPattern(patterns, "jpPinfu", 1);
    if ([0, 9, 18].some(suitStart => [0, 3, 6].every(rank =>
      sequences.some(group => group.face === suitStart + rank)))) {
      addPattern(patterns, "jpIttsuu", closed ? 2 : 1);
    }
    const starts = new Set(seqCounts.keys());
    for (let rank = 0; rank < 7; rank++) {
      if ([rank, rank + 9, rank + 18].every(start => starts.has(start))) {
        addPattern(patterns, "jpSanshokuDoujun", closed ? 2 : 1);
        break;
      }
    }
    const tripletRanks = new Set(triplets.map(group => group.face % 9));
    if ([...tripletRanks].some(rank => [rank, rank + 9, rank + 18].every(face => triplets.some(group => group.face === face)))) {
      addPattern(patterns, "jpSanshokuDoukou", 2);
    }
    if (triplets.length === 4) addPattern(patterns, "jpToitoi", 2);
    const concealedTriplets = triplets.filter(group => group.concealed
      && !(placement.type === "triplet" && placement.group === group.source && !context.selfDraw)).length;
    if (concealedTriplets >= 3) addPattern(patterns, "jpSanankou", 2);
    if (groups.filter(group => group.quad).length >= 3) addPattern(patterns, "jpSankantsu", 2);

    const units = [...groups.map(group => group.tiles), [shape.pair, shape.pair]];
    const eachHasTerminalHonor = units.every(unit => unit.some(tile => isHonor(tile) || isTerminal(tile)));
    if (eachHasTerminalHonor && hasHonors && sequences.length > 0) addPattern(patterns, "jpChanta", closed ? 2 : 1);
    if (eachHasTerminalHonor && !hasHonors && sequences.length > 0) addPattern(patterns, "jpJunchan", closed ? 3 : 2);
    const dragonTriplets = triplets.filter(group => DRAGONS.includes(group.face)).length;
    if (dragonTriplets === 2 && DRAGONS.includes(shape.pair)) addPattern(patterns, "jpShousangen", 2);
  }

  const pureSuit = suits.size === 1 && !hasHonors;
  const halfFlush = suits.size === 1 && hasHonors;
  if (pureSuit) addPattern(patterns, "jpChinitsu", closed ? 6 : 5);
  else if (halfFlush) addPattern(patterns, "jpHonitsu", closed ? 3 : 2);

  return patterns;
}

/** 役满可以复合，不再叠加普通役与宝牌。 */
function yakumanPatterns(shape, groups, tiles, melds, context, closed, placement) {
  const patterns = [];
  const triplets = groups.filter(group => group.type === "triplet");
  const honorsOnly = tiles.length > 0 && tiles.every(isHonor);
  const terminalsOnly = tiles.length > 0 && tiles.every(isTerminal);
  if (context.heavenlyWin && context.selfDraw && closed && context.seatWind === EAST) addPattern(patterns, "jpTenhou", 13);
  if (context.earthlyWin && context.selfDraw && closed && context.seatWind !== EAST) addPattern(patterns, "jpChiihou", 13);
  if (shape.kind === MahjongHandKind.ThirteenOrphans) addPattern(patterns, "jpKokushi", 13);
  if (tiles.length > 0 && tiles.every(tile => GREEN_TILES.includes(tile))) addPattern(patterns, "jpRyuuiisou", 13);
  if (terminalsOnly) addPattern(patterns, "jpChinroutou", 13);
  if (honorsOnly) addPattern(patterns, "jpTsuuiisou", 13);
  if (triplets.filter(group => DRAGONS.includes(group.face)).length === 3) addPattern(patterns, "jpDaisangen", 13);
  const windTriplets = triplets.filter(group => WINDS.includes(group.face)).length;
  if (windTriplets === 4) addPattern(patterns, "jpDaisuushii", 13);
  else if (windTriplets === 3 && WINDS.includes(shape.pair)) addPattern(patterns, "jpShousuushii", 13);

  const concealedTriplets = triplets.filter(group => group.concealed
    && !(placement.type === "triplet" && placement.group === group.source && !context.selfDraw));
  if (closed && concealedTriplets.length === 4 && (context.selfDraw || placement.type === "pair")) {
    addPattern(patterns, "jpSuuankou", 13);
  }
  if (groups.filter(group => group.quad).length === 4) addPattern(patterns, "jpSuukantsu", 13);

  if (closed && melds.length === 0 && shape.kind === MahjongHandKind.Standard && tiles.length === 14) {
    const suits = new Set(tiles.filter(isSuited).map(tile => Math.floor(tile / 9)));
    if (suits.size === 1 && tiles.every(isSuited)) {
      const base = Array(9).fill(1);
      base[0] = 3;
      base[8] = 3;
      const start = [...suits][0] * 9;
      const suitCounts = Array(9).fill(0);
      for (const tile of tiles) suitCounts[tile - start]++;
      const extras = suitCounts.map((count, index) => count - base[index]);
      if (extras.reduce((sum, count) => sum + count, 0) === 1 && extras.every(count => count >= 0)) {
        addPattern(patterns, "jpChuuren", 13);
      }
    }
  }
  return patterns;
}

/** 同一张宝牌可以被多个指示牌指到，每次都加番。 */
function doraCount(tiles, doraTiles) {
  const counts = countsByFace(tiles);
  return doraTiles.reduce((total, tile) => total + (counts.get(tile) ?? 0), 0);
}

/** 计算底符、门前荣和、听牌方式、雀头和明暗刻杠，最后向上进十。 */
function fuFor(shape, groups, context, closed, placement, hasPinfu) {
  if (shape.kind === MahjongHandKind.SevenPairs) return 25;
  if (shape.kind === MahjongHandKind.ThirteenOrphans) return 0;
  let fu = 20;
  if (!context.selfDraw && closed) fu += 10;
  if (context.selfDraw && !hasPinfu) fu += 2;
  if (placement.type === "edge" || placement.type === "closed" || placement.type === "pair") fu += 2;
  const seatWind = context.seatWind;
  const roundWind = context.roundWind;
  if (isValuePair(shape.pair, seatWind, roundWind)) fu += 2;
  for (const group of groups) {
    if (group.type !== "triplet") continue;
    const completedByRon = placement.type === "triplet" && placement.group === group.source && !context.selfDraw;
    const concealed = group.concealed && !completedByRon;
    const terminalOrHonor = isHonor(group.face) || isTerminal(group.face);
    const base = group.quad ? (concealed ? 16 : 8) : (concealed ? 4 : 2);
    fu += base * (terminalOrHonor ? 2 : 1);
  }
  const otherFu = fu - 20;
  if (!closed && !context.selfDraw && groups.every(group => group.type === "sequence")
    && !isValuePair(shape.pair, seatWind, roundWind) && placement.type === "twoSided" && otherFu === 0) {
    fu += 10;
  }
  return Math.ceil(fu / 10) * 10;
}

/** 满贯以上按档计价，3 番 60 符与 4 番 30 符切上满贯。 */
function basePointsFor(fan, fu) {
  if (fan >= YAKUMAN_HAN) return YAKUMAN_BASE;
  if (fan >= 11) return 6000;
  if (fan >= 8) return 4000;
  if (fan >= 6) return 3000;
  if (fan >= 5) return MANGAN_BASE;
  const value = fu * 2 ** (fan + 2);
  return value >= 1920 ? MANGAN_BASE : value;
}

/** 先判役满，再比较普通和牌与不复合其他役的人和。宝牌不能充当起和役。 */
function scorePlacement(shape, groups, tiles, melds, context, closed, placement) {
  const yakumanPatternsList = yakumanPatterns(shape, groups, tiles, melds, context, closed, placement);
  if (yakumanPatternsList.length) {
    const yakuman = yakumanPatternsList.length;
    return {
      fan: YAKUMAN_HAN * yakuman,
      fu: 0,
      basePoints: YAKUMAN_BASE * yakuman,
      patterns: yakumanPatternsList,
      shape,
      yakuman,
    };
  }

  const patterns = ordinaryPatterns(shape, groups, tiles, context, closed, placement);
  const hasYaku = patterns.length > 0;
  const renhou = context.renhou && closed && !context.selfDraw;
  if (!hasYaku && !renhou) return null;
  const dora = doraCount(tiles, context.doraTiles ?? []);
  const uraDora = closed && (context.declaredReady || context.doubleRiichi)
    ? doraCount(tiles, context.uraDoraTiles ?? []) : 0;
  addPattern(patterns, "jpDora", dora);
  addPattern(patterns, "jpUraDora", uraDora);
  const fan = patterns.reduce((sum, item) => sum + item.fan, 0);
  const hasPinfu = patterns.some(item => item.id === "jpPinfu");
  const fu = fuFor(shape, groups, context, closed, placement, hasPinfu);
  const basePoints = basePointsFor(fan, fu);
  if (renhou && (!hasYaku || basePoints < MANGAN_BASE)) {
    return { fan: 5, fu: 0, basePoints: MANGAN_BASE, patterns: [{ id: "jpRenhou", fan: 5 }], shape };
  }
  return { fan, fu, basePoints, patterns, shape };
}

/**
 * 使用 WRC 2025 符番表计算每种合法拆解和和张位置，优先选择实际基本点最高的一种。
 * 传入的 shapes 由通用牌型模块验证。无役时返回 null。
 */
export function scoreRiichi(hand, melds = [], shapes = [], context = {}) {
  if (!Array.isArray(hand) || !Array.isArray(melds) || !Array.isArray(shapes) || shapes.length === 0) return null;
  const closed = !melds.some(isOpenMeld);
  const winningTile = Number.isInteger(context.winningTile) ? context.winningTile : hand[hand.length - 1];
  const normalizedContext = {
    ...context,
    seatWind: Number.isInteger(context.seatWind) ? context.seatWind : SOUTH,
    roundWind: Number.isInteger(context.roundWind) ? context.roundWind : EAST,
    doraTiles: Array.isArray(context.doraTiles) ? context.doraTiles : [],
    uraDoraTiles: Array.isArray(context.uraDoraTiles) ? context.uraDoraTiles : [],
  };
  let best = null;
  const tiles = [...hand, ...melds.flatMap(meld => meld.tiles)];
  for (const shape of shapes) {
    const groups = getGroups(shape, melds);
    for (const placement of winningPlacements(shape, winningTile)) {
      const score = scorePlacement(shape, groups, tiles, melds, normalizedContext, closed, placement);
      if (score && (!best || score.basePoints > best.basePoints
        || (score.basePoints === best.basePoints && score.fan > best.fan)
        || (score.basePoints === best.basePoints && score.fan === best.fan && score.fu > best.fu))) best = score;
    }
  }
  return best;
}
