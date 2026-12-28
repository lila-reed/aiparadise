import {
  MahjongAction, MahjongFan as Fan, MahjongGroupType, MahjongHandKind, MahjongKongPayer, MahjongSpecialMeld,
  MahjongScoreMode, MahjongTurnSource, MAHJONG_BASE_FAN, MAHJONG_FAN_NAMES,
} from "./mahjong_constants.js";
import { findWinningHands, findWaits, isOpenMeld } from "./mahjong_hand.js";
import { MOUTH_FAN_NAMES, mouthPayments, scoreMouth } from "./mahjong_mouth_score.js";
import { riichiPayments } from "./mahjong_riichi.js";
import { RIICHI_FAN_NAMES, scoreRiichi } from "./mahjong_riichi_score.js";
import { createMahjongRules } from "./mahjong_rules.js";
import { DRAGON_TILES as DRAGONS, WIND_TILES as WINDS, isFlower, isHonor, isSuited, isTerminal } from "./mahjong_tiles.js";

/** 展示用名称含固定役种及大胡标签，可配置番表仍只由 JSON 的 fanNames 决定。 */
export const MAHJONG_PATTERN_NAMES = Object.freeze({ ...MAHJONG_FAN_NAMES, ...RIICHI_FAN_NAMES, ...MOUTH_FAN_NAMES });

const SUIT_SIZE = 9;
const SUIT_STARTS = [0, 9, 18];
const SEATS = [0, 1, 2, 3];
/** 庄家首局坐庄的胡分倍数，每连庄一局加一。 */
const INITIAL_DEALER_MULTIPLIER = 2;
/** 过程、胡法标记直接使用其对应的番型 ID。 */
const CONTEXT_FANS = [
  Fan.selfDraw, Fan.heavenlyWin, Fan.robKong, Fan.heavenlyReady, Fan.heavenlyKong, Fan.consecutiveKong, Fan.declaredReady,
];
/** 按不同面子数量叠加的番型。 */
const CONCEALED_FAN_THRESHOLDS = [
  [2, Fan.doubleConcealedKong, Fan.doubleConcealedTriplet],
  [3, Fan.tripleConcealedKong, Fan.tripleConcealedTriplet],
  [4, Fan.quadConcealedKong, Fan.quadConcealedTriplet],
];
/** 报听前的吃、碰或杠动作对应的番型。 */
const READY_FANS = new Map([
  [MahjongAction.Chi, Fan.readyAfterChi],
  [MahjongAction.Peng, Fan.readyAfterPeng],
  [MahjongTurnSource.Kong, Fan.readyAfterKong],
]);

/** 判断一整门从一到九的牌面是否都在集合中。 */
function coversSuit(tiles, start) {
  for (let rank = 0; rank < SUIT_SIZE; rank++) {
    if (!tiles.has(start + rank)) return false;
  }
  return true;
}

/** 判断某种拆解是否能将本次胡张放进手牌的刻子中，包括用宝牌补刻。 */
function completesTriplet(shape, hand, winningTile, wildTile) {
  return shape.groups.some(group => {
    if (group.type !== MahjongGroupType.Triplet) return false;
    const face = group.tiles[0];
    if (winningTile !== wildTile) return winningTile === face;
    return face === wildTile || shape.tiles.filter(tile => tile === face).length > hand.filter(tile => tile === face).length;
  });
}

/** 单吊、对倒和全胡是胡张进入前的听口属性；整手牌只计算一次。 */
function waitPatterns(hand, melds, rules, wildTile, winningTile, missingSuit = null) {
  const index = hand.lastIndexOf(winningTile);
  const ids = [];
  if (index < 0 || !(rules.fan.singleWait || rules.fan.closedWaits || rules.fan.allWaits)) return ids;
  const previous = hand.slice();
  previous.splice(index, 1);
  const waits = findWaits(previous, melds, rules, wildTile, missingSuit);
  if (waits.length === 1) ids.push(Fan.singleWait);
  if (rules.fan.closedWaits && waits.length === 2 && waits.every(tile => {
    const completed = [...previous, tile];
    return findWinningHands(completed, melds, rules, wildTile, missingSuit).some(shape =>
      completesTriplet(shape, completed, tile, wildTile));
  })) ids.push(Fan.closedWaits);
  const faces = new Set(waits);
  if (rules.fan.allWaits && SUIT_STARTS.some(start => coversSuit(faces, start))) ids.push(Fan.allWaits);
  return ids;
}

/** 文档将连七对与豪华七对列在同一番项。连续同门七对或含四张同牌均只计一次。 */
function isLuxurySevenPairs(tiles) {
  if (tiles.length !== 14) return false;
  const counts = new Map();
  for (const tile of tiles) counts.set(tile, (counts.get(tile) ?? 0) + 1);
  if ([...counts.values()].some(count => count % 2 !== 0)) return false;
  if ([...counts.values()].some(count => count >= 4)) return true;
  const faces = [...counts.keys()].sort((a, b) => a - b);
  return faces.length === 7 && faces.every((tile, i) => isSuited(tile) && tile === faces[0] + i
    && Math.floor(tile / SUIT_SIZE) === Math.floor(faces[0] / SUIT_SIZE));
}

/** 汇总固定面子与手牌刻子。大同亮字只占最初的 slots 个公开字杠。 */
function countGroups(shape, melds) {
  const triplets = shape.groups.filter(group => group.type === MahjongGroupType.Triplet).map(group => group.tiles[0]);
  const pungFaces = new Set(triplets);
  const counts = {
    concealedTriplet: triplets.length, concealedKong: 0, exposedKong: 0, honorKong: 0, terminalKong: 0,
    dragonSet: triplets.filter(tile => DRAGONS.includes(tile)).length,
    honorTriplet: triplets.filter(isHonor).length, terminalTriplet: triplets.filter(isTerminal).length,
  };
  // 亮字中确实成刻的风、箭才可参与大四喜/大三元；可认定的刻不超过原有面子数。
  let bankFaces = [];
  let bankSlots = 0;
  for (const meld of melds) {
    const tile = meld.tiles[0];
    switch (meld.type) {
      case MahjongSpecialMeld.Flower:
      case MahjongSpecialMeld.SingleKong:
      case MahjongAction.Chi:
        break;
      case MahjongSpecialMeld.WindKong:
      case MahjongSpecialMeld.DragonKong:
        counts.concealedKong++;
        counts.honorKong++;
        break;
      case MahjongSpecialMeld.HonorBank:
        bankSlots = meld.slots;
        counts.exposedKong += bankSlots;
        counts.honorKong += bankSlots;
        bankFaces = [...new Set(meld.tiles)].filter(face => meld.tiles.filter(value => value === face).length >= 3);
        break;
      case MahjongAction.Peng:
        pungFaces.add(tile);
        if (DRAGONS.includes(tile)) counts.dragonSet++;
        if (isHonor(tile)) counts.honorTriplet++;
        if (isTerminal(tile)) counts.terminalTriplet++;
        break;
      default:
        pungFaces.add(tile);
        if (DRAGONS.includes(tile)) counts.dragonSet++;
        if (meld.type === MahjongAction.ConcealedKong) counts.concealedKong++;
        else counts.exposedKong++;
        if (isHonor(tile)) counts.honorKong++;
        if (isTerminal(tile)) counts.terminalKong++;
    }
  }
  /** 从亮字中补足各不相同的风刻或箭刻，杂字本身不能充当任意一种字刻。 */
  const hasPungs = faces => {
    const missing = faces.filter(tile => !pungFaces.has(tile));
    return missing.length <= bankSlots && missing.every(tile => bankFaces.includes(tile));
  };
  return { counts, fourWinds: hasPungs(WINDS), threeDragons: hasPungs(DRAGONS) };
}

/** 每四张相同的实体牌计一根。合并手牌与鸣牌，宝牌替代不会凭空增加根数。 */
function countRoots(hand, melds) {
  const counts = new Map();
  for (const tile of [...hand, ...melds.flatMap(meld => meld.tiles)]) {
    counts.set(tile, (counts.get(tile) ?? 0) + 1);
  }
  return [...counts.values()].filter(count => count === 4).length;
}

/** @returns {{fan: number, patterns: {id: string, fan: number}[]}} 番型明细中每项已经包含其出现次数。 */
function evaluateShape(shape, melds, rules, context, waits, roots) {
  const { fan } = rules;
  const patterns = [];
  /** 只记录配置中启用的番项，同一种局部番可按出现次数累计。 */
  function add(id, count = 1) {
    if (count && fan[id] > 0) patterns.push({ id, fan: count * fan[id] });
  }
  if (shape.kind === MahjongHandKind.ThirteenOrphans) add(Fan.thirteenOrphans);
  if (shape.kind === MahjongHandKind.SevenPairs) add(Fan.sevenPairs);
  if (fan.luxurySevenPairs && isLuxurySevenPairs(shape.tiles)) add(Fan.luxurySevenPairs);
  const tiles = [...shape.tiles, ...melds.filter(meld => meld.type !== MahjongSpecialMeld.SingleKong).flatMap(meld => meld.tiles)];
  const suits = new Set(tiles.filter(isSuited).map(tile => tile - tile % SUIT_SIZE));
  const honors = tiles.some(isHonor);
  const flowers = tiles.some(isFlower);
  const terminals = tiles.some(isTerminal);
  const pure = suits.size === 1 && !honors && !flowers;
  const mixed = suits.size === 1 && (honors || flowers);
  if (tiles.length > 0 && tiles.every(isTerminal)) add(Fan.pureTerminals);
  if (tiles.every(isHonor)) add(Fan.allHonors);
  if (suits.size === 2) add(Fan.missingSuit);
  if (pure) add(Fan.pureFlush);
  if (mixed) add(Fan.halfFlush);
  if (honors && !terminals) add(Fan.noTerminals);
  if (!honors) add(Fan.noHonors);
  if (suits.size === 1 && coversSuit(new Set(tiles), [...suits][0])) add(Fan.dragon);

  add(Fan.root, roots);

  const allPungs = shape.kind === MahjongHandKind.Standard && shape.groups.every(group => group.type === MahjongGroupType.Triplet)
    && !melds.some(meld => meld.type === MahjongAction.Chi);
  const pairAlone = shape.kind === MahjongHandKind.Standard && shape.groups.length === 0;
  if (allPungs) {
    add(Fan.allPungs);
    if (pure) add(Fan.purePungs);
    if (mixed) add(Fan.halfPungs);
    if (pairAlone) add(Fan.singlePairHand);
    if (pairAlone && !melds.some(meld => meld.type === MahjongSpecialMeld.HonorBank)) add(Fan.goldenHook);
  }
  if (pairAlone) add(Fan.bigFour);
  // 飘胡按胡张进入将或刻区分。普通夹、边、单钓只取一次，和按听口数量计的单吊分开。
  if (shape.kind === MahjongHandKind.Standard && Number.isInteger(context.winningTile)) {
    const tile = context.winningTile;
    if (allPungs) add(tile === shape.pair ? Fan.singlePiao : Fan.doublePiao);
    else if (tile === shape.pair || shape.groups.some(({ type, tiles: [a, b, c] }) => type === MahjongGroupType.Sequence
      && (tile === b || (tile === c && isTerminal(a)) || (tile === a && isTerminal(c))))) add(Fan.edgeOrClosedWait);
    if (fan.onlyTerminal && isTerminal(tile) && !honors && tiles.filter(isTerminal).length === 1) add(Fan.onlyTerminal);
  }

  const { counts, fourWinds, threeDragons } = countGroups(shape, melds);
  if (fourWinds) add(Fan.bigFourWinds);
  if (threeDragons) add(Fan.bigThreeDragons);
  for (const [id, count] of Object.entries(counts)) add(id, count);
  const kongCount = counts.concealedKong + counts.exposedKong;
  if (kongCount >= 3) add(Fan.tripleKong);
  if (kongCount === 4) add(Fan.quadKong);
  for (const [threshold, kongFan, tripletFan] of CONCEALED_FAN_THRESHOLDS) {
    if (counts.concealedKong >= threshold) add(kongFan);
    if (counts.concealedTriplet >= threshold) add(tripletFan);
  }

  for (const id of waits) add(id);
  for (const id of CONTEXT_FANS) {
    if (context[id]) add(id);
  }
  if (context.afterKong && context.selfDraw) add(Fan.kongFlower);
  if (context.afterKong && !context.selfDraw && !context.robKong) add(Fan.kongDiscard);
  if (context.lastDraw && context.selfDraw) add(Fan.lastTileDraw);
  if (context.lastDiscard && !context.selfDraw) add(Fan.lastTileDiscard);
  const readyPattern = READY_FANS.get(context.readyAfter);
  if (readyPattern) add(readyPattern);
  if (!rules.doublePerFan) patterns.push({ id: Fan.baseFan, fan: MAHJONG_BASE_FAN });
  return { fan: patterns.reduce((total, pattern) => total + pattern.fan, 0), patterns };
}

/**
 * 枚举胡牌拆解并保留最高番数、番项明细和对应的宝牌替代结果。
 * hand 包含胡张，melds 为固定鸣牌，context 提供 winningTile、胡法及过程番记录。
 */
export function scoreWin(hand, melds = [], rules = createMahjongRules(), wildTile = null, context = {}) {
  const missingSuit = context.missingSuit ?? null;
  const candidates = findWinningHands(hand, melds, rules, wildTile, missingSuit, context);
  if (!candidates.length) return null;
  if (rules.scoreMode === MahjongScoreMode.Riichi) {
    return scoreRiichi(hand, melds, candidates, { ...context, openTanyao: rules.openTanyao });
  }
  if (rules.scoreMode === MahjongScoreMode.Mouth) return scoreMouth(hand, melds, candidates, rules, context);
  // 直接分析完整牌例时，按听法计分的牌型默认用手牌末张作胡张。实局始终传入真实胡张。
  if (context.winningTile == null && (rules.fan.edgeOrClosedWait || rules.fan.onlyTerminal
    || rules.fan.singlePiao || rules.fan.doublePiao)) context = { ...context, winningTile: hand.at(-1) };
  const waits = waitPatterns(hand, melds, rules, wildTile, context.winningTile, missingSuit);
  const roots = rules.fan.root ? countRoots(hand, melds) : 0;
  let best = null;
  for (const shape of candidates) {
    const score = evaluateShape(shape, melds, rules, context, waits, roots);
    if (!best || score.fan > best.fan) best = { ...score, shape };
  }
  return best;
}

/** 先封顶再按线性或翻倍计底。额外自摸底在封顶之后、庄家和付款方倍率之前计算。 */
export function winBaseScore(fan, selfDraw, rules = createMahjongRules()) {
  const capped = rules.fanLimit > 0 ? Math.min(fan, rules.fanLimit) : fan;
  const units = rules.doublePerFan ? 2 ** capped : capped;
  return (units + (selfDraw ? rules.selfDrawBonus ?? 0 : 0)) * rules.baseScoreMultiplier;
}

/** 通用番表按庄闲、胡法和付款人的开门状态逐家定价。 */
function fanPayments({ seat, fromSeat, fan }, dealer, repeat, rules, payers, players) {
  const payments = SEATS.map(() => 0);
  const baseScore = winBaseScore(fan, fromSeat === null, rules);
  for (const payer of payers) {
    const lossMultiplier = fromSeat === null ? rules.selfDrawLossMultiplier
      : payer === fromSeat ? rules.discardSourceLossMultiplier : rules.discardOtherLossMultiplier;
    const dealerMultiplier = rules.dealerBonus !== false && (seat === dealer || payer === dealer)
      ? INITIAL_DEALER_MULTIPLIER + (rules.repeatBonus === false ? 0 : repeat) : 1;
    const closedDouble = rules.closedPayerDouble && players[payer] && !players[payer].melds.some(isOpenMeld);
    const amount = baseScore * lossMultiplier * dealerMultiplier * (closedDouble ? 2 : 1);
    payments[payer] = rules.paymentLimit ? Math.min(amount, rules.paymentLimit) : amount;
  }
  return payments;
}

/** 按计分模式取得各家付款额，再统一记入净分。 */
export function settleWins(wins, dealer, repeat, rules = createMahjongRules(), excludedSeats = [], players = [], wildTile = null) {
  const scores = SEATS.map(() => 0);
  const excluded = new Set(excludedSeats);
  const losers = SEATS.filter(seat => !excluded.has(seat) && !wins.some(win => win.seat === seat));
  for (const win of wins) {
    const payments = rules.scoreMode === MahjongScoreMode.Riichi ? riichiPayments(win, dealer, repeat, losers)
      : rules.scoreMode === MahjongScoreMode.Mouth ? mouthPayments(win, dealer, rules, losers, players, wildTile)
        : fanPayments(win, dealer, repeat, rules, losers, players);
    for (const payer of losers) {
      scores[payer] -= payments[payer];
      scores[win.seat] += payments[payer];
    }
  }
  return scores;
}

/** 按每位付款人的配置单价结算杠分，涉及庄家的每笔交易独立翻倍。 */
export function settleKong(seat, type, fromSeat, dealer, rules = createMahjongRules(), excludedSeats = []) {
  const scores = SEATS.map(() => 0);
  const excluded = new Set(excludedSeats);
  const { amount, payer, dealerDouble } = rules.kongPayments[type];
  for (const other of SEATS) {
    if (other === seat || excluded.has(other) || (payer === MahjongKongPayer.Source && other !== fromSeat)) continue;
    const payment = amount * (dealerDouble && (seat === dealer || other === dealer) ? 2 : 1);
    scores[seat] += payment;
    scores[other] -= payment;
  }
  return scores;
}
