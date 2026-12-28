import { findWaits, isOpenMeld } from "./mahjong_hand.js";
import { scoreWin } from "./mahjong_score.js";
import { MahjongAction, MahjongScoreMode, MahjongSpecialMeld } from "./mahjong_constants.js";
import { isOpeningPhase } from "./mahjong_opening.js";
import { TILE_KIND_COUNT, isHonor, tileKinds } from "./mahjong_tiles.js";
import { withoutTile } from "./mahjong_turn.js";

/** 返回普通弃牌后能听牌的合法牌面，即使规则关闭了报听。 */
export function getMahjongDiscardWaitTiles(state, rules) {
  const self = state?.self;
  const melds = state?.players?.[self?.seat]?.melds;
  if (!rules || !self || !melds || state.players[self.seat].won || isOpeningPhase(state.phase)) return [];
  const missingSuit = state.players?.[self.seat]?.missingSuit ?? null;
  return self.legalActions.filter(action => action.type === MahjongAction.Discard
    && findWaits(withoutTile(self.hand, action.tile), melds, rules, state.wildTile, missingSuit, self.waitContext).length > 0)
    .map(action => action.tile);
}

/**
 * 统计对当前玩家可见的实体牌。弃牌仅使用尚未被鸣牌取走的 discards，避免重复扣除 discardHistory。
 * @param {object} state MahjongGame 状态快照。
 * 预演摸切时弃掉的牌也已知，始终按原快照里的完整手牌统计。暗杠的空牌面不计入。
 * @returns {number[]} 按可成牌的牌面编号记录本家可见的实体张数。
 */
export function countKnownTiles(state) {
  const known = Array(TILE_KIND_COUNT).fill(0);
  const add = tile => {
    if (Number.isInteger(tile) && tile >= 0 && tile < TILE_KIND_COUNT) known[tile]++;
  };
  state.self?.hand?.forEach(add);
  for (const player of state.players ?? []) {
    for (const tile of player.discards ?? []) add(tile);
    for (const meld of player.melds ?? []) {
      for (const tile of meld.tiles ?? []) add(tile);
    }
  }
  add(state.indicatorTile ?? state.self?.waitContext?.indicatorTile);
  state.doraIndicators?.forEach(add);
  return known;
}

/**
 * 计算本家当前听口、剩余可见张数和该口最低可得番数。此函数只读取输入快照。
 * @param {object} state MahjongGame 状态快照。
 * @param {import("./mahjong_rules.config.js").MahjongRuleConfig} rules 当前对局规则。
 * @param {number|null} [discardTile] 预演的弃牌。
 * @param {boolean} [declareReady] 预演弃牌是否同时报听。
 * @returns {{tile:number, remaining:number, minFan:number|null, canRon?:boolean, canSelfDraw?:boolean, bigCount?:number}[]}
 * 按牌面升序给出听口、可见余张和最低番数。立直与开口翻还区分接炮和自摸，开口翻给出大胡项数。
 */
export function getMahjongWaitDetails(state, rules, discardTile = null, declareReady = true) {
  const self = state?.self;
  if (state?.players?.[self?.seat]?.won || isOpeningPhase(state?.phase)) return [];
  const selfMelds = self?.melds ?? state?.players?.[self?.seat]?.melds;
  if (!self || !Array.isArray(self.hand) || !Array.isArray(selfMelds) || !rules) return [];
  const missingSuit = state.players?.[self.seat]?.missingSuit ?? null;
  if (discardTile !== null && !Number.isInteger(discardTile)) return [];

  // 没有预演弃牌时按本次摸牌前的手牌分析，报听后仍使用原来的锁定听口。
  const analysisHand = [...self.hand];
  const remove = discardTile ?? self.drawnTile;
  if (remove != null) {
    const index = analysisHand.lastIndexOf(remove);
    if (index < 0) return [];
    analysisHand.splice(index, 1);
  }

  const waitContext = self.waitContext ?? {};
  const waits = discardTile === null && Array.isArray(self.waits)
    ? [...self.waits]
    : findWaits(analysisHand, selfMelds, rules, state.wildTile ?? null, missingSuit, waitContext);
  if (!waits.length) return [];
  const known = countKnownTiles(state);
  const copies = new Map(tileKinds(rules).map(({ tile, copies: count }) => [tile, count]));
  const riichi = rules.scoreMode === MahjongScoreMode.Riichi;
  // 通用番表允许调用方比较假设报听与普通弃牌。立直还须符合门前限制。
  const declaring = discardTile !== null && declareReady && (!riichi || (rules.allowReady && !selfMelds.some(isOpenMeld)));
  const declared = self.waits != null;
  const furiten = riichi && (discardTile === null ? self.furiten
    : waits.some(tile => tile === discardTile || state.players?.[self.seat]?.discardHistory?.includes(tile)));
  const contextBase = {
    ...waitContext,
    doubleRiichi: waitContext.doubleRiichi || (declaring && waitContext.canDoubleRiichi),
    discardedWilds: (waitContext.discardedWilds ?? 0) + Number(discardTile !== null && discardTile === state.wildTile),
    ippatsu: false,
    missingSuit,
    declaredReady: declaring || declared,
    heavenlyReady: (declared && waitContext.heavenlyReady) || (declaring && waitContext.beforeFirstDiscard),
    readyAfter: declaring ? waitContext.pendingReadyAfter ?? null : declared ? waitContext.readyAfter ?? null : null,
  };
  const hasHonorBank = selfMelds.some(meld => meld.type === MahjongSpecialMeld.HonorBank);
  const wildTile = state.wildTile ?? null;

  return waits.sort((a, b) => a - b).map(tile => {
    const remaining = Math.max(0, (copies.get(tile) ?? 0) - (known[tile] ?? 0));
    const winningHand = [...analysisHand, tile];
    const ron = furiten ? null : scoreWin(winningHand, selfMelds, rules, wildTile, {
      ...contextBase, winningTile: tile, selfDraw: false, robKong: false, afterKong: false, lastDraw: false,
    });
    const movedToHonorBank = hasHonorBank && isHonor(tile) && tile !== wildTile;
    const selfDraw = movedToHonorBank ? null
      : scoreWin(winningHand, selfMelds, rules, wildTile, {
        ...contextBase, winningTile: tile, selfDraw: true, robKong: false, afterKong: false, lastDraw: false,
      });
    return {
      tile, remaining, minFan: ron && selfDraw ? Math.min(ron.fan, selfDraw.fan) : (ron ?? selfDraw)?.fan ?? null,
      ...(riichi || rules.scoreMode === MahjongScoreMode.Mouth || rules.blockWildCalls
        ? { canRon: !!ron, canSelfDraw: !!selfDraw } : {}),
      ...(rules.scoreMode === MahjongScoreMode.Mouth
        ? { bigCount: Math.max(ron?.bigCount ?? 0, selfDraw?.bigCount ?? 0) } : {}),
    };
  });
}
