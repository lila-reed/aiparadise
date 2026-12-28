import { MahjongAction as Action, MahjongScoreMode as Mode } from "./mahjong_constants.js";
import { isJiangTile, isOpenMeld, isPungMeld } from "./mahjong_hand.js";
import { scoreWin } from "./mahjong_score.js";
import { DRAGON_TILES, RED_CENTER, isHonor, isSuited, isTerminal, tileSuit } from "./mahjong_tiles.js";

const SPECIAL_KONG_TYPES = new Set([Action.SingleKong, Action.WindKong, Action.DragonKong]);
const REJECT = -100;
const DEFENSE_DRAWS = 12;
const DRAGON_BONUS = 0.35;
const WIND_BONUS = 0.45;

/** 场风与自风相同时有两番，保留两个相同的牌面。 */
function valueHonors(state) {
  return [...DRAGON_TILES, state?.roundWind, state?.players?.[state.self?.seat]?.seatWind].filter(Number.isInteger);
}

/** 门前着重保留立直、七对与国士路线；重复宝牌指示分别计算。 */
function riichiPotential(hand, melds, counts, state) {
  let score = 0;
  for (const face of state?.doraTiles ?? []) {
    score += 0.55 * (counts[face] + melds.reduce((n, m) => n + m.tiles.filter(t => t === face).length, 0));
  }
  if (!melds.some(isOpenMeld)) score += 0.2;
  for (const tile of valueHonors(state)) {
    if (counts[tile] >= 2) score += isHonor(tile) && DRAGON_TILES.includes(tile) ? DRAGON_BONUS : WIND_BONUS;
  }
  if (!melds.length) {
    const pairs = counts.filter(n => n >= 2).length;
    const orphans = new Set(hand.filter(tile => isHonor(tile) || isTerminal(tile))).size;
    score += Math.max(0, pairs - 4) * 0.85 + Math.max(0, orphans - 8) * 1.5;
  }
  return score;
}

/** 已碰出的二五八不能再作将。单张杠不算开口，也不参与将一色、风一色。 */
function mouthPotential(hand, melds, counts, rules, state) {
  let score = 0;
  const fixed = melds.filter(m => isOpenMeld(m) || isPungMeld(m));
  if (rules.requireOpen && fixed.some(isOpenMeld)) score += 1.1;
  if (rules.require258Pair && counts.some((n, face) => n >= 2 && isJiangTile(face))) score += 1.9;
  const wilds = hand.filter(tile => tile === state?.wildTile).length;
  const tiles = [...hand.filter(tile => tile !== state?.wildTile), ...fixed.flatMap(m => m.tiles)];
  if (rules.allowLooseJiang) score += Math.max(0, tiles.filter(isJiangTile).length + wilds - 7) * 0.65;
  if (rules.allowLooseHonors) score += Math.max(0, tiles.filter(isHonor).length + wilds - 7) * 0.65;
  // 通用搭子估值已计入每张万能牌；超过小胡限额时不重复奖励。
  if (wilds) score += Math.min(wilds, rules.maxWildForSmallWin) * 0.9;
  return score;
}

/** 按有效规则评估手牌。开门、三门齐和刻子要求均可独立关闭。 */
export function strategyHandBias(hand, melds, rules, state, counts) {
  if (rules.scoreMode === Mode.Riichi) return riichiPotential(hand, melds, counts, state);
  let score = rules.scoreMode === Mode.Mouth ? mouthPotential(hand, melds, counts, rules, state) : 0;
  if (rules.requireAllSuits || rules.requireTerminalOrHonor) {
    const faces = [...hand, ...melds.filter(m => isOpenMeld(m) || isPungMeld(m)).flatMap(m => m.tiles)];
    if (rules.requireAllSuits) score += new Set(faces.filter(isSuited).map(tileSuit)).size * 1.4;
    if (rules.requireTerminalOrHonor && faces.some(tile => isTerminal(tile) || isHonor(tile))) score += 1.3;
  }
  if (rules.requirePung) {
    const pungs = melds.filter(isPungMeld).length + counts.filter(count => count >= 3).length;
    if (pungs) score += 1.2 + pungs * 0.25;
    if (rules.dragonPairAsPung && DRAGON_TILES.some(tile => counts[tile] === 2)) score += pungs ? 0.2 : 0.9;
  }
  return score;
}

/** 对立直者优先打现物。牌山已尽或听口全枯时保留默听，避免白交供托。 */
export function strategyDiscardBias(action, rules, state, waits) {
  if (rules.scoreMode === Mode.Mouth) {
    return waits.some(wait => wait.remaining && wait.bigCount > 0) ? 1.6 : 0;
  }
  if (rules.scoreMode !== Mode.Riichi) return 0;
  let score = 0;
  const ready = state.players.filter(p => p.seat !== state.self.seat && !p.won && p.declaredReady);
  const late = state.remainingDraws <= DEFENSE_DRAWS;
  for (const opponent of ready) {
    const safe = (opponent.discardHistory ?? opponent.discards).includes(action.tile);
    score += safe ? (late ? 2.5 : 1.4) : -0.35;
  }
  if (action.type === Action.DeclareReady) {
    const live = waits.filter(wait => wait.remaining > 0);
    if (!live.length || !state.remainingDraws) return REJECT;
    const outs = live.reduce((sum, wait) => sum + wait.remaining, 0);
    if (live.every(wait => !wait.canRon) && (late || outs <= 2)) return REJECT;
    // 已有高番且受入狭窄时可以默听，尤其是有其他立直者时。
    if (live.every(wait => wait.minFan >= 6) && (late || ready.length)) return REJECT;
    score += Math.log1p(outs) * 0.32 + Math.min(live.length, 3) * 0.18;
  }
  return score;
}

/** 已听时由同一计分器核验副露后有役。未听时寻找役牌、断幺、染手或对对和方向。 */
function openYaku(hand, melds, rules, state, waits) {
  if (waits.length) {
    return waits.some(winningTile => scoreWin([...hand, winningTile], melds, rules, null, {
      winningTile, seatWind: state.players[state.self.seat].seatWind, roundWind: state.roundWind,
    }));
  }
  const faces = [...hand, ...melds.flatMap(m => m.tiles)];
  if (valueHonors(state).some(tile => faces.filter(face => face === tile).length >= 3)) return true;
  if (rules.openTanyao && faces.every(tile => isSuited(tile) && !isTerminal(tile))) return true;
  if (new Set(faces.filter(isSuited).map(tileSuit)).size <= 1) return true;
  return melds.every(isPungMeld) && melds.length + [...new Set(hand)].filter(tile =>
    hand.filter(face => face === tile).length >= 2).length >= 4;
}

/** 比较副露前后的进度。武汉优先完成首次开口，东北优先补刻，日麻避免无役副露。 */
export function strategyResponseBias(hand, melds, action, rules, state, waits) {
  if (rules.scoreMode === Mode.Riichi && !openYaku(hand, melds, rules, state, waits)) return REJECT;
  const before = state.self.melds ?? state.players[state.self.seat].melds;
  let score = rules.requireOpen && !before.some(isOpenMeld) ? 1.5 : 0;
  if (rules.requirePung && isPungMeld(action) && !before.some(isPungMeld)) score += 0.65;
  if (rules.require258Pair && action.type === Action.Peng && isJiangTile(state.offer.tile)
    && !hand.some(tile => isJiangTile(tile) && hand.filter(face => face === tile).length >= 2)) score -= 0.9;
  return score;
}

/** 特殊杠也只从裁判的 legalActions 中选择。 */
export function isSpecialKongAction(action) {
  return SPECIAL_KONG_TYPES.has(action.type);
}

/** 优先补掉不能成牌的红中，保留唯一赖子，超过小胡上限再考虑单杠。 */
export function strategySpecialKongBias(action, state, rules) {
  if (action.type === Action.SingleKong) {
    if (rules.redCenterKong && action.tile === RED_CENTER) return 6;
    const wilds = state.self.hand.filter(tile => tile === state.wildTile).length;
    return wilds > rules.maxWildForSmallWin ? 2.2 : -2.8;
  }
  if (action.type === Action.WindKong) return 1.8;
  if (action.type === Action.DragonKong) return 2.1;
  return 0;
}

