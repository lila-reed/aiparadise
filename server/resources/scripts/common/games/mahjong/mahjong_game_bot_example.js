import { MahjongAction, MahjongPhase, MahjongScoreMode, MahjongSpecialMeld } from "./mahjong_constants.js";
import { findWaits } from "./mahjong_hand.js";
import { createMahjongRules, tileKinds } from "./mahjong_rules.js";
import { countKnownTiles, getMahjongWaitDetails } from "./mahjong_wait_details.js";
import {
  DRAGON_TILES, RED_CENTER, WIND_TILES, isHonor, isSuited, MAHJONG_SUITS, tileSuit, TILE_KIND_COUNT,
} from "./mahjong_tiles.js";
import { forbiddenDiscards } from "./mahjong_turn.js";
import {
  isSpecialKongAction, strategyDiscardBias, strategyHandBias,
  strategyResponseBias, strategySpecialKongBias,
} from "./mahjong_bot_strategy.js";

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

/** 计算单门牌的搭子质量，供换三张和定缺的平局决策使用。 */
function suitShapeValue(hand, suit, removed = []) {
  const counts = Array(SUIT_SIZE).fill(0);
  for (const tile of hand) if (tileSuit(tile) === suit) counts[tile % SUIT_SIZE]++;
  for (const tile of removed) {
    if (tileSuit(tile) !== suit || --counts[tile % SUIT_SIZE] < 0) return -Infinity;
  }
  return groupPotential(counts, 0, SUIT_SIZE, suit !== null, SET_VALUE);
}

/** 选牌数最少且搭子最弱的一门作为缺门，固定花色顺序打破完全平局。 */
function chooseMissingSuit(hand) {
  const counts = Object.fromEntries(MAHJONG_SUITS.map(suit => [suit, 0]));
  for (const tile of hand) {
    const suit = tileSuit(tile);
    if (suit !== null) counts[suit]++;
  }
  return MAHJONG_SUITS.reduce((best, suit) => {
    if (counts[suit] < counts[best]) return suit;
    if (counts[suit] === counts[best] && suitShapeValue(hand, suit) < suitShapeValue(hand, best)) return suit;
    return best;
  }, MAHJONG_SUITS[0]);
}

/** 裁判给出同门合法组合，比较各组合对本门搭子的损失，同分沿用选项顺序。 */
function chooseExchange(actionList, hand) {
  let best = actionList[0];
  let bestLoss = Infinity;
  const original = new Map();
  for (const action of actionList) {
    const suit = tileSuit(action.tiles[0]);
    if (!original.has(suit)) original.set(suit, suitShapeValue(hand, suit));
    const loss = original.get(suit) - suitShapeValue(hand, suit, action.tiles);
    if (loss < bestLoss) { best = action; bestLoss = loss; }
  }
  return best;
}

/** 求解一个花色或字牌的最佳面子、搭子组合，避免重复计算重叠牌型。 */
function groupPotential(counts, start, end, allowSequences, tripletValue, memo = new Map()) {
  function visit() {
    let first = start;
    while (first < end && counts[first] === 0) first++;
    if (first === end) return 0;
    // 每种牌最多四张，用五进制编码。三门数牌复用同一张表，字牌另算。
    let key = 0;
    for (let i = start; i < end; i++) key = key * 5 + counts[i];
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

/** 一次决策内复用牌面计数和花色拆分结果。座位、规则和下一次决策之间没有共享状态。 */
function createEvaluation(state, rules) {
  const copyCounts = Array(TILE_KIND_COUNT).fill(0);
  for (const kind of tileKinds(rules)) copyCounts[kind.tile] = kind.copies;
  return {
    state, rules, copyCounts, known: countKnownTiles(state),
    suitedMemo: new Map(), honorMemo: new Map(),
  };
}

/** 用非重叠的面子和搭子估算手牌质量，并温和奖励仍可发展的番型。 */
function handPotential(hand, melds, evaluation) {
  const { state, rules, suitedMemo, honorMemo } = evaluation;
  const wildTile = state.wildTile ?? null;
  const counts = Array(TILE_KIND_COUNT).fill(0);
  let wildCount = 0;
  for (const tile of hand) {
    if (rules.useWildTile && tile === wildTile) wildCount++;
    else if (tile >= 0 && tile < TILE_KIND_COUNT) counts[tile]++;
  }

  let score = wildCount * WILD_TILE_VALUE;
  const favorsPungs = rules.fan.allPungs || rules.fan.singlePiao || rules.fan.doublePiao;
  const tripletValue = SET_VALUE + (favorsPungs ? PUNG_FAN_BONUS : 0);
  for (let suit = 0; suit < 3; suit++) {
    const start = suit * SUIT_SIZE;
    score += groupPotential(counts, start, start + SUIT_SIZE, true, tripletValue, suitedMemo);
  }
  score += groupPotential(counts, 27, TILE_KIND_COUNT, false, tripletValue, honorMemo);

  for (const meld of melds) {
    if (meld.type === MahjongSpecialMeld.HonorBank) score += (meld.slots ?? 0) * SET_VALUE;
    else if (meld.type !== MahjongSpecialMeld.SingleKong && meld.type !== MahjongSpecialMeld.Flower) score += SET_VALUE;
  }

  if (rules.fan.pureFlush || rules.fan.halfFlush || rules.fan.allHonors) {
    const tiles = [...hand, ...melds.flatMap(meld => meld.tiles ?? [])];
    const honors = tiles.some(isHonor);
    const suitCounts = [0, 0, 0];
    for (const tile of tiles) if (isSuited(tile)) suitCounts[Math.floor(tile / SUIT_SIZE)]++;
    const suits = suitCounts.filter(Boolean).length;
    if (suits === 1 && !honors && rules.fan.pureFlush) score += Math.max(...suitCounts) * 0.08;
    if (suits === 1 && honors && rules.fan.halfFlush) score += Math.max(...suitCounts) * 0.06;
    if (!suits && honors && rules.fan.allHonors) score += hand.length * HONOR_FAN_BONUS;
  }
  if (rules.fan.bigThreeDragons > 0) {
    score += counts.slice(31, 34).filter(count => count >= 2).length * HONOR_FAN_BONUS;
  }
  if (rules.fan.bigFourWinds > 0) {
    score += counts.slice(27, 31).filter(count => count >= 2).length * HONOR_FAN_BONUS;
  }
  return score + strategyHandBias(hand, melds, rules, state, counts);
}

/** 计算一张牌对已报听对手的相对危险度；公开可见的所有副本不会被视为危险。 */
function discardRisk(tile, state, known, copyCounts) {
  const readyOpponents = (state.players ?? []).filter(player =>
    player.seat !== state.self?.seat && player.won !== true && player.declaredReady).length;
  if (!readyOpponents) return 0;
  const copies = copyCounts[tile] ?? 0;
  if (!copies) return 0;
  const available = Math.max(0, copies - known[tile]);
  const lateRoundFactor = state.remainingDraws <= 12 ? 1.25 : 1;
  return READY_RISK_VALUE * Math.min(readyOpponents, 2) * available / copies * lateRoundFactor;
}

/** 模拟摸牌或吃碰后弃牌时也要先打缺门。 */
function simulatedDiscards(hand, missingSuit) {
  if (missingSuit) {
    const forced = hand.filter(tile => tileSuit(tile) === missingSuit);
    if (forced.length) return new Set(forced);
  }
  return new Set(hand);
}

/** 以可见余张加权预演一次摸打，将最佳改良期望加在当前牌型估值上。 */
function lookaheadPotential(hand, melds, evaluation) {
  const { state, known, copyCounts } = evaluation;
  const base = handPotential(hand, melds, evaluation);
  const missingSuit = state.players?.[state.self.seat]?.missingSuit;
  const totalAvailable = copyCounts.reduce((sum, copies, tile) =>
    sum + Math.max(0, copies - known[tile]), 0);
  if (!totalAvailable) return base;

  let improvement = 0;
  for (let tile = 0; tile < TILE_KIND_COUNT; tile++) {
    const available = Math.max(0, (copyCounts[tile] ?? 0) - known[tile]);
    if (!available) continue;
    const drawnHand = [...hand, tile];
    let best = -Infinity;
    for (const discard of simulatedDiscards(drawnHand, missingSuit)) {
      const afterDiscard = removeTile(drawnHand, discard);
      best = Math.max(best, handPotential(afterDiscard, melds, evaluation));
    }
    improvement += available * Math.max(0, best - base);
  }
  return base + LOOKAHEAD_WEIGHT * improvement / totalAvailable;
}

/** 为一个弃牌或报听动作计算手牌推进、有效牌、听口质量和防守代价。 */
function discardScore(action, melds, evaluation) {
  const { state, rules, known, copyCounts } = evaluation;
  const hand = removeTile(state.self.hand, action.tile);
  if (!hand) return -Infinity;
  const waitDetails = getMahjongWaitDetails(state, rules, action.tile, action.type === MahjongAction.DeclareReady);
  const liveOuts = waitDetails.reduce((sum, wait) =>
    sum + (wait.canSelfDraw === false && !wait.canRon ? 0 : wait.remaining), 0);
  const waitFan = waitDetails.reduce((sum, wait) =>
    sum + wait.remaining * Math.max(0, wait.minFan ?? 0), 0);
  let score = lookaheadPotential(hand, melds, evaluation);
  if (waitDetails.length && (liveOuts > 0 || rules.scoreMode !== MahjongScoreMode.Riichi || state.remainingDraws <= 4)) {
    score += TENPAI_VALUE + Math.log1p(liveOuts) * 1.2 + Math.log1p(waitFan) * 0.25;
  }
  if (action.type === MahjongAction.DeclareReady) {
    score += READY_VALUE + Math.min(rules.fan.declaredReady, 4) * 0.15;
  }
  return score - discardRisk(action.tile, state, known, copyCounts)
    + strategyDiscardBias(action, rules, state, waitDetails);
}

/** 复制并加入新鸣牌，保留输入鸣牌数组不变。 */
function addMeld(melds, type, tiles, slots = 1) {
  return [...melds, { type, tiles, slots }];
}

/** 为响应吃碰后的手牌选出最佳弃牌，比较是否值得放弃当前手牌结构。 */
function responseCallScore(action, melds, evaluation) {
  const { state, rules, known, copyCounts } = evaluation;
  const hand = [...state.self.hand];
  const missingSuit = state.players?.[state.self.seat]?.missingSuit ?? null;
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
    const payment = rules.kongPayments[action.type]?.amount ?? 0;
    const waits = findWaits(hand, newMelds, rules, state.wildTile ?? null, missingSuit, state.self.waitContext);
    return handPotential(hand, newMelds, evaluation)
      + replacementValue + payment * KONG_PAYMENT_VALUE
      + strategyResponseBias(hand, newMelds, action, rules, state, waits);
  }

  let best = -Infinity;
  const forbidden = rules.scoreMode === MahjongScoreMode.Riichi ? forbiddenDiscards(action, offer.tile) : [];
  for (const discard of simulatedDiscards(hand, missingSuit)) {
    if (forbidden.includes(discard)) continue;
    const afterDiscard = removeTile(hand, discard);
    const waits = findWaits(afterDiscard, newMelds, rules, state.wildTile ?? null, missingSuit, state.self.waitContext);
    const liveOuts = waits.reduce((sum, tile) => sum + Math.max(0, copyCounts[tile] - known[tile]), 0);
    const score = lookaheadPotential(afterDiscard, newMelds, evaluation)
      + (waits.length ? TENPAI_VALUE + Math.log1p(liveOuts) * 1.2 : 0)
      - discardRisk(discard, state, known, copyCounts)
      + strategyResponseBias(afterDiscard, newMelds, action, rules, state, waits);
    best = Math.max(best, score);
  }
  return best - OPEN_CALL_PENALTY;
}

/** 评估本回合暗杠或补杠的替换摸牌和计分收益。 */
function turnKongScore(action, melds, evaluation) {
  const { state, rules, known, copyCounts } = evaluation;
  const hand = [...state.self.hand];
  let newMelds = melds;
  if (isSpecialKongAction(action)) {
    const tiles = action.type === MahjongAction.SingleKong ? [action.tile]
      : action.type === MahjongAction.WindKong ? WIND_TILES : DRAGON_TILES;
    let remaining = [...hand];
    for (const tile of tiles) {
      remaining = removeTile(remaining, tile);
      if (!remaining) return -Infinity;
    }
    newMelds = addMeld(melds, action.type, [...tiles]);
    const payment = rules.kongPayments[action.type]?.amount ?? 0;
    const replacesDraw = action.type !== MahjongAction.DragonKong;
    return handPotential(remaining, newMelds, evaluation)
      + (replacesDraw ? KONG_REPLACEMENT_VALUE : 0) + payment * KONG_PAYMENT_VALUE
      + strategySpecialKongBias(action, state, rules);
  }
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
    ? discardRisk(action.tile, state, known, copyCounts) : 0;
  return handPotential(hand, newMelds, evaluation)
    + KONG_REPLACEMENT_VALUE + payment * KONG_PAYMENT_VALUE - robRisk
    + strategySpecialKongBias(action, state, rules);
}

/** @implements {import("./mahjong_game_bot_container.js").MahjongBot} */
export class MahjongGameBotExample {
  /** @param {import("./mahjong_rules.config.js").MahjongRuleConfig|null} [rules] 已规范化的完整规则。 */
  constructor(rules = null) {
    this.rules = rules;
  }

  /**
   * 有宝牌亮字杠时必杠，否则优先胡牌。
   * 其余操作按手牌推进、有效进张、听口、番型潜力与公开危险度择优。
   * 机器人只使用本家手牌和公开桌面信息。
   * @param {import("./mahjong_game.js").MahjongState} state 本座位可读状态。
   * @returns {import("./mahjong_game.js").MahjongDecision|null} 选定的合法操作。
   */
  chooseAction(state) {
    const actions = state.self?.legalActions ?? [];
    if (!actions.length || state.players?.[state.self.seat]?.won) return null;
    const rules = this.rules ?? createMahjongRules(state.variant);

    if (state.selfDrawOnly) {
      const win = actions.find(action => action.type === MahjongAction.Win);
      if (win) return win;
      return actions.find(action => action.type === MahjongAction.Pass) ?? actions[0];
    }
    if (actions.length === 1) return actions[0];

    const honorBankKong = actions.find(action => action.type === MahjongAction.HonorBankKong);
    if (honorBankKong) return honorBankKong;

    const win = actions.find(action => action.type === MahjongAction.Win);
    if (win) return win;
    const red = actions.find(action => action.type === MahjongAction.SingleKong && action.tile === RED_CENTER);
    if (red && rules.redCenterKong) return red;

    if (state.phase === MahjongPhase.Exchange) return chooseExchange(actions, state.self.hand);
    if (state.phase === MahjongPhase.ChooseSuit) {
      const suit = chooseMissingSuit(state.self.hand);
      return actions.find(action => action.suit === suit) ?? actions[0];
    }

    const fallback = actions.find(action => action.type === MahjongAction.Pass)
      ?? actions.find(action => action.type === MahjongAction.Discard)
      ?? actions[0];

    const melds = state.self.melds ?? state.players?.[state.self.seat]?.melds ?? [];
    const evaluation = createEvaluation(state, rules);
    if (state.phase === MahjongPhase.Response) {
      let bestAction = fallback;
      let bestScore = lookaheadPotential(state.self.hand, melds, evaluation);
      for (const action of actions) {
        if (![MahjongAction.Chi, MahjongAction.Peng, MahjongAction.ExposedKong].includes(action.type)) continue;
        const score = responseCallScore(action, melds, evaluation);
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
        score = discardScore(action, melds, evaluation);
      } else if (action.type === MahjongAction.ConcealedKong || action.type === MahjongAction.AddedKong
        || isSpecialKongAction(action)) {
        score = turnKongScore(action, melds, evaluation);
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
