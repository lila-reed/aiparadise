import { findWaits } from "./mahjong_hand.js";
import { scoreWin } from "./mahjong_score.js";
import { MahjongAction, MahjongSpecialMeld } from "./mahjong_constants.js";
import { isHonor, tileKinds } from "./mahjong_tiles.js";
import { withoutTile } from "./mahjong_turn.js";

/** 返回普通弃牌后能听牌的合法牌面，即使规则关闭了报听。 */
export function getMahjongDiscardWaitTiles(state, rules) {
  const self = state?.self;
  const melds = state?.players?.[self?.seat]?.melds;
  if (!rules || !self || !melds) return [];
  return self.legalActions.filter(action => action.type === MahjongAction.Discard
    && findWaits(withoutTile(self.hand, action.tile), melds, rules, state.wildTile).length > 0)
    .map(action => action.tile);
}

/**
 * 统计对当前玩家可见的实体牌。弃牌仅使用尚未被鸣牌取走的 discards，避免重复扣除 discardHistory。
 * @param {object} state MahjongGame 状态快照。
 * @param {number[]} hand 用于计数的当前完整手牌。
 * @param {number|null} discardTile 预演弃牌。
 * @returns {Map<number, number>} 每种已知牌面的实体张数。
 */
function countKnownTiles(state, hand, discardTile) {
  const known = new Map();
  const add = tile => {
    if (Number.isInteger(tile)) known.set(tile, (known.get(tile) ?? 0) + 1);
  };
  hand.forEach(add);
  if (discardTile !== null) add(discardTile);
  for (const player of state.players ?? []) {
    for (const tile of player.discards ?? []) add(tile);
    for (const meld of player.melds ?? []) {
      for (const tile of meld.tiles ?? []) add(tile);
    }
  }
  add(state.self?.waitContext?.indicatorTile);
  return known;
}

/**
 * 计算本家当前听口、剩余可见张数和该口最低可得番数。此函数只读取输入快照。
 * @param {object} state MahjongGame 状态快照。
 * @param {import("./mahjong_rules.config.js").MahjongRuleConfig} rules 当前对局规则。
 * @param {number|null} [discardTile] 预演的弃牌。
 * @param {boolean} [declareReady] 预演弃牌是否同时报听。
 * @returns {{tile:number, remaining:number, minFan:number|null}[]} 按牌面升序排列的听口详情；锁定听口已无有效拆解时番数为 null。
 */
export function getMahjongWaitDetails(state, rules, discardTile = null, declareReady = true) {
  const self = state?.self;
  const selfMelds = self?.melds ?? state?.players?.[self?.seat]?.melds;
  if (!self || !Array.isArray(self.hand) || !Array.isArray(selfMelds) || !rules) return [];
  if (discardTile !== null && !Number.isInteger(discardTile)) return [];

  const completeHand = [...self.hand];
  let analysisHand = completeHand;
  if (discardTile !== null) {
    const index = analysisHand.lastIndexOf(discardTile);
    if (index < 0) return [];
    analysisHand = analysisHand.slice();
    analysisHand.splice(index, 1);
  } else if (Array.isArray(self.waits)) {
    // 报听后锁定听口不随摸牌变化；完整手牌仍用于已知牌统计。
    analysisHand = completeHand;
    if (self.drawnTile !== null && self.drawnTile !== undefined) {
      const index = analysisHand.lastIndexOf(self.drawnTile);
      if (index >= 0) {
        analysisHand = analysisHand.slice();
        analysisHand.splice(index, 1);
      }
    }
  } else if (self.drawnTile !== null && self.drawnTile !== undefined) {
    // 非报听玩家在摸牌回合分析其摸牌前的形状，但仍把摸入牌计入可见牌。
    const index = analysisHand.lastIndexOf(self.drawnTile);
    if (index >= 0) {
      analysisHand = analysisHand.slice();
      analysisHand.splice(index, 1);
    }
  }

  const waits = discardTile === null && Array.isArray(self.waits)
    ? [...self.waits]
    : findWaits(analysisHand, selfMelds, rules, state.wildTile ?? null);
  const knownHand = discardTile === null ? completeHand : analysisHand;
  const known = countKnownTiles(state, knownHand, discardTile);
  const copies = new Map(tileKinds(rules).map(({ tile, copies: count }) => [tile, count]));
  const waitContext = self.waitContext ?? {};
  const declaring = discardTile !== null && declareReady;
  const declared = self.waits != null;
  const contextBase = {
    ...waitContext,
    declaredReady: declaring || declared,
    heavenlyReady: (declared && waitContext.heavenlyReady) || (declaring && waitContext.beforeFirstDiscard),
    readyAfter: declaring ? waitContext.pendingReadyAfter ?? null : declared ? waitContext.readyAfter ?? null : null,
  };
  const hasHonorBank = selfMelds.some(meld => meld.type === MahjongSpecialMeld.HonorBank);
  const wildTile = state.wildTile ?? null;

  return waits.sort((a, b) => a - b).map(tile => {
    const remaining = Math.max(0, (copies.get(tile) ?? 0) - (known.get(tile) ?? 0));
    const winningHand = [...analysisHand, tile];
    const ron = scoreWin(winningHand, selfMelds, rules, wildTile, {
      ...contextBase, winningTile: tile, selfDraw: false, robKong: false, afterKong: false, lastDraw: false,
    });
    const movedToHonorBank = hasHonorBank && isHonor(tile) && tile !== wildTile;
    const selfDraw = movedToHonorBank ? null
      : scoreWin(winningHand, selfMelds, rules, wildTile, {
        ...contextBase, winningTile: tile, selfDraw: true, robKong: false, afterKong: false, lastDraw: false,
      });
    return { tile, remaining, minFan: ron && selfDraw ? Math.min(ron.fan, selfDraw.fan) : (ron ?? selfDraw)?.fan ?? null };
  });
}
