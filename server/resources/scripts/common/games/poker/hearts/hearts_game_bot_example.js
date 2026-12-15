import { getPokerCard, PokerRank, PokerSuit } from "../poker_cards.js";
import { getCardPoints, HEARTS_PASS_COUNT, HEARTS_PLAYER_COUNT } from "./hearts_rules.js";

/** @typedef {import("./hearts_game.js").HeartsState} HeartsState */
/** @typedef {import("./hearts_game_bot_container.js").HeartsBot} HeartsBot */

/**
 * @typedef {object} HeartsBotCard
 * @property {string} id 扑克牌标识。
 * @property {string} suit 花色。
 * @property {number} rank 计算大小所用的点数。
 */

/**
 * @param {string} cardId 扑克牌标识。
 * @returns {HeartsBotCard} 红心大战所用的标准牌。
 */
function readCard(cardId) {
  const card = getPokerCard(cardId);
  if (card?.suit == null || card.rank === null) {
    throw new TypeError("红心大战机器人收到无效的牌。");
  }
  return { id: card.id, suit: card.suit, rank: card.rank };
}

/** @param {HeartsBotCard} card 要判断的牌。 */
function isQueenOfSpades(card) {
  return card.suit === PokerSuit.Spades && card.rank === PokerRank.Queen;
}

/** @param {HeartsBotCard} card 要判断的牌。 */
function isHighSpade(card) {
  return card.suit === PokerSuit.Spades && card.rank >= PokerRank.King;
}

/**
 * 无记忆的红心大战示例机器人，按当前手牌和桌面牌选择操作。
 * @implements {HeartsBot}
 */
export class HeartsGameBotExample {
  /**
   * 优先传走黑桃 Q、K、A，然后传走高点数牌。
   * @param {HeartsState} state 本座位的状态快照。
   * @returns {string[]} 要传出的牌。
   */
  choosePass(state) {
    if (!state.self?.canPass) {
      throw new Error("当前座位无法换牌。");
    }
    const cards = state.self.hand.map(readCard);
    cards.sort((left, right) =>
      Number(isQueenOfSpades(right)) - Number(isQueenOfSpades(left))
      || Number(isHighSpade(right)) - Number(isHighSpade(left))
      || right.rank - left.rank
    );
    return cards.slice(0, HEARTS_PASS_COUNT).map((card) => card.id);
  }

  /**
   * 通常避免吃墩。本墩最后出牌且能零罚分收墩时，可以甩掉大牌并保留小牌。
   * @param {HeartsState} state 本座位的状态快照。
   * @returns {string} 要打出的合法牌。
   */
  chooseCard(state) {
    if (!state.self?.legalCards.length) {
      throw new Error("当前座位无法出牌。");
    }
    const cards = state.self.legalCards.map(readCard);
    const [lead] = state.currentTrick;
    const leadSuit = lead === undefined ? null : readCard(lead.cardId).suit;
    if (leadSuit !== null && cards[0].suit !== leadSuit) {
      cards.sort((left, right) =>
        Number(isQueenOfSpades(right)) - Number(isQueenOfSpades(left))
        || Number(right.suit === PokerSuit.Hearts) - Number(left.suit === PokerSuit.Hearts)
        || right.rank - left.rank
      );
      return cards[0].id;
    }

    cards.sort((left, right) => left.rank - right.rank);
    if (leadSuit === null) {
      return cards[0].id;
    }

    const playedCards = state.currentTrick.map((play) => readCard(play.cardId));
    const leadRanks = playedCards.filter((card) => card.suit === leadSuit).map((card) => card.rank);
    const winningRank = Math.max(...leadRanks);
    const canTakePointFreeTrick = playedCards.length === HEARTS_PLAYER_COUNT - 1
      && winningRank >= PokerRank.Jack
      && playedCards.every((card) => getCardPoints(card.id) === 0)
      && state.self.hand.some((cardId) => readCard(cardId).rank <= PokerRank.Three);
    const bestCard = cards.findLast((card) =>
      card.rank < winningRank || (canTakePointFreeTrick && getCardPoints(card.id) === 0)
    );
    return (bestCard ?? cards[0]).id;
  }
}
