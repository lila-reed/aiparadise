import { MahjongAction as Action, MahjongGroupType, MahjongHandKind, MahjongSpecialMeld } from "./mahjong_constants.js";
import { findWaits, isJiangTile, isOpenMeld } from "./mahjong_hand.js";
import { RED_CENTER, isHonor, isSuited, tileSuit } from "./mahjong_tiles.js";

const BIG_WIN_UNIT = 10;
const BIG_WIN_FACTOR = 1.5;
const DOUBLE = 2;

/** 开口翻里，大胡种类决定底分，其余番项单独翻倍。 */
export const MOUTH_FAN_NAMES = Object.freeze({
  whSmall: "小胡", whPungs: "碰碰胡", whPure: "清一色", whHonors: "风一色", whJiang: "将一色",
  whAllCalled: "全求人", whLast: "海底捞", whKongDraw: "杠上花", whRob: "抢杠",
  whHard: "硬胡", whSoft: "软胡", whOpen: "开口", whExposed: "明杠", whConcealed: "暗杠",
  whRed: "红中杠", whWild: "赖子杠", whDiscardWild: "打赖子",
});

/** 逐家统计开口与杠的翻数。补杠仍是原来的一口。 */
function factors(melds, rules, discardedWilds = 0) {
  const open = melds.filter(isOpenMeld).length;
  const count = (...types) => melds.filter(meld => types.includes(meld.type)).length;
  const singles = melds.filter(meld => meld.type === MahjongSpecialMeld.SingleKong);
  const reds = singles.filter(meld => meld.tiles[0] === RED_CENTER).length;
  return [
    { id: "whOpen", fan: rules.perMeldFan ? open : Math.min(open, 1) },
    { id: "whExposed", fan: count(Action.ExposedKong, Action.AddedKong) },
    { id: "whConcealed", fan: count(Action.ConcealedKong) * 2 },
    { id: "whRed", fan: reds }, { id: "whWild", fan: singles.length - reds },
    { id: "whDiscardWild", fan: discardedWilds },
  ].filter(item => item.fan > 0);
}

/** 乱将、乱风允许任意组合。普通拆解按实体牌和替代结果比较，赖子当本身仍是硬胡。 */
function isHard(shape, sortedHand) {
  if (shape.kind === MahjongHandKind.LooseJiang) return sortedHand.every(isJiangTile);
  if (shape.kind === MahjongHandKind.LooseHonors) return sortedHand.every(isHonor);
  return shape.tiles.every((tile, i) => sortedHand[i] === tile);
}

/** 大胡可叠加。对每种拆法先比较实际底分乘番数，不能只挑赖子代得最少的拆法。 */
export function scoreMouth(hand, melds, shapes, rules, context) {
  const fixed = melds.filter(meld => meld.type !== MahjongSpecialMeld.SingleKong && meld.type !== MahjongSpecialMeld.Flower);
  const faces = fixed.flatMap(meld => meld.tiles);
  const sortedHand = [...hand].sort((a, b) => a - b);
  const common = factors(melds, rules, context.discardedWilds);
  let best = null;
  for (const shape of shapes) {
    const tiles = [...shape.tiles, ...faces];
    const standard = shape.kind === MahjongHandKind.Standard;
    const big = [];
    if (standard && !fixed.some(meld => meld.type === Action.Chi)
      && shape.groups.every(group => group.type === MahjongGroupType.Triplet)) big.push("whPungs");
    if (standard && tiles.every(tile => isSuited(tile) && tileSuit(tile) === tileSuit(tiles[0]))) big.push("whPure");
    if (tiles.every(isJiangTile)) big.push("whJiang");
    if (tiles.every(isHonor)) big.push("whHonors");
    if (!context.selfDraw && fixed.length === 4 && fixed.every(isOpenMeld)) big.push("whAllCalled");
    if (context.lastDraw && context.selfDraw) big.push("whLast");
    if (context.afterKong && context.selfDraw) big.push("whKongDraw");
    if (context.robKong) big.push("whRob");
    const hard = isHard(shape, sortedHand);
    const patterns = [
      ...(big.length ? big : ["whSmall"]).map(id => ({ id, fan: 0 })),
      { id: hard ? "whHard" : "whSoft", fan: Number(hard) }, ...common,
    ];
    const fan = patterns.reduce((sum, item) => sum + item.fan, 0);
    const basePoints = (big.length ? big.length * BIG_WIN_UNIT : 1) * DOUBLE ** fan * rules.baseScoreMultiplier;
    if (!best || basePoints > best.basePoints) best = { fan, patterns, shape, hard, bigCount: big.length, basePoints };
  }
  return best;
}

/** 抢杠者由被抢者包付，清一色看第三次开口，全求人看放冲方是否已听。 */
export function mouthLiability(win, players, rules, wildTile, indicatorTile) {
  if (win.robKong) return win.fromSeat;
  const has = id => win.patterns.some(pattern => pattern.id === id);
  if (has("whPure")) {
    const source = win.melds.filter(isOpenMeld)[2]?.fromSeat;
    if (Number.isInteger(source)) return source;
  }
  if (win.fromSeat !== null && has("whAllCalled")) {
    const source = players[win.fromSeat];
    if (source && !findWaits(source.hand, source.melds, rules, wildTile, source.missingSuit, { indicatorTile }).length) {
      return win.fromSeat;
    }
  }
  return null;
}

/** 即使点炮，三家也各自计价。封顶后有承包者再归并，避免把三份赔付合并封顶。 */
export function mouthPayments(win, dealer, rules, payers, players, wildTile) {
  const payments = [0, 0, 0, 0];
  for (const payer of payers) {
    const player = players[payer];
    const discardedWilds = player?.discardHistory?.filter(tile => tile === wildTile).length ?? 0;
    const fan = factors(player?.melds ?? [], rules, discardedWilds).reduce((sum, item) => sum + item.fan, 0);
    const dealerDouble = !win.bigCount && rules.dealerBonus && (payer === dealer || win.seat === dealer);
    const drawOrSource = win.fromSeat === null || win.fromSeat === payer;
    const method = drawOrSource ? (win.bigCount ? BIG_WIN_FACTOR : DOUBLE) : 1;
    const amount = win.basePoints * DOUBLE ** (fan + Number(dealerDouble)) * method;
    payments[win.liableSeat ?? payer] += rules.paymentLimit ? Math.min(amount, rules.paymentLimit) : amount;
  }
  return payments;
}
