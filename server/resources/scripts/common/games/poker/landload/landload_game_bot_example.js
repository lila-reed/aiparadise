import {
  getLandloadRank,
  LANDLOAD_PASS_BID,
  LandloadCombinationType,
  LandloadRank,
} from "./landload_rules.js";

/** @typedef {import("./landload_game.js").LandloadState} LandloadState */
/** @typedef {import("./landload_rules.js").LandloadMove} LandloadMove */
/** @typedef {import("./landload_game_bot_container.js").LandloadBot} LandloadBot */

const MIN_BID_STRENGTH = Object.freeze([0, 2, 4, 6]);
const JOKER_WEIGHT = 2;
const BOMB_WEIGHT = 3;
const BOMB_CARD_COUNT = 4;
const FEW_REMAINING_CARDS = 2;
const LAST_CARD_COUNT = 1;

/** @param {LandloadMove} move 当前可以打出的组合。 */
function isBombOrRocket(move) {
  const { type } = move.combination;
  return type === LandloadCombinationType.Bomb || type === LandloadCombinationType.Rocket;
}

/**
 * 无记忆的斗地主示例机器人，按手牌强度叫分，按合法牌型出牌。
 * @implements {LandloadBot}
 */
export class LandloadGameBotExample {
  /**
   * 根据王、2 和炸弹估算手牌强度，再从合法叫分中取可承受的最高分。
   * @param {LandloadState} state 本座位的状态快照。
   * @returns {number} 叫分，0 表示不叫。
   */
  chooseBid(state) {
    const player = state.self;
    if (!player?.legalBids.length) {
      throw new Error("当前座位无法叫分。");
    }
    /** @type {Map<number, number>} */
    const rankCounts = new Map();
    for (const cardId of player.hand) {
      const rank = getLandloadRank(cardId);
      if (rank === null) {
        throw new TypeError("斗地主机器人收到无效的牌。");
      }
      rankCounts.set(rank, (rankCounts.get(rank) ?? 0) + 1);
    }
    const jokerCount = (rankCounts.get(LandloadRank.SmallJoker) ?? 0) + (rankCounts.get(LandloadRank.BigJoker) ?? 0);
    const bombCount = [...rankCounts.values()].filter((count) => count === BOMB_CARD_COUNT).length;
    const strength = jokerCount * JOKER_WEIGHT + (rankCounts.get(LandloadRank.Two) ?? 0) + bombCount * BOMB_WEIGHT;
    const affordableBids = player.legalBids.filter((bid) => strength >= MIN_BID_STRENGTH[bid]);
    return Math.max(LANDLOAD_PASS_BID, ...affordableBids);
  }

  /**
   * 优先一次出完。农民队友报单时尝试用小牌让牌，敌方报单时优先避免单张。
   * @param {LandloadState} state 本座位的状态快照。
   * @returns {string[]} 要出的牌，空数组表示过牌。
   */
  choosePlay(state) {
    const player = state.self;
    if (player === null || (!player.canPass && player.legalPlays.length === 0)) {
      throw new Error("当前座位无法出牌。");
    }
    const finishingMove = player.legalPlays.find((move) => move.cardIds.length === player.hand.length);
    if (finishingMove !== undefined) {
      return [...finishingMove.cardIds];
    }

    const isLandlord = player.playerId === state.landlordId;
    const opponents = state.players.filter(({ playerId }) =>
      isLandlord ? playerId !== player.playerId : playerId === state.landlordId
    );
    const opponentHasLastCard = opponents.some(({ handSize }) => handSize === LAST_CARD_COUNT);
    const opponentIsAlmostOut = opponents.some(({ handSize }) => handSize <= FEW_REMAINING_CARDS);
    if (!player.canPass && !isLandlord && !opponentIsAlmostOut && state.players.some(({ playerId, handSize }) =>
      playerId !== player.playerId && playerId !== state.landlordId && handSize === LAST_CARD_COUNT
    )) {
      const singles = player.legalPlays.filter(({ combination }) => combination.type === LandloadCombinationType.Single);
      singles.sort((left, right) => left.combination.mainRank - right.combination.mainRank);
      if (singles.length > 0) return [...singles[0].cardIds];
    }
    if (player.canPass && !isLandlord && state.currentPlay?.playerId !== state.landlordId) {
      const seatIndex = state.players.findIndex(({ playerId }) => playerId === player.playerId);
      const nextPlayer = state.players[(seatIndex + 1) % state.players.length];
      const leadingCombination = state.currentPlay?.combination;
      const needsBlock = nextPlayer.playerId === state.landlordId && nextPlayer.handSize === LAST_CARD_COUNT
        && leadingCombination?.type === LandloadCombinationType.Single
        && leadingCombination.mainRank < LandloadRank.BigJoker;
      if (!needsBlock) {
        return [];
      }
    }

    const nonSingleMoves = opponentHasLastCard
      ? player.legalPlays.filter(({ combination }) => combination.type !== LandloadCombinationType.Single)
      : [];
    const moves = nonSingleMoves.length > 0 ? nonSingleMoves : player.legalPlays;
    const ordinaryMoves = moves.filter((move) => !isBombOrRocket(move));
    if (ordinaryMoves.length > 0) {
      ordinaryMoves.sort((left, right) => {
        const rankDifference = opponentIsAlmostOut
          ? right.combination.mainRank - left.combination.mainRank
          : left.combination.mainRank - right.combination.mainRank;
        return player.canPass
          ? rankDifference
          : right.cardIds.length - left.cardIds.length || rankDifference;
      });
      return [...ordinaryMoves[0].cardIds];
    }

    if (player.canPass && !opponentIsAlmostOut) {
      return [];
    }
    const bombAndRocketMoves = [...moves].sort(
      (left, right) => left.combination.mainRank - right.combination.mainRank
    );
    return bombAndRocketMoves[0]?.cardIds.slice() ?? [];
  }
}
