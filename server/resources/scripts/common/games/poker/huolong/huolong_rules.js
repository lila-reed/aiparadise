import { createPokerDeck, getPokerCard, PokerJoker, PokerRank } from "../poker_cards.js";

/** 逆时针座位数和组队数。 */
export const HUOLONG_PLAYER_COUNT = 4;
/** 两队沿座位交替排列，对家是队友。 */
export const HUOLONG_TEAM_COUNT = 2;
/** 扑克副数上下限和默认值。 */
export const HUOLONG_MIN_DECK_COUNT = 2;
export const HUOLONG_MAX_DECK_COUNT = 5;
export const HUOLONG_DEFAULT_DECK_COUNT = 3;
/** 每副牌预留的底牌数及闲家获胜所需分数。 */
export const HUOLONG_BOTTOM_PER_DECK = 2;
export const HUOLONG_TARGET_PER_DECK = 40;
/** 主牌的有效花色，与印刷花色分开。 */
export const HUOLONG_TRUMP_SUIT = "trump";
/** 各队升级的顺序。 */
export const HUOLONG_LEVELS = Object.freeze([
  PokerRank.Three, PokerRank.Four, PokerRank.Five, PokerRank.Six, PokerRank.Seven, PokerRank.Eight,
  PokerRank.Nine, PokerRank.Ten, PokerRank.Jack, PokerRank.Queen, PokerRank.King, PokerRank.Ace, PokerRank.Two,
]);
/** 必须坐庄获胜才能通过的等级。 */
export const HUOLONG_KEY_LEVELS = Object.freeze([PokerRank.Jack, PokerRank.Ace]);
/** 率先到达这个等级的队伍获胜。 */
export const HUOLONG_FINAL_LEVEL = PokerRank.Two;
/** 叫主规则。 */
export const HuolongTrumpMode = Object.freeze({ Fixed: "fixed", Changeable: "changeable" });
/** 对局阶段。 */
export const HuolongPhase = Object.freeze({
  Ready: "ready",
  Drawing: "drawing",
  Redeal: "redeal",
  ReturningBottom: "returningBottom",
  PlantingJokers: "plantingJokers",
  TakingBottom: "takingBottom",
  Playing: "playing",
  RoundEnded: "roundEnded",
  GameOver: "gameOver",
});

const NO_POINTS = 0;
const FIVE_POINTS = 5;
const TEN_POINTS = 10;
const BIG_JOKER_LEVELS = 3;
const SMALL_JOKER_LEVELS = 2;
const CARD_ID_SEPARATOR = ":";
const STANDARD_FACES = createPokerDeck(true);
const TRUMP_ORDER = Object.freeze({
  SuitOffset: PokerRank.Ace,
  OtherConstant: PokerRank.Ace * 2 + 1,
  SuitConstant: PokerRank.Ace * 2 + 2,
  OtherLevel: PokerRank.Ace * 2 + 3,
  SuitLevel: PokerRank.Ace * 2 + 4,
  SmallJoker: PokerRank.Ace * 2 + 5,
  BigJoker: PokerRank.Ace * 2 + 6,
});

/**
 * @typedef {object} HuolongCard
 * @property {string} id 可区分不同副的实体牌标识。
 * @property {string} faceId 对应所用图片的标准牌面标识。
 * @property {number} deckNumber 从 1 开始的副号。
 * @property {string|null} suit 印刷花色，王为 null。
 * @property {number|null} rank 印刷点数，王为 null。
 * @property {string} imageFile 扑克牌图片文件名。
 */

/**
 * @typedef {object} HuolongTrump
 * @property {string} suit 主花色。
 * @property {number} rank 本局主点数。
 * @property {boolean} constantTrumpTwo 是否启用常主 2。
 */

/**
 * @typedef {object} HuolongPlay
 * @property {string} playerId 出牌玩家。
 * @property {string[]} cardIds 本轮打出的实体牌。
 */

/**
 * @typedef {object} HuolongTrick
 * @property {HuolongPlay[]} plays 按逐家出牌顺序排列的记录。
 * @property {string} winnerId 收墩玩家。
 * @property {number} points 该墩的分牌之和。
 */

/**
 * @typedef {object} HuolongBottomExchange
 * @property {string[]} required 必须收回的牌。
 * @property {string[]} choices 同级副牌可任选的范围。
 * @property {number} choiceCount 必须从 choices 中选择的数量。
 */

/**
 * @typedef {object} HuolongPlayConstraint
 * @property {string|null} leadSuit 首引的有效花色，首引时为 null。
 * @property {number|null} cardCount 跟牌须出的张数，首引时自由选择。
 * @property {string[]} matchingCardIds 符合首引花色的手牌。
 * @property {number} requiredMatchingCount 必须出的同花色张数。
 * @property {string[][]} leadGroups 首引可用的同牌面组，可取组内任意非空子集。
 */

/** @param {number} deckCount 扑克副数。 */
function assertDeckCount(deckCount) {
  if (!Number.isInteger(deckCount) || deckCount < HUOLONG_MIN_DECK_COUNT || deckCount > HUOLONG_MAX_DECK_COUNT) {
    throw new RangeError(`攉龙需要 ${HUOLONG_MIN_DECK_COUNT} 至 ${HUOLONG_MAX_DECK_COUNT} 副牌。`);
  }
}

/** @type {Map<string, Readonly<HuolongCard>>} 所有可用实体牌的元数据。 */
const CARDS = new Map();
for (let deckNumber = 1; deckNumber <= HUOLONG_MAX_DECK_COUNT; deckNumber += 1) {
  for (const faceId of STANDARD_FACES) {
    const face = getPokerCard(faceId);
    if (!face) throw new Error("标准牌组包含无效牌面。");
    const id = `${faceId}${CARD_ID_SEPARATOR}${deckNumber}`;
    CARDS.set(id, Object.freeze({
      id, faceId, deckNumber, suit: face.suit, rank: face.rank, imageFile: face.imageFile,
    }));
  }
}

/**
 * 生成任意合法副数的实体牌组。
 * @param {number} [deckCount] 扑克副数。
 * @returns {string[]} 实体牌标识。
 */
export function createHuolongDeck(deckCount = HUOLONG_DEFAULT_DECK_COUNT) {
  assertDeckCount(deckCount);
  return Array.from(CARDS.keys()).slice(0, deckCount * STANDARD_FACES.length);
}

/** @param {string} cardId 实体牌标识。 */
export function getHuolongCard(cardId) {
  return CARDS.get(cardId) ?? null;
}

/** @param {string} cardId 需要存在的实体牌标识。 */
function requireCard(cardId) {
  const card = getHuolongCard(cardId);
  if (!card) throw new RangeError("未知的攉龙实体牌。");
  return card;
}

/** @param {string} cardId 实体牌标识。 */
export function isHuolongJoker(cardId) {
  return getHuolongCard(cardId)?.suit === null;
}

/**
 * 获取出牌时的有效花色，所有王牌、常主、主点数和主花色归为主牌。
 * @param {string} cardId 实体牌标识。
 * @param {HuolongTrump} trump 主牌配置。
 */
export function getHuolongSuit(cardId, trump) {
  const { suit, rank } = requireCard(cardId);
  return suit === null || suit === trump.suit || rank === trump.rank
    || (trump.constantTrumpTwo && rank === PokerRank.Two) ? HUOLONG_TRUMP_SUIT : suit;
}

/**
 * 计算同一有效花色内的牌力。副牌跨花色的比较由首引花色决定。
 * @param {string} cardId 实体牌标识。
 * @param {HuolongTrump} trump 主牌配置。
 */
export function getHuolongPower(cardId, trump) {
  const card = requireCard(cardId);
  if (card.faceId === PokerJoker.Red) return TRUMP_ORDER.BigJoker;
  if (card.rank === null) return TRUMP_ORDER.SmallJoker;
  if (card.rank === trump.rank) return card.suit === trump.suit ? TRUMP_ORDER.SuitLevel : TRUMP_ORDER.OtherLevel;
  if (trump.constantTrumpTwo && card.rank === PokerRank.Two) {
    return card.suit === trump.suit ? TRUMP_ORDER.SuitConstant : TRUMP_ORDER.OtherConstant;
  }
  return card.suit === trump.suit ? TRUMP_ORDER.SuitOffset + card.rank : card.rank;
}

/** @param {string} cardId 实体牌标识。 */
export function getHuolongCardPoints(cardId) {
  const { rank } = requireCard(cardId);
  if (rank === PokerRank.Five) return FIVE_POINTS;
  return rank === PokerRank.Ten || rank === PokerRank.King ? TEN_POINTS : NO_POINTS;
}

/** @param {readonly string[]} cards 需要计分的实体牌。 */
export function countHuolongPoints(cards) {
  return cards.reduce((total, cardId) => total + getHuolongCardPoints(cardId), NO_POINTS);
}

/**
 * 验证选牌数量、实体牌所属和唯一性。
 * @param {readonly string[]} hand 当前手牌。
 * @param {readonly string[]} cards 所选实体牌。
 * @param {number} count 需要选择的牌数。
 */
export function requireHuolongSelection(hand, cards, count) {
  if (cards.length !== count || new Set(cards).size !== count || cards.some((cardId) => !hand.includes(cardId))) {
    throw new RangeError(`必须选择 ${count} 张不同的现有手牌。`);
  }
}

/** @param {readonly string[]} cards 至少一张牌。 */
function isUniform(cards) {
  const face = requireCard(cards[0]).faceId;
  return cards.every((cardId) => requireCard(cardId).faceId === face);
}

/**
 * 生成玩家视角的选牌约束，供 Bot 或界面使用。
 * @param {readonly string[]} hand 当前手牌。
 * @param {HuolongPlay[]} trick 当前已经出牌的玩家。
 * @param {HuolongTrump} trump 主牌配置。
 * @returns {HuolongPlayConstraint} 首引分组或跟牌张数约束。
 */
export function getHuolongPlayConstraint(hand, trick, trump) {
  if (!trick.length) {
    /** @type {Map<string, string[]>} 按印刷牌面归组的首引候选。 */
    const groups = new Map();
    for (const cardId of hand) {
      const { faceId } = requireCard(cardId);
      if (!groups.has(faceId)) groups.set(faceId, []);
      groups.get(faceId)?.push(cardId);
    }
    return { leadSuit: null, cardCount: null, matchingCardIds: [], requiredMatchingCount: 0, leadGroups: [...groups.values()] };
  }
  const lead = trick[0].cardIds;
  const leadSuit = getHuolongSuit(lead[0], trump);
  const matchingCardIds = hand.filter((cardId) => getHuolongSuit(cardId, trump) === leadSuit);
  return {
    leadSuit, cardCount: lead.length, matchingCardIds,
    requiredMatchingCount: Math.min(lead.length, matchingCardIds.length), leadGroups: [],
  };
}

/**
 * 验证首引和跟牌。一旦必须跟的有效花色用完，可用其他牌补足张数。
 * @param {readonly string[]} hand 当前手牌。
 * @param {readonly string[]} cards 所选实体牌。
 * @param {HuolongPlay[]} trick 当前墩。
 * @param {HuolongTrump} trump 主牌配置。
 */
export function requireHuolongPlay(hand, cards, trick, trump) {
  if (!cards.length) throw new RangeError("攉龙每轮必须出牌。");
  const lead = trick[0];
  requireHuolongSelection(hand, cards, lead?.cardIds.length ?? cards.length);
  if (!lead) {
    if (!isUniform(cards)) throw new RangeError("首引多张时必须使用相同牌面。");
    return;
  }
  const { matchingCardIds, requiredMatchingCount } = getHuolongPlayConstraint(hand, trick, trump);
  if (cards.filter((cardId) => matchingCardIds.includes(cardId)).length !== requiredMatchingCount) {
    throw new RangeError("必须尽量跟足首引花色的牌。");
  }
}

/**
 * 结算已验证的一轮。混牌和异花色副牌不能取胜，同牌由先出者取胜。
 * @param {HuolongPlay[]} plays 按顺序排列的所有出牌。
 * @param {HuolongTrump} trump 主牌配置。
 * @returns {HuolongTrick} 当前墩的结算。
 */
export function resolveHuolongTrick(plays, trump) {
  const lead = plays[0];
  const leadSuit = getHuolongSuit(lead.cardIds[0], trump);
  let winnerId = lead.playerId;
  let bestPower = getHuolongPower(lead.cardIds[0], trump);
  let points = countHuolongPoints(lead.cardIds);
  for (const play of plays.slice(1)) {
    points += countHuolongPoints(play.cardIds);
    const suit = getHuolongSuit(play.cardIds[0], trump);
    if ((suit !== leadSuit && suit !== HUOLONG_TRUMP_SUIT) || !isUniform(play.cardIds)) continue;
    const power = getHuolongPower(play.cardIds[0], trump);
    if (power > bestPower) {
      bestPower = power;
      winnerId = play.playerId;
    }
  }
  return { plays, winnerId, points };
}

/**
 * 底牌中只要有小王，就至少要有一张大王。
 * @param {readonly string[]} bottom 换牌完成后的底牌。
 */
export function requireHuolongJokerPlanting(bottom) {
  const faces = bottom.map((cardId) => requireCard(cardId).faceId);
  if (faces.includes(PokerJoker.Black) && !faces.includes(PokerJoker.Red)) {
    throw new RangeError("底牌没有大王时不能单独栽小王。");
  }
}

/**
 * 按非分牌优先、牌力从小到大的顺序分配庄家原扣底牌。
 * @param {readonly string[]} originalBottom 尚未换走的庄家原扣底牌。
 * @param {number} count 需要取回的张数。
 * @param {HuolongTrump} trump 主牌配置。
 * @returns {HuolongBottomExchange} 必取牌和截止处可选的同点数副牌。
 */
export function planHuolongBottomExchange(originalBottom, count, trump) {
  if (!Number.isInteger(count) || count < 1 || count > originalBottom.length) {
    throw new RangeError("可收回的庄家原扣底牌不足。");
  }
  const compare = (left, right) =>
    Number(getHuolongCardPoints(left) > NO_POINTS) - Number(getHuolongCardPoints(right) > NO_POINTS)
    || getHuolongPower(left, trump) - getHuolongPower(right, trump);
  const ordered = [...originalBottom].sort(compare);
  const cutoff = ordered[count - 1];
  if (count === ordered.length || compare(ordered[count], cutoff) !== 0
    || getHuolongSuit(cutoff, trump) === HUOLONG_TRUMP_SUIT) {
    return { required: ordered.slice(0, count), choices: [], choiceCount: 0 };
  }
  const required = ordered.filter((cardId) => compare(cardId, cutoff) < 0);
  const choices = ordered.filter((cardId) => compare(cardId, cutoff) === 0);
  return { required, choices, choiceCount: count - required.length };
}

/**
 * 计算栽王带来的连升级数。没有王时按一级计。
 * @param {readonly string[]} bottom 最终底牌。
 */
export function getHuolongUpgradeCount(bottom) {
  const value = bottom.reduce((total, cardId) => {
    const { faceId } = requireCard(cardId);
    if (faceId === PokerJoker.Red) return total + BIG_JOKER_LEVELS;
    return faceId === PokerJoker.Black ? total + SMALL_JOKER_LEVELS : total;
  }, 0);
  return value || 1;
}

/**
 * 计算升级后的实际等级，初次走到 J 或 A 时停止。
 * @param {number} level 当前等级。
 * @param {number} count 期望升多少级。
 * @param {boolean} isDealer 是否为庄家队。
 */
export function advanceHuolongLevel(level, count, isDealer) {
  const start = HUOLONG_LEVELS.findIndex((rank) => rank === level);
  if (start < 0 || !Number.isInteger(count) || count < 0) throw new RangeError("无效的攉龙等级或升级步数。");
  if (!isDealer && HUOLONG_KEY_LEVELS.some((key) => key === level)) return level;
  const limit = Math.min(start + count, HUOLONG_LEVELS.length - 1);
  for (let index = start + 1; index <= limit; index += 1) {
    const next = HUOLONG_LEVELS[index];
    if (HUOLONG_KEY_LEVELS.some((key) => key === next)) return next;
  }
  return HUOLONG_LEVELS[limit];
}

/**
 * @typedef {object} HuolongSettlementInput
 * @property {readonly number[]} levels 结算前的两队等级。
 * @property {readonly number[]} teamScores 已计入底牌得分的队伍分数。
 * @property {number} dealerTeamIndex 庄家队伍。
 * @property {number} collectorTeamIndex 抠底队伍。
 * @property {number} targetScore 闲家胜利分数线。
 * @property {number} trumpRank 本局主点数。
 * @property {string} winningCardId 最后一墩获胜牌面的一张实体牌。
 * @property {readonly string[]} bottom 最终底牌。
 * @property {boolean} allowDowngrade 是否允许降级。
 */

/**
 * 确定胜负和等级变化，对获胜队的升级和庄家的降级分别结算。
 * @param {HuolongSettlementInput} input 已经收取最后一墩和底牌的结算数据。
 */
export function settleHuolongRound({
  levels, teamScores, dealerTeamIndex, collectorTeamIndex, targetScore, trumpRank, winningCardId, bottom, allowDowngrade,
}) {
  const attackingTeam = 1 - dealerTeamIndex;
  const winningTeamIndex = teamScores[attackingTeam] >= targetScore ? attackingTeam : dealerTeamIndex;
  const levelBefore = levels[winningTeamIndex];
  const levelsAfter = [...levels];
  if (collectorTeamIndex !== winningTeamIndex) {
    return { winningTeamIndex, levelsAfter, levelsGained: 0, downgraded: false };
  }

  const downgraded = allowDowngrade && winningTeamIndex === attackingTeam
    && HUOLONG_KEY_LEVELS.some((key) => key === trumpRank) && requireCard(winningCardId).rank === trumpRank;
  if (downgraded) {
    levelsAfter[dealerTeamIndex] = trumpRank === PokerRank.Ace ? PokerRank.Jack : PokerRank.Three;
  }

  const level = advanceHuolongLevel(levelBefore, getHuolongUpgradeCount(bottom), winningTeamIndex === dealerTeamIndex);
  levelsAfter[winningTeamIndex] = level;
  const levelsGained = HUOLONG_LEVELS.findIndex((rank) => rank === level)
    - HUOLONG_LEVELS.findIndex((rank) => rank === levelBefore);
  return { winningTeamIndex, levelsAfter, levelsGained, downgraded };
}
