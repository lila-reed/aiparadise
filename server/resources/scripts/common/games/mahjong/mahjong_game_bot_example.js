import { MahjongAction, MahjongSpecialMeld } from "./mahjong_constants.js";
import { findWaits } from "./mahjong_hand.js";
import { createMahjongRules, tileKinds } from "./mahjong_rules.js";
import { getMahjongWaitDetails } from "./mahjong_wait_details.js";
import { isHonor, isSuited } from "./mahjong_tiles.js";

const TILE_KIND_COUNT = 34;
const SUIT_SIZE = 9;
const SET_VALUE = 3.2;
const PUNG_FAN_BONUS = 0.12;
const HONOR_FAN_BONUS = 0.1;
const PAIR_VALUE = 1.25;
const ADJACENT_VALUE = 0.9;
const GAP_VALUE = 0.65;
const WILD_TILE_VALUE = 1.7;
const TENPAI_VALUE = 8;
const READY_VALUE = 1.2;
const OPEN_CALL_PENALTY = 0.8;
const KONG_REPLACEMENT_VALUE = 1.1;
const KONG_PAYMENT_VALUE = 0.35;
const READY_RISK_VALUE = 1.1;
const LOOKAHEAD_WEIGHT = 0.8;

/** 从手牌中移除一张指定牌，不修改输入。 */
function removeTile(hand, tile) {
  const index = hand.lastIndexOf(tile);
  if (index < 0) return null;
  return [...hand.slice(0, index), ...hand.slice(index + 1)];
}

/** 求解一个花色或字牌的最佳面子、搭子组合，避免重复计算重叠牌型。 */
function groupPotential(counts, start, end, allowSequences, tripletValue) {
  const memo = new Map();
  function visit() {
    let first = start;
    while (first < end && counts[first] === 0) first++;
    if (first === end) return 0;
    const key = counts.slice(start, end).join(",");
    if (memo.has(key)) return memo.get(key);

    let best;
    counts[first]--;
    best = visit();
    counts[first]++;

    if (counts[first] >= 2) {
      counts[first] -= 2;
      best = Math.max(best, PAIR_VALUE + visit());
      counts[first] += 2;
    }
    if (counts[first] >= 3) {
      counts[first] -= 3;
      best = Math.max(best, tripletValue + visit());
      counts[first] += 3;
    }
    if (allowSequences && first + 1 < end && counts[first + 1] > 0) {
      counts[first]--;
      counts[first + 1]--;
      best = Math.max(best, ADJACENT_VALUE + visit());
      counts[first]++;
      counts[first + 1]++;
    }
    if (allowSequences && first + 2 < end && counts[first + 2] > 0) {
      counts[first]--;
      counts[first + 2]--;
      best = Math.max(best, GAP_VALUE + visit());
      counts[first]++;
      counts[first + 2]++;
    }
    if (allowSequences && first + 2 < end && counts[first + 1] > 0 && counts[first + 2] > 0) {
      counts[first]--;
      counts[first + 1]--;
      counts[first + 2]--;
      best = Math.max(best, SET_VALUE + visit());
      counts[first]++;
      counts[first + 1]++;
      counts[first + 2]++;
    }

    memo.set(key, best);
    return best;
  }
  return visit();
}

/** 用非重叠的面子和搭子估算手牌质量，并温和奖励仍可发展的番型。 */
function handPotential(hand, melds, rules, wildTile) {
  const counts = Array(TILE_KIND_COUNT).fill(0);
  let wildCount = 0;
  for (const tile of hand) {
    if (rules.useWildTile && tile === wildTile) wildCount++;
    else if (tile >= 0 && tile < TILE_KIND_COUNT) counts[tile]++;
  }

  let score = wildCount * WILD_TILE_VALUE;
  const tripletValue = SET_VALUE + (rules.fan.allPungs > 0 ? PUNG_FAN_BONUS : 0);
  for (let suit = 0; suit < 3; suit++) {
    const start = suit * SUIT_SIZE;
    score += groupPotential(counts, start, start + SUIT_SIZE, true, tripletValue);
  }
  score += groupPotential(counts, 27, TILE_KIND_COUNT, false, tripletValue);

  for (const meld of melds) {
    if (meld.type === MahjongSpecialMeld.HonorBank) score += (meld.slots ?? 0) * SET_VALUE;
    else if (meld.type !== MahjongSpecialMeld.Flower) score += SET_VALUE;
  }

  const suits = new Set([...hand, ...melds.flatMap(meld => meld.tiles ?? [])]
    .filter(isSuited).map(tile => Math.floor(tile / SUIT_SIZE)));
  const honors = [...hand, ...melds.flatMap(meld => meld.tiles ?? [])].some(isHonor);
  const suitCounts = [0, 0, 0];
  for (const tile of [...hand, ...melds.flatMap(meld => meld.tiles ?? [])]) {
    if (isSuited(tile)) suitCounts[Math.floor(tile / SUIT_SIZE)]++;
  }
  const largestSuit = Math.max(...suitCounts);
  if (suits.size === 1 && !honors && rules.fan.pureFlush > 0) score += largestSuit * 0.08;
  if (suits.size === 1 && honors && rules.fan.halfFlush > 0) score += largestSuit * 0.06;
  if (!suits.size && honors && rules.fan.allHonors > 0) score += hand.length * HONOR_FAN_BONUS;
  if (rules.fan.bigThreeDragons > 0) {
    score += counts.slice(31, 34).filter(count => count >= 2).length * HONOR_FAN_BONUS;
  }
  if (rules.fan.bigFourWinds > 0) {
    score += counts.slice(27, 31).filter(count => count >= 2).length * HONOR_FAN_BONUS;
  }
  return score;
}

/** 统计本家及公开区域已知的牌，估算各牌面仍可摸到的张数。 */
function countKnownTiles(state) {
  const known = Array(TILE_KIND_COUNT).fill(0);
  const add = tile => {
    if (Number.isInteger(tile) && tile >= 0 && tile < TILE_KIND_COUNT) known[tile]++;
  };
  (state.self?.hand ?? []).forEach(add);
  for (const player of state.players ?? []) {
    (player.discards ?? []).forEach(add);
    for (const meld of player.melds ?? []) (meld.tiles ?? []).forEach(add);
  }
  add(state.self?.waitContext?.indicatorTile);
  return known;
}

/** 计算一张牌对已报听对手的相对危险度；公开可见的所有副本不会被视为危险。 */
function discardRisk(tile, state, known, copyCounts) {
  const readyOpponents = (state.players ?? []).filter(player =>
    player.seat !== state.self?.seat && player.declaredReady).length;
  if (!readyOpponents) return 0;
  const copies = copyCounts[tile] ?? 0;
  if (!copies) return 0;
  const available = Math.max(0, copies - known[tile]);
  const lateRoundFactor = state.remainingDraws <= 12 ? 1.25 : 1;
  return READY_RISK_VALUE * Math.min(readyOpponents, 2) * available / copies * lateRoundFactor;
}

/** 计算一张手牌的最佳摸牌-弃牌后继质量，按公开可见牌数加权。 */
function lookaheadPotential(hand, melds, state, rules, wildTile, known, copyCounts) {
  const base = handPotential(hand, melds, rules, wildTile);
  const totalAvailable = copyCounts.reduce((sum, copies, tile) =>
    sum + Math.max(0, copies - known[tile]), 0);
  if (!totalAvailable) return 0;

  let improvement = 0;
  for (let tile = 0; tile < TILE_KIND_COUNT; tile++) {
    const available = Math.max(0, (copyCounts[tile] ?? 0) - known[tile]);
    if (!available) continue;
    const drawnHand = [...hand, tile];
    let best = -Infinity;
    for (const discard of new Set(drawnHand)) {
      const afterDiscard = removeTile(drawnHand, discard);
      best = Math.max(best, handPotential(afterDiscard, melds, rules, wildTile));
    }
    improvement += available * Math.max(0, best - base);
  }
  return improvement / totalAvailable;
}

/** 计算未鸣牌或鸣牌后手牌的有效听口张数。 */
function liveWaitCount(hand, melds, rules, wildTile, known, copyCounts) {
  return findWaits(hand, melds, rules, wildTile)
    .reduce((sum, tile) => sum + Math.max(0, (copyCounts[tile] ?? 0) - known[tile]), 0);
}

/** 为一个弃牌或报听动作计算手牌推进、有效牌、听口质量和防守代价。 */
function discardScore(action, state, rules, melds, known, copyCounts) {
  const hand = removeTile(state.self.hand, action.tile);
  if (!hand) return -Infinity;
  const wildTile = state.wildTile ?? null;
  const waitDetails = getMahjongWaitDetails(state, rules, action.tile);
  const liveOuts = waitDetails.reduce((sum, wait) => sum + wait.remaining, 0);
  const waitFan = waitDetails.reduce((sum, wait) =>
    sum + wait.remaining * Math.max(0, wait.minFan ?? 0), 0);
  let score = handPotential(hand, melds, rules, wildTile)
    + LOOKAHEAD_WEIGHT * lookaheadPotential(hand, melds, state, rules, wildTile, known, copyCounts);
  if (waitDetails.length) {
    score += TENPAI_VALUE + Math.log1p(liveOuts) * 1.2 + Math.log1p(waitFan) * 0.25;
  }
  if (action.type === MahjongAction.DeclareReady) {
    score += READY_VALUE + Math.min(rules.fan.declaredReady, 4) * 0.15;
  }
  return score - discardRisk(action.tile, state, known, copyCounts);
}

/** 复制并加入新鸣牌，保留输入鸣牌数组不变。 */
function addMeld(melds, type, tiles, slots = 1) {
  return [...melds, { type, tiles, slots }];
}

/** 为响应吃碰后的手牌选出最佳弃牌，比较是否值得放弃当前手牌结构。 */
function responseCallScore(action, state, rules, melds, known, copyCounts) {
  const hand = [...state.self.hand];
  const offer = state.offer;
  let newMelds = melds;
  let replacementValue = 0;
  if (action.type === MahjongAction.Chi) {
    const tiles = [action.start, action.start + 1, action.start + 2];
    const needed = tiles.filter(tile => tile !== offer.tile);
    for (const tile of needed) {
      const remaining = removeTile(hand, tile);
      if (!remaining) return -Infinity;
      hand.splice(0, hand.length, ...remaining);
    }
    newMelds = addMeld(melds, action.type, tiles);
  } else if (action.type === MahjongAction.Peng) {
    for (let i = 0; i < 2; i++) {
      const remaining = removeTile(hand, offer.tile);
      if (!remaining) return -Infinity;
      hand.splice(0, hand.length, ...remaining);
    }
    newMelds = addMeld(melds, action.type, [offer.tile, offer.tile, offer.tile]);
  } else if (action.type === MahjongAction.ExposedKong) {
    for (let i = 0; i < 3; i++) {
      const remaining = removeTile(hand, offer.tile);
      if (!remaining) return -Infinity;
      hand.splice(0, hand.length, ...remaining);
    }
    newMelds = addMeld(melds, action.type, Array(4).fill(offer.tile));
    replacementValue = KONG_REPLACEMENT_VALUE;
  } else {
    return -Infinity;
  }

  if (action.type === MahjongAction.ExposedKong) {
    const payment = rules.kongPayments[action.type].amount;
    return handPotential(hand, newMelds, rules, state.wildTile ?? null)
      + replacementValue + payment * KONG_PAYMENT_VALUE;
  }

  let best = -Infinity;
  for (const discard of new Set(hand)) {
    const afterDiscard = removeTile(hand, discard);
    const waits = findWaits(afterDiscard, newMelds, rules, state.wildTile ?? null);
    const liveOuts = liveWaitCount(afterDiscard, newMelds, rules, state.wildTile ?? null, known, copyCounts);
    const score = handPotential(afterDiscard, newMelds, rules, state.wildTile ?? null)
      + LOOKAHEAD_WEIGHT * lookaheadPotential(
        afterDiscard, newMelds, state, rules, state.wildTile ?? null, known, copyCounts)
      + (waits.length ? TENPAI_VALUE + Math.log1p(liveOuts) * 1.2 : 0)
      - discardRisk(discard, state, known, copyCounts);
    best = Math.max(best, score);
  }
  return best - OPEN_CALL_PENALTY;
}

/** 评估本回合暗杠或补杠的替换摸牌和计分收益。 */
function turnKongScore(action, state, rules, melds, known) {
  const hand = [...state.self.hand];
  let newMelds = melds;
  if (action.type === MahjongAction.ConcealedKong) {
    for (let i = 0; i < 4; i++) {
      const remaining = removeTile(hand, action.tile);
      if (!remaining) return -Infinity;
      hand.splice(0, hand.length, ...remaining);
    }
    newMelds = addMeld(melds, action.type, Array(4).fill(action.tile));
  } else {
    const remaining = removeTile(hand, action.tile);
    if (!remaining) return -Infinity;
    hand.splice(0, hand.length, ...remaining);
    newMelds = melds.map(meld => meld.type === MahjongAction.Peng && meld.tiles[0] === action.tile
      ? { ...meld, type: action.type, tiles: Array(4).fill(action.tile) }
      : meld);
  }
  const payment = rules.kongPayments[action.type].amount;
  const robRisk = action.type === MahjongAction.AddedKong && rules.allowRobKong
    ? discardRisk(action.tile, state, known, tileKinds(rules).reduce((counts, kind) => {
      counts[kind.tile] = kind.copies;
      return counts;
    }, Array(TILE_KIND_COUNT).fill(0)))
    : 0;
  return handPotential(hand, newMelds, rules, state.wildTile ?? null)
    + KONG_REPLACEMENT_VALUE + payment * KONG_PAYMENT_VALUE - robRisk;
}

/** @implements {import("./mahjong_game_bot_container.js").MahjongBot} */
export class MahjongGameBotExample {
  /**
   * 有宝牌亮字杠时必杠，否则优先胡牌。
   * 其余操作按手牌推进、有效进张、听口、番型潜力与公开危险度择优。
   * 机器人只使用本家手牌和公开桌面信息。
   * @param {import("./mahjong_game.js").MahjongState} state 本座位可读状态。
   * @returns {import("./mahjong_game.js").MahjongDecision|null} 选定的合法操作。
   */
  chooseAction(state) {
    const actions = state.self?.legalActions ?? [];
    const honorBankKong = actions.find(action => action.type === MahjongAction.HonorBankKong);
    if (honorBankKong) return honorBankKong;

    const win = actions.find(action => action.type === MahjongAction.Win);
    if (win) return win;

    const fallback = actions.find(action => action.type === MahjongAction.Pass)
      ?? actions.find(action => action.type === MahjongAction.Discard)
      ?? actions[0]
      ?? null;
    if (!state.self || !actions.length) return fallback;

    const rules = createMahjongRules(state.variant);
    const melds = state.self.melds ?? state.players?.[state.self.seat]?.melds ?? [];
    const known = countKnownTiles(state);
    const copyCounts = Array(TILE_KIND_COUNT).fill(0);
    for (const kind of tileKinds(rules)) copyCounts[kind.tile] = kind.copies;
    const passScore = handPotential(state.self.hand, melds, rules, state.wildTile ?? null)
      + LOOKAHEAD_WEIGHT * lookaheadPotential(
        state.self.hand, melds, state, rules, state.wildTile ?? null, known, copyCounts);

    if (state.phase === "response") {
      let bestAction = fallback;
      let bestScore = passScore;
      for (const action of actions) {
        if (![MahjongAction.Chi, MahjongAction.Peng, MahjongAction.ExposedKong].includes(action.type)) continue;
        const score = responseCallScore(action, state, rules, melds, known, copyCounts);
        if (score > bestScore) {
          bestAction = action;
          bestScore = score;
        }
      }
      return bestAction;
    }

    let bestAction = fallback;
    let bestScore = -Infinity;
    for (const action of actions) {
      let score;
      if (action.type === MahjongAction.Discard || action.type === MahjongAction.DeclareReady) {
        score = discardScore(action, state, rules, melds, known, copyCounts);
      } else if (action.type === MahjongAction.ConcealedKong || action.type === MahjongAction.AddedKong) {
        score = turnKongScore(action, state, rules, melds, known);
      } else {
        continue;
      }
      if (score > bestScore) {
        bestAction = action;
        bestScore = score;
      }
    }
    return bestAction;
  }
}
