import { PokerRank } from "../../../common/games/poker/poker_cards.js";
import { HuolongPhase } from "../../../common/games/poker/huolong/index.js";
import {
  createHuolongDeck, getHuolongCard, getHuolongCardPoints, getHuolongPower, getHuolongSuit,
  HUOLONG_PLAYER_COUNT, HUOLONG_TRUMP_SUIT, isHuolongJoker, requireHuolongJokerPlanting, requireHuolongPlay,
  resolveHuolongTrick,
} from "../../../common/games/poker/huolong/huolong_rules.js";
import { COMMAND } from "./poker_page_config.js";

const RANK_LABELS = { [PokerRank.Jack]: "J", [PokerRank.Queen]: "Q", [PokerRank.King]: "K", [PokerRank.Ace]: "A" };
const POINT_DISCARD_PRIORITY = [
  { rank: PokerRank.Ten, copies: 1 },
  { rank: PokerRank.King, copies: 1 },
  { rank: PokerRank.Ten, copies: 2 },
  { rank: PokerRank.King, copies: 2 },
  { rank: PokerRank.Five, copies: 1 },
  { rank: PokerRank.Five, copies: 2 },
];

/** 返回垫分优先级，同档按牌力选小牌。 */
function pointDiscardPriority(id, groups, trumpRank) {
  const { faceId, rank } = getHuolongCard(id);
  const copies = groups.get(faceId).length;
  if (!(rank === PokerRank.King && trumpRank === PokerRank.Ace)) {
    const priority = POINT_DISCARD_PRIORITY.findIndex((entry) => entry.rank === rank && entry.copies === copies);
    if (priority >= 0) return priority;
  }
  return POINT_DISCARD_PRIORITY.length + Number(getHuolongCardPoints(id) > 0);
}

/** 按牌面顺序取下一组合法跟牌，同牌面的不同副本视为同一个选项。 */
function nextOrderedFollow(ordered, constraint, selected) {
  const { cardCount, matchingCardIds, requiredMatchingCount } = constraint;
  const matching = new Set(matchingCardIds);
  const faces = ordered.map((id) => getHuolongCard(id).faceId);

  /** 从给定位置向后贪心补足同花色牌和垫牌。 */
  function fill(start, follow, discard) {
    const result = [];
    for (let index = start; index < ordered.length && (follow || discard); index += 1) {
      const id = ordered[index];
      if (matching.has(id)) {
        if (!follow) continue;
        follow -= 1;
      } else {
        if (!discard) continue;
        discard -= 1;
      }
      result.push(id);
    }
    return follow || discard ? null : result;
  }

  const first = () => fill(0, requiredMatchingCount, cardCount - requiredMatchingCount) ?? [];
  if (selected.length !== cardCount) return first();
  const counts = new Map();
  for (const id of selected) {
    const { faceId } = getHuolongCard(id);
    counts.set(faceId, (counts.get(faceId) ?? 0) + 1);
  }
  const previous = [];
  for (const [index, face] of faces.entries()) {
    const count = counts.get(face);
    if (!count) continue;
    previous.push(index);
    counts.set(face, count - 1);
  }
  if (previous.length !== cardCount) return first();

  // 从末张往前找第一个能换大的位置，再用最小的合法组合补齐。
  let follow = 0;
  let discard = 0;
  for (let pivot = previous.length - 1; pivot >= 0; pivot -= 1) {
    const index = previous[pivot];
    if (matching.has(ordered[index])) follow += 1;
    else discard += 1;
    for (let next = index + 1; next < ordered.length; next += 1) {
      if (faces[next] === faces[index]) continue;
      const follows = matching.has(ordered[next]);
      if (follows ? !follow : !discard) continue;
      const tail = fill(next + 1, follow - Number(follows), discard - Number(!follows));
      if (tail) return [...previous.slice(0, pivot).map((offset) => ordered[offset]), ordered[next], ...tail];
    }
  }
  return first();
}

/** 估算末家可能用来争墩的最大分牌牌力，忽略主点数分牌。 */
function highestHintPointThreat(state, trump) {
  const { self, currentTrick, completedTricks, rules, bottomCards } = state;
  const { leadSuit, cardCount } = self.playConstraint;
  const seen = new Set([...self.hand, ...(self.bottomCards ?? []), ...bottomCards]);
  for (const plays of [...completedTricks.map(({ plays }) => plays), currentTrick]) {
    for (const { cardIds } of plays) for (const id of cardIds) seen.add(id);
  }
  const counts = new Map();
  let highest = 0;
  for (const id of createHuolongDeck(rules.deckCount)) {
    if (seen.has(id) || !getHuolongCardPoints(id)) continue;
    const { faceId, rank } = getHuolongCard(id);
    const suit = getHuolongSuit(id, trump);
    if (rank === trump.rank || (suit !== leadSuit && suit !== HUOLONG_TRUMP_SUIT)) continue;
    const count = (counts.get(faceId) ?? 0) + 1;
    counts.set(faceId, count);
    if (count === cardCount) highest = Math.max(highest, getHuolongPower(id, trump));
  }
  return highest;
}

/** 循环选择顺序已排好的同面牌组，匹配手动选中的任意副本。 */
function nextUniformPlay(ordered, selected) {
  const face = getHuolongCard(selected[0])?.faceId;
  const previous = face && selected.every((id) => getHuolongCard(id)?.faceId === face)
    ? ordered.findIndex((cards) => cards.length === selected.length && getHuolongCard(cards[0]).faceId === face)
    : -1;
  return ordered[(previous + 1) % ordered.length];
}

/** 根据领先方和行动位置提示合法出牌，相同阶段再次点击可切换候选。 */
export function hintHuolongPlay(state, selected) {
  const { self, currentTrick, trumpSuit, trumpRank, rules, players } = state;
  const trump = { suit: trumpSuit, rank: trumpRank, constantTrumpTwo: rules.constantTrumpTwo };
  const { cardCount, matchingCardIds, requiredMatchingCount, leadGroups } = self.playConstraint;
  const power = (id) => getHuolongPower(id, trump);
  const groups = new Map();
  for (const id of self.hand) {
    const { faceId } = getHuolongCard(id);
    if (!groups.has(faceId)) groups.set(faceId, []);
    groups.get(faceId).push(id);
  }
  const eligible = (cards) => {
    try {
      requireHuolongPlay(self.hand, cards, currentTrick, trump);
    } catch (error) {
      if (error instanceof RangeError) return false;
      throw error;
    }
    return true;
  };
  const candidates = cardCount === null ? leadGroups : [...groups.values()]
    .filter((group) => group.length >= cardCount)
    .map((group) => group.slice(0, cardCount));
  const ordered = candidates.filter(eligible).sort((a, b) => power(b[0]) - power(a[0]) || b.length - a.length);
  const chosen = [...selected];
  if (currentTrick.length) {
    const current = resolveHuolongTrick(currentTrick, trump);
    const ownTeam = players.find(({ playerId }) => playerId === self.playerId)?.teamIndex;
    const teammateLeading = players.some(({ playerId, teamIndex }) => playerId === current.winnerId && teamIndex === ownTeam);
    const isLast = currentTrick.length === HUOLONG_PLAYER_COUNT - 1;
    const wins = (cards) => resolveHuolongTrick(
      [...currentTrick, { playerId: self.playerId, cardIds: cards }], trump,
    ).winnerId === self.playerId;
    // 混牌无法赢墩，只需检查同面牌组。
    const winners = ordered.filter(wins).sort((a, b) => power(a[0]) - power(b[0]));
    const ascending = (a, b) => power(a) - power(b) || getHuolongCard(a).faceId.localeCompare(getHuolongCard(b).faceId);
    const previous = chosen.length && eligible(chosen) ? chosen : [];
    if (isLast && teammateLeading) {
      const discardOrder = [...self.hand].sort((a, b) =>
        pointDiscardPriority(a, groups, trumpRank) - pointDiscardPriority(b, groups, trumpRank) || ascending(a, b));
      const preferred = discardOrder.filter((id) => pointDiscardPriority(id, groups, trumpRank) <= POINT_DISCARD_PRIORITY.length);
      const previousDiscard = previous.length && !wins(previous) ? previous : [];
      for (const pool of [preferred, discardOrder]) {
        let cards = nextOrderedFollow(pool, self.playConstraint, previousDiscard);
        for (let attempt = 0; attempt <= winners.length && cards.length; attempt += 1) {
          if (!wins(cards)) return cards;
          cards = nextOrderedFollow(pool, self.playConstraint, cards);
        }
      }
    }
    if (!teammateLeading && !winners.length) {
      return nextOrderedFollow([...self.hand].sort(ascending), self.playConstraint, previous);
    }
    if (isLast && winners.length) {
      const scoring = winners.find(([card]) => getHuolongCardPoints(card) > 0);
      const preferred = scoring ? [scoring, ...winners.filter((cards) => cards !== scoring)] : winners;
      return nextUniformPlay(preferred, previous);
    }
    if (currentTrick.length === HUOLONG_PLAYER_COUNT - 2 && currentTrick.at(-1).playerId === current.winnerId
      && current.points === 0 && winners.length) {
      const threat = highestHintPointThreat(state, trump);
      const blocker = winners.find(([card]) => power(card) > threat);
      if (blocker) return nextUniformPlay([blocker, ...ordered.filter((cards) => cards !== blocker)], previous);
    }
  }
  if (ordered.length) {
    const face = getHuolongCard(chosen[0])?.faceId;
    return face && chosen.every((id) => getHuolongCard(id)?.faceId === face) && eligible(chosen)
      ? ordered.find((cards) => power(cards[0]) < power(chosen[0])) ?? ordered[0]
      : ordered[0];
  }

  const matching = new Set(matchingCardIds);
  const isSingle = (id) => groups.get(getHuolongCard(id).faceId).length === 1;
  const noPoints = (id) => getHuolongCardPoints(id) === 0;
  const tiers = [
    (id) => noPoints(id) && isSingle(id),
    (id) => noPoints(id) && groups.get(getHuolongCard(id).faceId).length <= 2,
    (id) => groups.get(getHuolongCard(id).faceId).length <= 2,
    () => true,
  ];
  const sorted = [...self.hand].sort((a, b) => power(a) - power(b));
  for (const allowed of tiers) {
    const pool = sorted.filter(allowed);
    const follow = pool.filter((id) => matching.has(id)).slice(0, requiredMatchingCount);
    const fill = pool.filter((id) => !matching.has(id)).slice(0, cardCount - requiredMatchingCount);
    if (follow.length === requiredMatchingCount && follow.length + fill.length === cardCount) {
      return [...follow, ...fill];
    }
  }
  return [];
}

/** @param {number|null|undefined} rank 主点数或等级。 */
export function formatHuolongRank(rank) {
  return rank == null ? "—" : RANK_LABELS[rank] ?? String(rank);
}

/** @param {number} teamIndex 对家组成的队伍编号。 */
export function huolongTeamName(teamIndex) {
  return teamIndex === 0 ? "南北队" : "东西队";
}

/** @param {import("../../../common/games/poker/huolong/huolong_types.js").HuolongState} state 座位的摸牌快照。 */
export function declarationWindow(state) {
  const jokerCount = state.pendingDeclaration?.jokerCount ?? state.declaration?.jokerCount ?? 0;
  return `${state.dealNumber}:${state.self.hand.length}:${jokerCount}`;
}

/**
 * @param {import("../../../common/games/poker/huolong/huolong_types.js").HuolongState} state 牌桌公开状态。
 * @param {(id: string) => string} nameFor 座位显示名查询。
 * @param {boolean} waitingForDeclaration 是否暂停等待本地玩家。
 */
export function describeHuolongTurn(state, nameFor, waitingForDeclaration) {
  const name = state.currentPlayerId ? nameFor(state.currentPlayerId) : "等待操作";
  switch (state.phase) {
    case HuolongPhase.Drawing:
      if (waitingForDeclaration) return { title: "可亮王定主", note: "亮王，或继续摸牌" };
      return {
        title: name,
        note: state.pendingDeclaration
          ? `${nameFor(state.pendingDeclaration.playerId)}已亮 ${state.pendingDeclaration.jokerCount} 张大王，等待定花色`
          : "自动摸牌中",
      };
    case HuolongPhase.Redeal: return { title: "等待重发", note: "本次发牌未定出主花色" };
    case HuolongPhase.ReturningBottom: return { title: name, note: `庄家扣回 ${state.bottomSize} 张底牌` };
    case HuolongPhase.PlantingJokers: return { title: name, note: "可栽王或跳过" };
    case HuolongPhase.TakingBottom: return { title: name, note: "从同点候选牌中选回底牌" };
    case HuolongPhase.RoundEnded:
      return { title: "本局结束", note: `下一局由${nameFor(state.lastRound.nextDealerId)}坐庄` };
    case HuolongPhase.GameOver: return { title: "整场结束", note: `${huolongTeamName(state.winningTeamIndex)}升到 2` };
    default: return { title: name, note: state.currentTrick.length ? "待跟牌" : "本墩首引" };
  }
}

/**
 * @param {import("../../../common/games/poker/huolong/huolong_types.js").HuolongState} state 本地玩家的状态。
 * @param {Set<string>} selected 正在选择的实体牌。
 * @param {(cards: string[]) => boolean} canPlant 栽王合法性查询。
 */
export function huolongSelection(state, selected, canPlant) {
  const { self, phase } = state;
  const ids = [...selected];
  let { hand: cards } = self;
  let selectable = cards;
  let note = "";
  let enabled = false;
  let label = "出牌";
  let title = "";
  if (phase === HuolongPhase.ReturningBottom) {
    label = "确认扣底";
    note = `选择 ${state.bottomSize} 张 · 已选 ${ids.length} 张`;
    const disallowedJoker = (id) => !state.rules.allowJokerPlanting && isHuolongJoker(id);
    selectable = cards.filter((id) => selected.has(id) || !disallowedJoker(id));
    if (ids.length === state.bottomSize) {
      if (ids.some(disallowedJoker)) {
        note = "本场禁止栽王，请换下底牌中的王";
      } else {
        try {
          requireHuolongJokerPlanting(ids);
          enabled = true;
        } catch {
          note = "扣小王时，底牌中须有大王";
        }
      }
      selectable = ids;
    }
  } else if (phase === HuolongPhase.PlantingJokers) {
    label = "确认栽王";
    selectable = cards.filter(isHuolongJoker);
    enabled = canPlant(ids);
    const hasTry = selectable.some((id) => canPlant([id]));
    note = ids.length
      ? enabled ? `已选 ${ids.length} 张王` : "这组王无法栽入底牌"
      : hasTry ? "请选择要栽的王" : "当前手牌无法栽王";
  } else if (phase === HuolongPhase.TakingBottom) {
    const exchange = self.bottomExchange;
    title = "可取回的底牌";
    label = "确认取回";
    cards = exchange.choices;
    enabled = ids.length === exchange.choiceCount;
    note = `选 ${exchange.choiceCount} 张 · 已选 ${ids.length} 张${exchange.required.length ? ` · 另有 ${exchange.required.length} 张自动取回` : ""}`;
    selectable = enabled ? ids : cards;
  } else {
    const { leadGroups, cardCount, matchingCardIds, requiredMatchingCount } = self.playConstraint;
    if (cardCount === null) {
      const group = leadGroups.find((group) => group.includes(ids[0]));
      selectable = group ?? cards;
      enabled = ids.length > 0 && ids.every((id) => selectable.includes(id));
      note = ids.length ? `已选 ${ids.length} 张` : "首引可出单张或多张相同牌面";
    } else {
      const matching = new Set(matchingCardIds);
      const matchingSelected = ids.filter((id) => matching.has(id)).length;
      const otherCount = cardCount - requiredMatchingCount;
      const otherSelected = ids.length - matchingSelected;
      selectable = cards.filter((id) => selected.has(id)
        || (matching.has(id) ? matchingSelected < requiredMatchingCount : otherSelected < otherCount));
      enabled = ids.length === cardCount && matchingSelected === requiredMatchingCount;
      note = `出 ${cardCount} 张 · 同花色 ${matchingSelected}/${requiredMatchingCount} 张`;
    }
  }
  const actions = [{ command: COMMAND.Confirm, label, primary: true, enabled }];
  if (phase === HuolongPhase.PlantingJokers) actions.push({ command: COMMAND.SkipPlanting, label: "不栽王" });
  if (phase === HuolongPhase.Playing) actions.push({ command: COMMAND.Hint, label: "提示" });
  actions.push({ command: COMMAND.Clear, label: "清除选择", enabled: ids.length > 0 });
  return { title, cards, selectable: new Set(selectable), note, actions };
}
