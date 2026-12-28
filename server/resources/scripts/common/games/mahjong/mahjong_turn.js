import { MahjongAction, MahjongScoreMode, MahjongSpecialMeld } from "./mahjong_constants.js";
import { findWaits, isFixedTriplet, isOpenMeld, isWinningHand } from "./mahjong_hand.js";
import { DRAGON_TILES, RED_CENTER, WIND_TILES, isCallBlocked, isHonor, isSuited, tileSuit } from "./mahjong_tiles.js";

export { MahjongAction };

/** 座位按东、南、西、北依次编号。 */
export const SEAT_COUNT = 4;
/** 顺子和刻子的张数。 */
export const SET_SIZE = 3;
/** 同牌杠的张数。 */
export const KONG_SIZE = 4;
/** 每门数牌的点数个数。 */
const SUIT_SIZE = 9;

/** 报听后只需摸切时保留一秒操作提示。 */
export const MAHJONG_AUTOMATIC_DISCARD_DELAY_MS = 1000;

/** 大同开局亮出的字牌和补出的花牌分开保存，各自有独立的占面子规则。 */
export const HONOR_BANK = MahjongSpecialMeld.HonorBank;
export const FLOWER = MahjongSpecialMeld.Flower;
const TILE_NOT_IN_HAND = "手牌中没有足够的指定牌。";

/** 报听后摸牌且只有摸切一种合法动作时，返回该弃牌。 */
export function getMahjongAutomaticDiscard(state) {
  const self = state?.self;
  if (!Array.isArray(self?.waits) || !Number.isInteger(self.drawnTile)) return null;
  const legalActions = self.legalActions;
  if (!Array.isArray(legalActions) || legalActions.length !== 1) return null;
  const [decision] = legalActions;
  return decision?.type === MahjongAction.Discard && decision.tile === self.drawnTile ? decision : null;
}

/** 四个座位以庄家或出牌者为起点顺次轮转。 */
export function nextSeat(seat, distance = 1) {
  return (seat + distance) % SEAT_COUNT;
}

/** 客户端、联机服务和回放按同一规则匹配动作。换牌比较完整牌组，包括相同牌的张数。 */
export function matchesMahjongDecision(option, value) {
  if (!value || option.type !== value.type || option.tile !== value.tile
    || option.start !== value.start || option.suit !== value.suit) return false;
  if (option.type !== MahjongAction.Exchange) return true;
  if (!Array.isArray(value.tiles) || value.tiles.length !== SET_SIZE || !value.tiles.every(Number.isInteger)) return false;
  const sorted = [...value.tiles].sort((a, b) => a - b);
  return option.tiles.every((tile, index) => tile === sorted[index]);
}

/** 去掉指定张数的相同牌，保留原手牌，供模拟和执行共用。 */
export function withoutTile(hand, tile, count = 1) {
  const rest = [...hand];
  for (let i = 0; i < count; i++) {
    const index = rest.indexOf(tile);
    if (index < 0) throw new RangeError(TILE_NOT_IN_HAND);
    rest.splice(index, 1);
  }
  return rest;
}

/** 只有大同开局亮字能触发后续摸字补牌，碰出的字不能触发。 */
export function honorBank(player) {
  return player.melds.find(meld => meld.type === HONOR_BANK);
}

/** @returns {object} 添加一组固定的碰或杠时使用的鸣牌描述。 */
export function repeatedMeld(type, tile, count, fromSeat) {
  return { type, tiles: Array(count).fill(tile), fromSeat };
}

/** 报听后的明杠和暗杠要逐一比对杠前、杠后的全部胡口。 */
function preservesWaits(player, tile, discardKong, rules, wildTile, context) {
  if (player.waits === null) return true;
  const count = discardKong ? SET_SIZE : KONG_SIZE;
  const type = discardKong ? MahjongAction.ExposedKong : MahjongAction.ConcealedKong;
  const hand = withoutTile(player.hand, tile, count);
  const melds = [...player.melds, repeatedMeld(type, tile, KONG_SIZE, null)];
  const waits = findWaits(hand, melds, rules, wildTile, player.missingSuit ?? null, context);
  if (waits.length !== player.waits.length || waits.some((value, i) => value !== player.waits[i])) return false;
  if (rules.scoreMode !== MahjongScoreMode.Riichi) return true;
  // 立直后的暗杠不能消去原手牌的任一种拆法，包括原本分值较低的拆法。
  return isFixedTriplet(withoutTile(player.hand, tile), player.melds, tile, rules);
}

/** 吃碰后禁食替。除同牌外，用两面搭子吃牌时也不能打另一端。 */
export function forbiddenDiscards(claim, tile) {
  const banned = [tile];
  if (claim.type === MahjongAction.Chi) {
    const other = tile === claim.start ? tile + SET_SIZE : tile === claim.start + 2 ? tile - SET_SIZE : null;
    if (tileSuit(other) === tileSuit(tile)) banned.push(other);
  }
  return banned;
}

/** 副露后必须仍有一张可合法打出的牌，避免接受食替后无法继续。 */
function canDiscardAfterCall(hand, choice, tile, used, riichi) {
  if (!riichi) return true;
  const banned = forbiddenDiscards(choice, tile);
  const rest = used.reduce((tiles, face) => withoutTile(tiles, face), hand);
  return rest.some(face => !banned.includes(face));
}

/** 生成打牌、报听、自摸与各类杠牌选项。首打前可以选择用字宝凑足一副亮字杠。 */
export function turnChoices(player, turn, rules, wildTile, canReplace, beforeFirstDiscard = false, context = {}) {
  const actions = [];
  const riichi = rules.scoreMode === MahjongScoreMode.Riichi;
  const missingSuit = player.missingSuit ?? null;
  const canWin = turn.drawnTile !== null && isWinningHand(player.hand, player.melds, rules, wildTile, missingSuit,
    { ...context, selfDraw: true });
  if (context.selfDrawOnly) {
    if (canWin) actions.push({ type: MahjongAction.Win });
    actions.push({ type: MahjongAction.Pass });
    return actions;
  }
  const distinct = [...new Set(player.hand)].sort((a, b) => a - b);
  const isBankHonor = tile => isHonor(tile) && tile !== wildTile;
  const unbanked = rules.datongHonors && !honorBank(player);
  const honors = unbanked ? player.hand.filter(isBankHonor) : [];
  const wildsNeeded = SET_SIZE - honors.length;
  if (unbanked && beforeFirstDiscard && wildsNeeded > 0 && isHonor(wildTile)
    && player.hand.filter(tile => tile === wildTile).length >= wildsNeeded) {
    actions.push({ type: MahjongAction.HonorBankKong, tiles: [...honors, ...Array(wildsNeeded).fill(wildTile)] });
  }
  const forcedHonors = honors.length > 0;
  const isMissing = tile => rules.requireMissingSuit && missingSuit !== null && tileSuit(tile) === missingSuit;
  const forcedMissingSuit = player.hand.some(isMissing);
  const locked = player.waits !== null;
  const allowReady = rules.allowReady && !locked && (!riichi || !player.melds.some(isOpenMeld));
  for (const tile of distinct) {
    if ((locked && tile !== turn.drawnTile) || (forcedHonors && !isBankHonor(tile))
      || (forcedMissingSuit && !isMissing(tile)) || turn.forbidden?.includes(tile)) continue;
    actions.push({ type: MahjongAction.Discard, tile });
    if (allowReady) {
      const rest = withoutTile(player.hand, tile);
      // 一旦报听，只能摸打。仍有必须先打的字时，不能锁死这张字牌。
      if (forcedHonors && rest.some(isBankHonor)) continue;
      if (findWaits(rest, player.melds, rules, wildTile, missingSuit, context).length) {
        actions.push({ type: MahjongAction.DeclareReady, tile });
      }
    }
  }
  if (canWin) actions.push({ type: MahjongAction.Win });
  if (canReplace && (!rules.kongAfterDrawOnly || turn.drawnTile !== null)) {
    for (const tile of distinct) {
      if (isMissing(tile)) continue;
      if (!locked && ((rules.redCenterKong && tile === RED_CENTER) || (rules.wildKong && tile === wildTile))) {
        actions.push({ type: MahjongAction.SingleKong, tile });
      }
      if (isCallBlocked(tile, rules, wildTile)) continue;
      if (player.hand.filter(value => value === tile).length === KONG_SIZE
        && (!riichi || !locked || tile === turn.drawnTile)
        && preservesWaits(player, tile, false, rules, wildTile, context)) {
        actions.push({ type: MahjongAction.ConcealedKong, tile });
      }
      if ((!locked || !riichi) && (tile === turn.drawnTile || rules.allowDelayedAddedKong)
        && player.melds.some(meld => meld.type === MahjongAction.Peng && meld.tiles[0] === tile)) {
        actions.push({ type: MahjongAction.AddedKong, tile });
      }
    }
    if (!locked && rules.windKong && WIND_TILES.every(tile => distinct.includes(tile))) {
      actions.push({ type: MahjongAction.WindKong });
    }
    if (!locked && rules.dragonKong && DRAGON_TILES.every(tile => distinct.includes(tile))) {
      actions.push({ type: MahjongAction.DragonKong });
    }
  }
  return actions;
}

/** 产生对某张打牌或补杠的应答。宝牌只按本身的牌面参与吃、碰、杠。 */
export function responseChoices(player, offer, seat, rules, wildTile, canReplace, followingSeat = nextSeat(offer.seat), context = {}) {
  const { tile } = offer;
  if (isCallBlocked(tile, rules, wildTile)) return [];
  const actions = [];
  const riichi = rules.scoreMode === MahjongScoreMode.Riichi;
  const missingSuit = player.missingSuit ?? null;
  if (isWinningHand([...player.hand, tile], player.melds, rules, wildTile, missingSuit, { ...context, selfDraw: false })) {
    actions.push({ type: MahjongAction.Win });
  }
  if (offer.type === MahjongAction.Discard && !context.winOnly) {
    const count = player.hand.filter(value => value === tile).length;
    const isMissingSuitTile = rules.requireMissingSuit && missingSuit !== null && tileSuit(tile) === missingSuit;
    if (!isMissingSuitTile && canReplace && count === SET_SIZE && (!riichi || player.waits === null)
      && preservesWaits(player, tile, true, rules, wildTile, context)) {
      actions.push({ type: MahjongAction.ExposedKong });
    }
    if (player.waits === null) {
      const peng = { type: MahjongAction.Peng };
      if (!isMissingSuitTile && count >= 2 && canDiscardAfterCall(player.hand, peng, tile, [tile, tile], riichi)) actions.push(peng);
      if (!isMissingSuitTile && rules.allowChi && seat === followingSeat && isSuited(tile)) {
        const suitStart = tile - tile % SUIT_SIZE;
        const lastStart = Math.min(tile, suitStart + SUIT_SIZE - SET_SIZE);
        for (let start = Math.max(suitStart, tile - SET_SIZE + 1); start <= lastStart; start++) {
          const needed = [start, start + 1, start + 2].filter(value => value !== tile);
          const chi = { type: MahjongAction.Chi, start };
          if (needed.every(value => !isCallBlocked(value, rules, wildTile) && player.hand.includes(value))
            && canDiscardAfterCall(player.hand, chi, tile, needed, riichi)) actions.push(chi);
        }
      }
    }
  }
  if (actions.length) actions.push({ type: MahjongAction.Pass });
  return actions;
}
