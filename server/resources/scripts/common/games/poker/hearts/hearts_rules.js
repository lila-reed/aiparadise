import { getPokerCard, PokerSuit } from "../poker_cards.js";

/** 四人红心大战的玩家数。 */
export const HEARTS_PLAYER_COUNT = 4;
/** 换牌时每位玩家必须交出的牌数。 */
export const HEARTS_PASS_COUNT = 3;
/** 每轮的墩数，同时也是每位玩家获发的牌数。 */
export const HEARTS_TRICKS_PER_ROUND = 13;
/** 默认终局分数。 */
export const HEARTS_DEFAULT_SCORE_LIMIT = 100;

/** 对局依次经历的阶段。 */
export const HeartsPhase = Object.freeze({
  Ready: "ready",
  Passing: "passing",
  Playing: "playing",
  RoundEnded: "roundEnded",
  GameOver: "gameOver",
});

/** 按循环顺序列出的换牌方向。 */
export const HeartsPassDirection = Object.freeze({
  Left: "left",
  Right: "right",
  Across: "across",
  Hold: "hold",
});

const OPENING_CARD = "clubs_2";
const QUEEN_OF_SPADES = "spades_q";
const HEART_POINTS = 1;
const QUEEN_POINTS = 13;
const MOON_POINTS = HEARTS_TRICKS_PER_ROUND * HEART_POINTS + QUEEN_POINTS;

/**
 * @typedef {object} HeartsPlay
 * @property {string} playerId 出牌玩家标识。
 * @property {string} cardId 打出的牌标识。
 */

/**
 * @typedef {object} HeartsTrick
 * @property {HeartsPlay[]} plays 按出牌顺序记录的四次出牌。
 * @property {string} winnerId 赢得本墩的玩家标识。
 * @property {number} points 本墩包含的罚分。
 */

/**
 * 判断给定牌是否为红桃。
 * @param {string} cardId 牌标识。
 */
export function isHeart(cardId) {
  return getPokerCard(cardId)?.suit === PokerSuit.Hearts;
}

/**
 * 计算一张有效牌的罚分。
 * @param {string} cardId 牌标识。
 */
export function getCardPoints(cardId) {
  if (cardId === QUEEN_OF_SPADES) {
    return QUEEN_POINTS;
  }
  return isHeart(cardId) ? HEART_POINTS : 0;
}

/**
 * 找出当前持有开局牌梅花 2 的座位。
 * @param {string[][]} hands 按座位排列的手牌。
 */
export function getOpeningPlayerIndex(hands) {
  return hands.findIndex((hand) => hand.includes(OPENING_CARD));
}

/**
 * 计算轮到该玩家时可打出的牌。
 * @param {string[]} hand 当前玩家的手牌。
 * @param {HeartsPlay[]} plays 当前墩已经打出的牌。
 * @param {boolean} isFirstTrick 是否是本轮首墩。
 * @param {boolean} heartsBroken 此前是否已经打出红桃。
 * @returns {string[]} 合法出牌的独立数组。
 */
export function getLegalCards(hand, plays, isFirstTrick, heartsBroken) {
  if (plays.length === 0) {
    if (isFirstTrick) {
      return [OPENING_CARD];
    }
    if (heartsBroken) {
      return [...hand];
    }
    const nonHearts = hand.filter((cardId) => !isHeart(cardId));
    return nonHearts.length > 0 ? nonHearts : [...hand];
  }

  const leadSuit = getPokerCard(plays[0].cardId)?.suit;
  const matchingSuit = hand.filter((cardId) => getPokerCard(cardId)?.suit === leadSuit);
  if (matchingSuit.length > 0) {
    return matchingSuit;
  }
  if (isFirstTrick) {
    const safeCards = hand.filter((cardId) => getCardPoints(cardId) === 0);
    return safeCards.length > 0 ? safeCards : hand.filter(isHeart);
  }
  return [...hand];
}

/**
 * 结算一墩并统计罚分。只有首引花色的牌能够赢得该墩。
 * @param {HeartsPlay[]} plays 已出齐的四张牌。
 * @returns {HeartsTrick} 这一墩的结算记录。
 */
export function resolveTrick(plays) {
  const leadCard = getPokerCard(plays[0].cardId);
  const leadSuit = leadCard?.suit;
  let winningPlay = plays[0];
  let highestRank = leadCard?.rank ?? 0;
  let points = 0;
  for (const play of plays) {
    const card = getPokerCard(play.cardId);
    const rank = card?.rank ?? 0;
    if (card?.suit === leadSuit && rank > highestRank) {
      winningPlay = play;
      highestRank = rank;
    }
    points += getCardPoints(play.cardId);
  }
  return { plays, winnerId: winningPlay.playerId, points };
}

/**
 * 将各座位实际吃到的罚分换算为本轮应加分数，并标记是否射月。
 * @param {number[]} capturedPoints 各座位实际吃到的罚分。
 */
export function scoreRound(capturedPoints) {
  const moonPlayerIndex = capturedPoints.indexOf(MOON_POINTS);
  const addedPoints = moonPlayerIndex === -1
    ? [...capturedPoints]
    : capturedPoints.map((_, index) => index === moonPlayerIndex ? 0 : MOON_POINTS);
  return { moonPlayerIndex, addedPoints };
}
