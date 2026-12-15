import { getPokerCard, PokerJoker, PokerRank } from "../poker_cards.js";

/** 经典斗地主的座位数。 */
export const LANDLOAD_PLAYER_COUNT = 3;
/** 叫分前每人的手牌张数，余下三张为底牌。 */
export const LANDLOAD_HAND_SIZE = 17;
/** 叫分的最高值，叫到此分数时立即成为地主。 */
export const LANDLOAD_MAX_BID = 3;
/** 不叫分的操作值。 */
export const LANDLOAD_PASS_BID = 0;

/** 单局的运行阶段，结算后可继续下一局。 */
export const LandloadPhase = Object.freeze({
  Ready: "ready",
  Bidding: "bidding",
  Redeal: "redeal",
  Playing: "playing",
  GameOver: "gameOver",
});

/** 地主和农民是相互对抗的两个阵营。 */
export const LandloadRole = Object.freeze({ Landlord: "landlord", Farmer: "farmer" });

/** 本局结算时可能触发的额外翻倍。 */
export const LandloadSpring = Object.freeze({ Spring: "spring", ReverseSpring: "reverseSpring" });

/** 经典斗地主支持的牌型。 */
export const LandloadCombinationType = Object.freeze({
  Single: "single",
  Pair: "pair",
  Triple: "triple",
  TripleSingle: "tripleSingle",
  TriplePair: "triplePair",
  Straight: "straight",
  PairStraight: "pairStraight",
  Airplane: "airplane",
  AirplaneSingles: "airplaneSingles",
  AirplanePairs: "airplanePairs",
  FourTwoSingles: "fourTwoSingles",
  FourTwoPairs: "fourTwoPairs",
  Bomb: "bomb",
  Rocket: "rocket",
});

/** 斗地主按 3 至 A、2、小王、大王的点数顺序比较。 */
export const LandloadRank = Object.freeze({
  Two: PokerRank.Ace + 1,
  SmallJoker: PokerRank.Ace + 2,
  BigJoker: PokerRank.Ace + 3,
});

/** @typedef {(typeof LandloadCombinationType)[keyof typeof LandloadCombinationType]} CombinationType */

/**
 * @typedef {object} LandloadCombination
 * @property {CombinationType} type 牌型。
 * @property {number} mainRank 主体最大点数，带牌不参与比较。
 * @property {number} cardCount 整手牌的张数。
 */

/**
 * @typedef {object} LandloadMove
 * @property {string[]} cardIds 在手牌中可以选出的牌。
 * @property {LandloadCombination} combination 这些牌的牌型和比较信息。
 */

/**
 * @typedef {object} CombinationPattern
 * @property {CombinationType} type 对应的牌型。
 * @property {number} width 主体每个点数的牌数。
 * @property {number} [minRun] 顺子型主体的最少连续点数，省略时主体只占一个点数。
 * @property {number} [wingSize] 每组带牌的张数。
 * @property {number} [wingCount] 固定带牌组数，省略时与主体的点数个数相同。
 */

const TYPE = LandloadCombinationType;
const PAIR_SIZE = 2;
const TRIPLE_SIZE = 3;
const BOMB_SIZE = 4;
const NO_WINGS = 0;
const MIN_STRAIGHT_LENGTH = 5;
const MIN_PAIR_RUN_LENGTH = 3;
const MIN_AIRPLANE_LENGTH = 2;
const FOUR_WING_COUNT = 2;

/** @type {CombinationPattern[]} 牌型识别和出牌枚举共用的定义。 */
const PATTERNS = [
  { type: TYPE.Single, width: 1 },
  { type: TYPE.Pair, width: PAIR_SIZE },
  { type: TYPE.Triple, width: TRIPLE_SIZE },
  { type: TYPE.TripleSingle, width: TRIPLE_SIZE, wingSize: 1 },
  { type: TYPE.TriplePair, width: TRIPLE_SIZE, wingSize: PAIR_SIZE },
  { type: TYPE.Straight, width: 1, minRun: MIN_STRAIGHT_LENGTH },
  { type: TYPE.PairStraight, width: PAIR_SIZE, minRun: MIN_PAIR_RUN_LENGTH },
  { type: TYPE.Airplane, width: TRIPLE_SIZE, minRun: MIN_AIRPLANE_LENGTH },
  { type: TYPE.AirplaneSingles, width: TRIPLE_SIZE, minRun: MIN_AIRPLANE_LENGTH, wingSize: 1 },
  { type: TYPE.AirplanePairs, width: TRIPLE_SIZE, minRun: MIN_AIRPLANE_LENGTH, wingSize: PAIR_SIZE },
  { type: TYPE.FourTwoSingles, width: BOMB_SIZE, wingSize: 1, wingCount: FOUR_WING_COUNT },
  { type: TYPE.FourTwoPairs, width: BOMB_SIZE, wingSize: PAIR_SIZE, wingCount: FOUR_WING_COUNT },
  { type: TYPE.Bomb, width: BOMB_SIZE },
];

/**
 * 将资源牌标识换算为地主玩法的点数。
 * @param {string} cardId 牌标识。
 * @returns {number|null} 斗地主点数，未知牌返回 null。
 */
export function getLandloadRank(cardId) {
  if (cardId === PokerJoker.Black) {
    return LandloadRank.SmallJoker;
  }
  if (cardId === PokerJoker.Red) {
    return LandloadRank.BigJoker;
  }
  const rank = getPokerCard(cardId)?.rank ?? null;
  return rank === PokerRank.Two ? LandloadRank.Two : rank;
}

/**
 * 判断候选牌型能否压过当前牌型。
 * @param {LandloadCombination} candidate 候选牌型。
 * @param {LandloadCombination} incumbent 当前需要压过的牌型。
 */
export function beatsLandloadCombination(candidate, incumbent) {
  if (incumbent.type === TYPE.Rocket) {
    return false;
  }
  if (candidate.type === TYPE.Rocket || (candidate.type === TYPE.Bomb && incumbent.type !== TYPE.Bomb)) {
    return true;
  }
  return candidate.type === incumbent.type && candidate.cardCount === incumbent.cardCount
    && candidate.mainRank > incumbent.mainRank;
}

/**
 * 按斗地主点数归组，并拒绝未知牌和重复的牌标识。
 * @param {readonly string[]} cards 待归组的牌。
 * @returns {Map<number, string[]>|null} 牌点到牌标识的映射。
 */
function groupCards(cards) {
  if (!Array.isArray(cards) || new Set(cards).size !== cards.length) {
    return null;
  }
  /** @type {Map<number, string[]>} */
  const groups = new Map();
  for (const cardId of cards) {
    const rank = getLandloadRank(cardId);
    if (rank === null) {
      return null;
    }
    const group = groups.get(rank);
    if (group === undefined) {
      groups.set(rank, [cardId]);
    } else {
      group.push(cardId);
    }
  }
  return groups;
}

/**
 * 选择点数互异的带牌，不把双王一同作为带牌。
 * @param {number[]} ranks 从小到大排列的可选点数。
 * @param {number} count 需要选择的组数。
 * @param {number} [startIndex] 本次选择的起点。
 * @param {number[]} [chosen] 此前已经选中的点数。
 * @returns {Generator<number[]>} 每种带牌点数的组合。
 */
function* chooseWings(ranks, count, startIndex = 0, chosen = []) {
  if (count === 0) {
    yield chosen;
    return;
  }
  for (let index = startIndex; index <= ranks.length - count; index += 1) {
    const rank = ranks[index];
    if (rank === LandloadRank.BigJoker && chosen.includes(LandloadRank.SmallJoker)) {
      continue;
    }
    yield* chooseWings(ranks, count - 1, index + 1, [...chosen, rank]);
  }
}

/**
 * 从同一套牌型定义识别出牌或枚举候选。
 * @param {Map<number, string[]>} groups 按点数归组的牌。
 * @param {number|null} requiredSize 识别牌型时指定整手张数。
 * @param {LandloadCombination|null} incumbent 跟牌时指定前手牌型。
 * @returns {Generator<LandloadMove>} 每种合法点数组合的一个出牌代表。
 */
function* enumerateMoves(groups, requiredSize, incumbent) {
  const ranks = [...groups.keys()].sort((left, right) => left - right);
  for (const pattern of PATTERNS) {
    const wingSize = pattern.wingSize ?? NO_WINGS;
    for (const startRank of ranks) {
      const endLimit = pattern.minRun === undefined ? startRank : PokerRank.Ace;
      /** @type {string[]} */
      const body = [];
      for (let endRank = startRank; endRank <= endLimit; endRank += 1) {
        const group = groups.get(endRank);
        if (group === undefined || group.length < pattern.width) {
          break;
        }
        body.push(...group.slice(0, pattern.width));
        const length = endRank - startRank + 1;
        if (length < (pattern.minRun ?? 1)) {
          continue;
        }
        const wingCount = wingSize === NO_WINGS ? 0 : (pattern.wingCount ?? length);
        const cardCount = body.length + wingCount * wingSize;
        if (requiredSize !== null && cardCount !== requiredSize) {
          continue;
        }
        const combination = { type: pattern.type, mainRank: endRank, cardCount };
        if (incumbent !== null && !beatsLandloadCombination(combination, incumbent)) {
          continue;
        }
        const wingRanks = wingCount === 0 ? [] : ranks.filter((rank) =>
          (rank < startRank || rank > endRank) && (groups.get(rank)?.length ?? 0) >= wingSize
        );
        for (const wings of chooseWings(wingRanks, wingCount)) {
          const wingCards = wings.flatMap((rank) => groups.get(rank)?.slice(0, wingSize) ?? []);
          yield { cardIds: [...body, ...wingCards], combination: { ...combination } };
        }
      }
    }
  }
  if (groups.has(LandloadRank.SmallJoker) && groups.has(LandloadRank.BigJoker)
    && (requiredSize === null || requiredSize === PAIR_SIZE) && incumbent?.type !== TYPE.Rocket) {
    yield {
      cardIds: [PokerJoker.Black, PokerJoker.Red],
      combination: { type: TYPE.Rocket, mainRank: LandloadRank.BigJoker, cardCount: PAIR_SIZE },
    };
  }
}

/**
 * 识别整手牌的牌型，与花色和选牌顺序无关。
 * @param {readonly string[]} cardIds 待打出的牌。
 * @returns {LandloadCombination|null} 无效牌型返回 null。
 */
export function classifyLandloadCards(cardIds) {
  const groups = groupCards(cardIds);
  if (groups === null) {
    return null;
  }
  for (const move of enumerateMoves(groups, cardIds.length, null)) {
    return move.combination;
  }
  return null;
}

/**
 * 枚举合法出牌。只对点数和张数去重，同点数的等价花色可以替换。
 * @param {readonly string[]} hand 当前手牌。
 * @param {LandloadCombination|null} [incumbent] 跟牌时需要压过的牌型。
 * @returns {LandloadMove[]} 适合界面提示和机器人搜索的候选。
 */
export function getLandloadLegalMoves(hand, incumbent = null) {
  const groups = groupCards(hand);
  return groups === null ? [] : [...enumerateMoves(groups, null, incumbent)];
}
