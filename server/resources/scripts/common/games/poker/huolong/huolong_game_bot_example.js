import { PokerJoker, PokerRank, PokerSuit } from "../poker_cards.js";
import {
  advanceHuolongLevel, countHuolongPoints, createHuolongDeck, getHuolongCard, getHuolongCardPoints,
  getHuolongPower, getHuolongSuit, getHuolongUpgradeCount, HUOLONG_KEY_LEVELS, HUOLONG_PLAYER_COUNT,
  HUOLONG_TRUMP_SUIT, resolveHuolongTrick,
} from "./huolong_rules.js";

const OTHER_SUIT_COUNT = Object.keys(PokerSuit).length - 1;
const POINTS_PER_DECK = 100;
const MIN_SCORING_INCREMENT = 5;
const DIFFICULT_CAPTURE_SHARE = 0.75;
const HIGH_SIDE_PAIR_RANK = PokerRank.Jack;
const ENDGAME_HAND_LIMIT = 4;
const TRUMP_PLANTING_MARGIN = 2;
const TRUMP_LEAD_MARGIN = 4;
const HIGH_TRUMP_LEAD_MARGIN = 6;
const FALLBACK_TRUMP_MARGIN = -1;
const DECLARATION_SUIT_DIFFERENCE = 1;
const TRUMP_LEAD_SIGNAL_THRESHOLD = 3;
const SUIT_RANK_COUNT = Object.keys(PokerRank).length;
const REGULAR_TRUMP_CARDS = SUIT_RANK_COUNT + Object.keys(PokerJoker).length + OTHER_SUIT_COUNT;
const PLENTIFUL_SIDE_SUIT_FRACTION = 0.5;

/** @typedef {import("./huolong_game_bot_container.js").HuolongBot} HuolongBot */
/** @typedef {import("./huolong_types.js").HuolongState} HuolongState */
/** @typedef {import("./huolong_types.js").HuolongPlayerSnapshot} HuolongPlayerSnapshot */
/** @typedef {import("./huolong_rules.js").HuolongTrump} HuolongTrump */
/** @typedef {import("./huolong_rules.js").HuolongTrick} HuolongTrick */
/** @typedef {import("./huolong_rules.js").HuolongPlay} HuolongPlay */

/**
 * @typedef {object} HuolongScorePlan
 * @property {boolean} scoreOpen 两队还在争夺分数线。
 * @property {number} pointsNeeded 己方达到获胜分数还差多少。
 * @property {boolean} focusOnBottom 是否开始留大主争底。
 */

/**
 * @typedef {object} HuolongBotCard
 * @property {string} id 实体牌标识。
 * @property {string} faceId 印刷牌面，相同牌面可组成一组。
 * @property {string} suit 有效花色。
 * @property {number|null} rank 印刷点数，王为 null。
 * @property {number} power 规则大小。
 * @property {number} points 分牌分值。
 */

/**
 * @typedef {object} HuolongTable
 * @property {HuolongBotCard[][]} unseenGroups 扣除手牌、可见底牌和已出牌后，其他座位可能持有的同牌面组。
 * @property {Map<string, Set<string>>} voidSuits 从未跟足花色推断各座位已缺的有效花色。
 */

/** @param {string} cardId 实体牌标识。 */
function readFace(cardId) {
  const card = getHuolongCard(cardId);
  if (!card) throw new TypeError("机器人收到无效的攉龙牌。");
  return card;
}

/**
 * @param {string} cardId 实体牌标识。
 * @param {HuolongTrump} trump 本局主牌设置。
 * @returns {HuolongBotCard} 策略比较所用的牌。
 */
function readCard(cardId, trump) {
  const { faceId, rank } = readFace(cardId);
  return { id: cardId, faceId, rank, suit: getHuolongSuit(cardId, trump),
    power: getHuolongPower(cardId, trump), points: getHuolongCardPoints(cardId) };
}

/**
 * @param {HuolongState} state 已定主的座位快照。
 * @returns {HuolongTrump} 主牌设置。
 */
function readTrump({ trumpSuit, trumpRank, rules }) {
  if (!trumpSuit || trumpRank === null) throw new Error("攉龙机器人需要已确定的主花色和主点数。");
  return { suit: trumpSuit, rank: trumpRank, constantTrumpTwo: rules.constantTrumpTwo };
}

/** @param {HuolongState} state 座位快照。 */
function getDealerTeam(state) {
  return state.players.find((player) => player.playerId === state.dealerId)?.teamIndex;
}

/**
 * @param {HuolongBotCard[]} cards 牌组。
 * @returns {Map<string, HuolongBotCard[]>} 按印刷牌面分组。
 */
function groupByFace(cards) {
  /** @type {Map<string, HuolongBotCard[]>} 同牌面组。 */
  const groups = new Map();
  for (const card of cards) {
    const group = groups.get(card.faceId);
    if (group) group.push(card);
    else groups.set(card.faceId, [card]);
  }
  return groups;
}

/** @param {HuolongBotCard} card 需要判断的牌。 */
function isTrump(card) {
  return card.suit === HUOLONG_TRUMP_SUIT;
}

/**
 * @param {HuolongBotCard[]} cards 手牌或各同牌面组的代表牌。
 * @returns {HuolongBotCard|undefined} 优先选不带分的小主。
 */
function chooseSmallTrump(cards) {
  return cards.filter(isTrump).sort((left, right) =>
    Number(left.points > 0) - Number(right.points > 0) || left.power - right.power
  )[0];
}

/**
 * @param {HuolongTrick[]} tricks 本局按时间排列的已完成牌墩。
 * @param {string} playerId 要判断是否主动调主的座位。
 * @param {HuolongTrump} trump 本局主牌设置。
 * @param {HuolongPlay} [currentLead] 已经打出的当墩首引。
 * @returns {boolean} 首引时只看最近三墩是否由该座位领主；跟牌时沿用本段连续调主的信号。
 */
function hasTrumpLeadSignal(tricks, playerId, trump, currentLead) {
  if (currentLead && getHuolongSuit(currentLead.cardIds[0], trump) !== HUOLONG_TRUMP_SUIT) return false;
  let consecutive = Number(currentLead?.playerId === playerId);
  for (let index = tricks.length - 1; index >= 0; index -= 1) {
    const [lead] = tricks[index].plays;
    if (getHuolongSuit(lead.cardIds[0], trump) !== HUOLONG_TRUMP_SUIT || (!currentLead && lead.playerId !== playerId)) break;
    consecutive = lead.playerId === playerId ? consecutive + 1 : 0;
    if (consecutive >= TRUMP_LEAD_SIGNAL_THRESHOLD) return true;
  }
  return false;
}

/** @param {HuolongState} state 提供牌副数和常主规则的快照。 */
function averageTrumpCount(state) {
  const extraTrumps = state.rules.constantTrumpTwo && state.trumpRank !== PokerRank.Two ? OTHER_SUIT_COUNT : 0;
  return (REGULAR_TRUMP_CARDS + extraTrumps) * state.rules.deckCount / HUOLONG_PLAYER_COUNT;
}

/**
 * @param {HuolongState} state 已定庄的座位快照。
 * @param {number} teamIndex 本座位队伍。
 * @returns {HuolongScorePlan} 根据双方已得分和可见底牌估算争分机会。
 */
function planScore(state, teamIndex) {
  const dealerTeam = getDealerTeam(state);
  const dealer = state.teams.find(({ teamIndex }) => teamIndex === dealerTeam);
  const attacker = state.teams.find(({ teamIndex }) => teamIndex !== dealerTeam);
  if (!dealer || !attacker) return { scoreOpen: false, pointsNeeded: Infinity, focusOnBottom: true };

  const totalPoints = POINTS_PER_DECK * state.rules.deckCount;
  const dealerLine = totalPoints - state.targetScore + MIN_SCORING_INCREMENT;
  const pointsNeeded = teamIndex === dealerTeam ? dealerLine - dealer.score : state.targetScore - attacker.score;
  const scoreOpen = attacker.score < state.targetScore && dealer.score < dealerLine;
  const visibleBottomPoints = countHuolongPoints(state.self?.bottomCards ?? state.bottomCards);
  const remainingTrickPoints = totalPoints - dealer.score - attacker.score - visibleBottomPoints;
  return { scoreOpen, pointsNeeded, focusOnBottom: !scoreOpen || pointsNeeded > remainingTrickPoints * DIFFICULT_CAPTURE_SHARE };
}

/**
 * @param {HuolongState} state 座位快照。
 * @param {HuolongBotCard[]} hand 本座位手牌。
 * @param {HuolongTrump} trump 本局主牌设置。
 * @returns {HuolongTable} 由可见信息得到的牌桌判断。
 */
function readTable(state, hand, trump) {
  const seen = new Set([...hand.map((card) => card.id), ...(state.self?.bottomCards ?? [])]);
  const voidSuits = new Map(state.players.map(({ playerId }) => [playerId, new Set()]));
  const tricks = [...state.completedTricks.map(({ plays }) => plays), state.currentTrick];
  for (const plays of tricks) {
    if (!plays.length) continue;
    const leadSuit = getHuolongSuit(plays[0].cardIds[0], trump);
    for (const { playerId, cardIds } of plays) {
      for (const cardId of cardIds) {
        seen.add(cardId);
        if (getHuolongSuit(cardId, trump) !== leadSuit) voidSuits.get(playerId)?.add(leadSuit);
      }
    }
  }
  const unseen = createHuolongDeck(state.rules.deckCount).filter((id) => !seen.has(id)).map((id) => readCard(id, trump));
  return { unseenGroups: [...groupByFace(unseen).values()], voidSuits };
}

/**
 * @param {string} suit 候选牌的有效花色。
 * @param {string} playerId 可能打出候选牌的座位。
 * @param {string} leadSuit 首引的有效花色。
 * @param {HuolongTable} table 已知的牌和缺门。
 * @param {boolean} expectFollow 花色充足时，预计尚未显示缺门的对手能够跟牌。
 * @returns {boolean} 该座位是否可能用该花色争墩。
 */
function canContestWithSuit(suit, playerId, leadSuit, table, expectFollow) {
  const voids = table.voidSuits.get(playerId);
  return !voids?.has(suit)
    && (suit === leadSuit || (suit === HUOLONG_TRUMP_SUIT && (!expectFollow || voids?.has(leadSuit) === true)));
}

/**
 * @param {HuolongBotCard[]} cards 当前能收墩的同牌面组。
 * @param {string} leadSuit 首引的有效花色。
 * @param {HuolongPlayerSnapshot[]} opponents 尚未出牌的对手。
 * @param {HuolongTable} table 已知的牌和缺门。
 * @param {boolean} [expectFollow] 花色充足时，预计尚未显示缺门的对手能够跟牌。
 * @returns {boolean} 对手根据当前跟牌判断是否仍能压住。
 */
function canBeBeaten(cards, leadSuit, opponents, table, expectFollow = false) {
  return table.unseenGroups.some((group) => {
    const [card] = group;
    return group.length >= cards.length && card.power > cards[0].power
      && opponents.some(({ playerId }) => canContestWithSuit(card.suit, playerId, leadSuit, table, expectFollow));
  });
}

/** @param {HuolongTable} table 已知的牌和缺门。 */
function countUnseenTrumps(table) {
  return table.unseenGroups.reduce((count, group) => count + (isTrump(group[0]) ? group.length : 0), 0);
}

/**
 * @param {HuolongBotCard[]} hand 本座位手牌。
 * @param {HuolongPlayerSnapshot[]} opponents 两名对手。
 * @param {HuolongTable} table 已知的牌和缺门。
 * @returns {boolean} 主牌数量超过剩余主牌的估算均值，且手中的最大主牌可以控牌。
 */
function hasTrumpAdvantage(hand, opponents, table) {
  const trumps = hand.filter(isTrump);
  if (trumps.length < 2 || trumps.length * HUOLONG_PLAYER_COUNT <= trumps.length + countUnseenTrumps(table)) {
    return false;
  }
  const highest = trumps.reduce((best, card) => card.power > best.power ? card : best);
  return !canBeBeaten([highest], HUOLONG_TRUMP_SUIT, opponents, table);
}

/**
 * @param {string} leadSuit 首引的有效花色。
 * @param {number} deckCount 牌副数。
 * @param {HuolongTrump} trump 本局主牌设置。
 * @param {HuolongTable} table 已知的牌和缺门。
 * @returns {boolean} 是否至少一半的这门副牌还可能在其他玩家手中。
 */
function isSideSuitPlentiful(leadSuit, deckCount, trump, table) {
  if (leadSuit === HUOLONG_TRUMP_SUIT) return false;
  const extraTrumpRank = trump.constantTrumpTwo && trump.rank !== PokerRank.Two;
  const originalCount = (SUIT_RANK_COUNT - 1 - Number(extraTrumpRank)) * deckCount;
  const unseenCount = table.unseenGroups.reduce((count, group) =>
    count + (group[0].suit === leadSuit ? group.length : 0), 0);
  return unseenCount >= originalCount * PLENTIFUL_SIDE_SUIT_FRACTION;
}

/**
 * @param {string} leadSuit 首引的有效花色。
 * @param {number} cardCount 要出的张数。
 * @param {string} playerId 下家座位。
 * @param {HuolongTable} table 已知的牌和缺门。
 * @param {boolean} expectFollow 是否预计未显示缺门的下家会跟花色。
 * @returns {number} 下家可能靠分牌组赢墩的最大牌力。
 */
function highestPointThreat(leadSuit, cardCount, playerId, table, expectFollow) {
  return table.unseenGroups.reduce((power, group) => {
    const [card] = group;
    return group.length >= cardCount && card.points > 0 && canContestWithSuit(card.suit, playerId, leadSuit, table, expectFollow)
      ? Math.max(power, card.power) : power;
  }, 0);
}

/**
 * @param {HuolongBotCard[][]} groups 手牌的同牌面组。
 * @param {HuolongPlayerSnapshot[]} opponents 两名对手。
 * @param {HuolongTable} table 已知的牌和缺门。
 * @returns {HuolongBotCard[][]} 可以稳收的副牌组。
 */
function sureSideLeads(groups, opponents, table) {
  return groups.filter((group) => !isTrump(group[0]) && !canBeBeaten(group, group[0].suit, opponents, table));
}

/**
 * @param {HuolongState} state 扣底或栽王时的座位快照。
 * @param {HuolongBotCard} joker 想栽的王。
 * @param {string[]} bottom 当前可见底牌；暗底尚无人栽王。
 * @returns {boolean} 有主牌优势、留有大王，且该王能多升至少一级。
 */
function shouldPlant(state, joker, bottom) {
  const { self, rules } = state;
  if (!self || !rules.allowJokerPlanting) return false;
  const teamIndex = state.players.find(({ playerId }) => playerId === self.playerId)?.teamIndex;
  const level = state.teams.find((team) => team.teamIndex === teamIndex)?.level;
  if (level === undefined) return false;
  const isDealer = teamIndex === getDealerTeam(state);
  if (self.trumpCount < averageTrumpCount(state) + TRUMP_PLANTING_MARGIN
    || !self.hand.some((id) => id !== joker.id && readFace(id).faceId === PokerJoker.Red)) return false;
  const currentLevel = advanceHuolongLevel(level, getHuolongUpgradeCount(bottom), isDealer);
  return advanceHuolongLevel(level, getHuolongUpgradeCount([...bottom, joker.id]), isDealer) !== currentLevel;
}

/**
 * @param {HuolongState} state 出牌时的座位快照。
 * @param {HuolongBotCard[]} hand 本座位手牌。
 * @param {HuolongTable} table 已知的牌和缺门。
 * @param {number} teamIndex 本座位所在队伍。
 * @returns {HuolongBotCard|undefined} 要留作抠底的大主。有机会时留可触发降级的主点数牌。
 */
function chooseReservedTrump(state, hand, table, teamIndex) {
  const trumps = hand.filter(isTrump).sort((left, right) => right.power - left.power);
  const teamScore = state.teams.find((team) => team.teamIndex === teamIndex)?.score ?? 0;
  if (hand.length <= ENDGAME_HAND_LIMIT && state.rules.allowDowngrade && teamIndex !== getDealerTeam(state)
    && teamScore >= state.targetScore && HUOLONG_KEY_LEVELS.some((rank) => rank === state.trumpRank)) {
    const levelCard = trumps.find((card) => card.rank === state.trumpRank);
    if (levelCard && table.unseenGroups.every(([card]) => !isTrump(card) || card.power < levelCard.power)) {
      return levelCard;
    }
  }
  return trumps[0];
}

/**
 * @param {HuolongState} state 当前座位的行牌快照。
 * @param {HuolongBotCard[][]} groups 引擎允许首引的同牌面牌组。
 * @param {HuolongPlayerSnapshot[]} opponents 两名对手。
 * @param {HuolongTable} table 已知的牌和缺门。
 * @param {HuolongTrump} trump 本局主牌设置。
 * @param {HuolongPlayerSnapshot|undefined} teammate 队友。
 * @param {HuolongBotCard|undefined} reserved 要保留的主牌。
 * @returns {HuolongBotCard[]} 有信号或牌力支持才主动调主，否则优先出副牌。
 */
function chooseLead(state, groups, opponents, table, trump, teammate, reserved) {
  if (groups.length === 1) return groups[0];
  const trumpGroups = groups.filter(([card]) => isTrump(card));
  if (trumpGroups.length && teammate && hasTrumpLeadSignal(state.completedTricks, teammate.playerId, trump)) {
    return trumpGroups.sort((left, right) => right.length - left.length || right[0].power - left[0].power)[0];
  }

  const trumps = trumpGroups.flat();
  const averageRemaining = (trumps.length + countUnseenTrumps(table)) / HUOLONG_PLAYER_COUNT;
  const margin = trumps.length - averageRemaining;
  if (margin >= TRUMP_LEAD_MARGIN) {
    const direction = margin >= HIGH_TRUMP_LEAD_MARGIN ? -1 : 1;
    return [trumps.sort((left, right) => direction * (left.power - right.power))[0]];
  }

  const sideGroups = groups.filter(([card]) => !isTrump(card));
  const strongSide = sideGroups.filter((group) => {
    const suit = group[0].suit;
    const expectFollow = isSideSuitPlentiful(suit, state.rules.deckCount, trump, table);
    return !canBeBeaten(group, suit, opponents, table, expectFollow);
  });
  if (strongSide.length) {
    return strongSide.sort((left, right) => right.length - left.length || right[0].power - left[0].power)[0];
  }

  if (margin >= FALLBACK_TRUMP_MARGIN) {
    const smallest = chooseSmallTrump(trumps);
    if (smallest?.points === 0) return [smallest];
  }
  if (sideGroups.length) {
    sideGroups.sort(([left], [right]) => right.power - left.power);
    const highPair = sideGroups.find((group) => group.length > 1 && group[0].power >= HIGH_SIDE_PAIR_RANK);
    return highPair ?? sideGroups[0];
  }

  const candidates = trumpGroups.filter(([card]) => card.faceId !== reserved?.faceId);
  return candidates.sort(([left], [right]) => left.points - right.points || left.power - right.power)[0] ?? trumpGroups[0];
}

/**
 * @param {HuolongBotCard[]} lead 原先选定的首引牌组。
 * @param {HuolongBotCard[][]} groups 所有可首引的同牌面组。
 * @param {string} nextPlayerId 下家座位。
 * @param {number} deckCount 牌副数。
 * @param {HuolongTable} table 已知的牌和缺门。
 * @param {HuolongTrump} trump 本局主牌设置。
 * @returns {HuolongBotCard[]} 尽量保留原计划的花色和张数，同时挡住下家可争墩的分牌。
 */
function guardLeadAgainstPoints(lead, groups, nextPlayerId, deckCount, table, trump) {
  const suit = lead[0].suit;
  const count = lead.length;
  const thresholds = new Map();
  /**
   * @param {HuolongBotCard} card 候选组的第一张牌。
   * @param {number} size 这一组实际打出的张数。
   */
  const coversNext = (card, size) => {
    const key = `${card.suit}:${size}`;
    if (!thresholds.has(key)) {
      const expectFollow = isSideSuitPlentiful(card.suit, deckCount, trump, table);
      thresholds.set(key, highestPointThreat(card.suit, size, nextPlayerId, table, expectFollow));
    }
    return card.power >= thresholds.get(key);
  };
  if (coversNext(lead[0], count)) return lead;

  const candidates = groups.filter(([card]) => isTrump(card) === isTrump(lead[0]));
  candidates.sort(([left], [right]) => Number(right.suit === suit) - Number(left.suit === suit)
    || left.power - right.power);
  const matchingSize = candidates.find((group) => group.length >= count && coversNext(group[0], count));
  return matchingSize?.slice(0, count)
    ?? candidates.find((group) => coversNext(group[0], group.length)) ?? lead;
}

/**
 * @param {HuolongState} state 正在跟牌的座位快照。
 * @param {HuolongBotCard[]} hand 有效花色已计算的手牌。
 * @param {HuolongTable} table 已知的牌和缺门。
 * @param {HuolongTrump} trump 本局主牌设置。
 * @returns {HuolongBotCard[]} 依法跟牌并尽量帮助己方赢墩。
 */
function chooseFollow(state, hand, table, trump) {
  const { players, currentTrick, self } = state;
  const constraint = self?.playConstraint;
  if (!constraint || constraint.leadSuit === null || constraint.cardCount === null) {
    throw new Error("攉龙机器人缺少跟牌约束。");
  }
  const { leadSuit, cardCount, requiredMatchingCount } = constraint;
  if (cardCount === hand.length) return hand;
  const seat = players.findIndex(({ playerId }) => playerId === self.playerId);
  const team = players[seat].teamIndex;
  const remainingSeats = players.length - currentTrick.length - 1;
  const nextPlayer = players[(seat + 1) % players.length];
  const opponents = Array.from({ length: remainingSeats }, (_, offset) => players[(seat + 1 + offset) % players.length])
    .filter(({ teamIndex }) => teamIndex !== team);
  const scorePlan = planScore(state, team);
  const current = resolveHuolongTrick(currentTrick, trump);
  const winner = current.plays.find(({ playerId }) => playerId === current.winnerId);
  const winnerCards = winner?.cardIds.map((id) => readCard(id, trump)) ?? [];
  const teammateLeading = players.some(({ playerId, teamIndex }) => playerId === current.winnerId && teamIndex === team);
  const expectFollow = isSideSuitPlentiful(leadSuit, state.rules.deckCount, trump, table);
  const teammateSafe = teammateLeading && !canBeBeaten(winnerCards, leadSuit, opponents, table, expectFollow);
  const matching = hand.filter((card) => card.suit === leadSuit);
  const other = hand.filter((card) => card.suit !== leadSuit);
  const competing = requiredMatchingCount === cardCount ? matching
    : requiredMatchingCount === 0 ? other.filter(isTrump) : [];
  const reserved = scorePlan.focusOnBottom || hand.length <= ENDGAME_HAND_LIMIT
    ? chooseReservedTrump(state, hand, table, team) : undefined;

  if (!teammateSafe && competing.length >= cardCount) {
    const winners = [...groupByFace(competing).values()]
      .filter((group) => group.length >= cardCount && group[0].power > winnerCards[0].power)
      .map((group) => group.sort((left, right) =>
        Number(left.id === reserved?.id) - Number(right.id === reserved?.id)).slice(0, cardCount))
      .sort(([left], [right]) => left.power - right.power);
    if (winners.length && !teammateLeading && scorePlan.scoreOpen && current.points >= scorePlan.pointsNeeded) {
      const clincher = winners.find((group) => !canBeBeaten(group, leadSuit, opponents, table));
      if (clincher) return clincher;
    }

    const affordable = scorePlan.focusOnBottom ? winners.filter((group) => group.every(({ id }) => id !== reserved?.id)) : winners;
    if (affordable.length) {
      const rivals = players.filter(({ teamIndex }) => teamIndex !== team);
      if (leadSuit === HUOLONG_TRUMP_SUIT && !teammateLeading) {
        const myTrumps = matching.length;
        const shortOnTrump = myTrumps * HUOLONG_PLAYER_COUNT < myTrumps + countUnseenTrumps(table);
        if (shortOnTrump && rivals.some(({ playerId }) =>
          hasTrumpLeadSignal(state.completedTricks, playerId, trump, currentTrick[0]))) return affordable[affordable.length - 1];
      }

      if (!scorePlan.focusOnBottom) {
        if (remainingSeats > 0) {
          const nextThreat = highestPointThreat(leadSuit, cardCount, nextPlayer.playerId, table, expectFollow);
          if (nextThreat > winnerCards[0].power) {
            const blocker = affordable.find(([card]) => card.power >= nextThreat);
            if (blocker) return blocker;
          }
        }
        const canRuff = leadSuit !== HUOLONG_TRUMP_SUIT && requiredMatchingCount === 0;
        const plansToDrawTrump = !teammateLeading && canRuff
          && hasTrumpAdvantage(hand, rivals, table) && chooseSmallTrump(hand)?.points === 0
          && sureSideLeads([...groupByFace(hand).values()], rivals, table).length === 0;
        if (plansToDrawTrump || (current.points > 0 && (!teammateLeading || canRuff))) {
          const safe = affordable.find((group) => !canBeBeaten(group, leadSuit, opponents, table));
          if (safe) return safe;
          if (!teammateLeading) return affordable[0];
        }
        if (!teammateLeading && remainingSeats === 0 && !isTrump(affordable[0][0])) return affordable[0];
      }
    }
  }

  /**
   * @param {HuolongBotCard} left 左候选。
   * @param {HuolongBotCard} right 右候选。
   */
  const compareReserved = (left, right) => Number(left.id === reserved?.id) - Number(right.id === reserved?.id);
  /**
   * @param {HuolongBotCard} left 左候选。
   * @param {HuolongBotCard} right 右候选。
   */
  const discards = (left, right) => (scorePlan.focusOnBottom ? compareReserved(left, right) : 0)
    || (teammateSafe ? right.points - left.points : 0) || compareReserved(left, right)
    || left.points - right.points || left.power - right.power;
  return [
    ...matching.sort(discards).slice(0, requiredMatchingCount),
    ...other.sort(discards).slice(0, cardCount - requiredMatchingCount),
  ];
}

/**
 * 用当前座位、规则和可见出牌做决策的攉龙初学者机器人。
 * @implements {HuolongBot}
 */
export class HuolongGameBotExample {
  /**
   * @param {HuolongState} state 摸牌中的座位快照。
   * @returns {boolean} 是否亮王。
   */
  chooseDeclaration(state) {
    if (!state.self?.canDeclareTrump || state.pendingDeclaration) return false;
    if (!state.declaration) return true;
    const team = state.players.find(({ playerId }) => playerId === state.self?.playerId)?.teamIndex;
    const declaringTeam = state.players.find(({ playerId }) => playerId === state.declaration?.playerId)?.teamIndex;
    if (team === declaringTeam) return false;
    if (!state.dealerId) return true;
    const suited = state.self.hand.map(readFace).filter(({ suit, rank }) =>
      suit !== null && rank !== state.trumpRank && (!state.rules.constantTrumpTwo || rank !== PokerRank.Two)
    );
    const mainCount = suited.filter(({ suit }) => suit === state.trumpSuit).length;
    return mainCount + DECLARATION_SUIT_DIFFERENCE < (suited.length - mainCount) / OTHER_SUIT_COUNT;
  }

  /**
   * @param {HuolongState} state 庄家收到起始底牌后的座位快照。
   * @returns {string[]} 优先扣掉短副花色的非分小散牌。
   */
  chooseBottom(state) {
    if (!state.self) throw new Error("攉龙机器人缺少扣底视角。");
    const trump = readTrump(state);
    const hand = state.self.hand.map((id) => readCard(id, trump));
    const groups = groupByFace(hand);
    const suitSizes = new Map();
    for (const card of hand) suitSizes.set(card.suit, (suitSizes.get(card.suit) ?? 0) + 1);
    const bigJoker = hand.find((card) => card.faceId === PokerJoker.Red);
    const planted = bigJoker && shouldPlant(state, bigJoker, []) ? [bigJoker.id] : [];
    const highSideRank = trump.rank === PokerRank.Ace ? PokerRank.King : PokerRank.Ace;
    const ordinary = hand.filter(({ rank }) => rank !== null).sort((left, right) =>
      Number(isTrump(left)) - Number(isTrump(right))
      || Number(left.points > 0) - Number(right.points > 0)
      || Number(left.rank === highSideRank) - Number(right.rank === highSideRank)
      || (groups.get(left.faceId)?.length ?? 0) - (groups.get(right.faceId)?.length ?? 0)
      || suitSizes.get(left.suit) - suitSizes.get(right.suit)
      || left.power - right.power
    );
    return [...planted, ...ordinary.slice(0, state.bottomSize - planted.length).map(({ id }) => id)];
  }

  /**
   * @param {HuolongState} state 非庄家的栽王视角。
   * @returns {string[]} 要栽的王，最多一张。
   */
  chooseJokers(state) {
    if (!state.self || !state.rules.allowJokerPlanting) return [];
    const trump = readTrump(state);
    const hand = state.self.hand.map((id) => readCard(id, trump));
    const bottom = state.self.bottomCards;
    const visible = bottom.map((id) => readCard(id, trump));
    const bigInBottom = visible.some(({ faceId }) => faceId === PokerJoker.Red);
    const canTakeSide = visible.some((card) => !isTrump(card) && card.points === 0);
    if (state.bottomVisible && !canTakeSide) return [];
    const small = bigInBottom ? hand.find(({ faceId }) => faceId === PokerJoker.Black) : undefined;
    if (small && shouldPlant(state, small, bottom)) return [small.id];
    const big = hand.find(({ faceId }) => faceId === PokerJoker.Red);
    return big && shouldPlant(state, big, bottom) ? [big.id] : [];
  }

  /**
   * @param {HuolongState} state 等待取回同点副牌时的座位快照。
   * @returns {string[]} 可选牌中能凑组或加强已有花色的牌。
   */
  chooseExchange(state) {
    const player = state.self;
    const exchange = player?.bottomExchange;
    if (!player || !exchange) throw new Error("攉龙机器人缺少底牌交换选项。");
    const trump = readTrump(state);
    const known = [...player.hand, ...exchange.required].map((id) => readCard(id, trump));
    const choices = exchange.choices.map((id) => readCard(id, trump));
    const groupSizes = groupByFace(known);
    const suitSizes = new Map();
    for (const card of known) suitSizes.set(card.suit, (suitSizes.get(card.suit) ?? 0) + 1);
    return choices.sort((left, right) =>
      (groupSizes.get(right.faceId)?.length ?? 0) - (groupSizes.get(left.faceId)?.length ?? 0)
      || (suitSizes.get(right.suit) ?? 0) - (suitSizes.get(left.suit) ?? 0)
    ).slice(0, exchange.choiceCount).map(({ id }) => id);
  }

  /**
   * @param {HuolongState} state 出牌时的座位快照。
   * @returns {string[]} 要出的合法实体牌标识。
   */
  choosePlay(state) {
    const { self, players, currentTrick } = state;
    if (!self?.playConstraint) throw new Error("当前座位无法出牌。");
    const trump = readTrump(state);
    const hand = self.hand.map((id) => readCard(id, trump));
    const table = readTable(state, hand, trump);
    if (currentTrick.length) return chooseFollow(state, hand, table, trump).map(({ id }) => id);

    const seat = players.findIndex(({ playerId }) => playerId === self.playerId);
    const team = players[seat].teamIndex;
    const { focusOnBottom } = planScore(state, team);
    const teammate = players.find(({ playerId, teamIndex }) => playerId !== self.playerId && teamIndex === team);
    const reserved = chooseReservedTrump(state, hand, table, team);
    const groups = self.playConstraint.leadGroups.map((group) => group.map((id) => readCard(id, trump)));
    const opponents = players.filter(({ teamIndex }) => teamIndex !== team);
    const lead = chooseLead(state, groups, opponents, table, trump, teammate, reserved);
    const nextPlayerId = players[(seat + 1) % players.length].playerId;
    const chosen = focusOnBottom || isTrump(lead[0]) ? lead
      : guardLeadAgainstPoints(lead, groups, nextPlayerId, state.rules.deckCount, table, trump);
    return chosen.map(({ id }) => id);
  }
}
