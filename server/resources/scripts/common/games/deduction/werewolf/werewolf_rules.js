/** 狼人杀支持的玩家人数。 */
export const WEREWOLF_MIN_PLAYERS = 6;
export const WEREWOLF_MAX_PLAYERS = 12;

/** 默认板型人数。 */
export const WEREWOLF_DEFAULT_PLAYERS = WEREWOLF_MIN_PLAYERS;

/** 狼人杀阵营。 */
export const WerewolfFaction = Object.freeze({ Village: "village", Wolves: "wolves" });

/** 狼人杀身份牌。 */
export const WerewolfRole = Object.freeze({
  Werewolf: "werewolf",
  Villager: "villager",
  Seer: "seer",
  Witch: "witch",
  Hunter: "hunter",
  Guard: "guard",
});

/** 公开阶段。夜间各私有步骤统一显示为 Night。 */
export const WerewolfPhase = Object.freeze({
  Ready: "ready",
  Night: "night",
  DayDiscussion: "day_discussion",
  DayVote: "day_vote",
  Hunter: "hunter",
  Finished: "finished",
});

/** 玩法特定的决策类型。 */
export const WerewolfDecisionType = Object.freeze({
  WolfVote: "wolf_vote",
  Guard: "guard",
  Inspect: "inspect",
  Witch: "witch",
  DayVote: "day_vote",
  Hunt: "hunt",
});

/** 女巫可用的两种药。 */
export const WerewolfPotion = Object.freeze({ Save: "save", Poison: "poison" });

/** 发言记录的讨论场景。 */
export const WerewolfSpeechTopic = Object.freeze({ Wolves: "wolves", Day: "day", Runoff: "runoff" });

/** 公开出局记录的来源，夜间出局统一记为 Night。 */
export const WerewolfElimination = Object.freeze({ Night: "night", Exile: "exile", Hunt: "hunt" });

/** 本夜出局情况已经结算的公开行动记录。 */
export const WEREWOLF_NIGHT_RESULT = "night_result";

/** 各人数板型的狼人数量和有技能的好人角色，其余座位为平民。 */
const LINEUPS = {
  6: { wolves: 2, specials: [WerewolfRole.Seer, WerewolfRole.Witch] },
  7: { wolves: 2, specials: [WerewolfRole.Seer, WerewolfRole.Witch, WerewolfRole.Hunter] },
  8: { wolves: 3, specials: [WerewolfRole.Seer, WerewolfRole.Witch, WerewolfRole.Hunter] },
  9: { wolves: 3, specials: [WerewolfRole.Seer, WerewolfRole.Witch, WerewolfRole.Hunter] },
  10: { wolves: 3, specials: [WerewolfRole.Seer, WerewolfRole.Witch, WerewolfRole.Hunter, WerewolfRole.Guard] },
  11: { wolves: 4, specials: [WerewolfRole.Seer, WerewolfRole.Witch, WerewolfRole.Hunter, WerewolfRole.Guard] },
  12: { wolves: 4, specials: [WerewolfRole.Seer, WerewolfRole.Witch, WerewolfRole.Hunter, WerewolfRole.Guard] },
};

/** @typedef {typeof WerewolfRole[keyof typeof WerewolfRole]} WerewolfRoleValue */
/** @typedef {typeof WerewolfFaction[keyof typeof WerewolfFaction]} WerewolfFactionValue */
/** @typedef {typeof WerewolfElimination[keyof typeof WerewolfElimination]} WerewolfEliminationSource */

/**
 * @param {number} playerCount 已校验的板型人数。
 * @returns {WerewolfRoleValue[]} 该板型的身份牌组。
 */
export function createWerewolfDeck(playerCount) {
  const { wolves, specials } = LINEUPS[/** @type {keyof typeof LINEUPS} */ (playerCount)];
  return [
    ...Array(wolves).fill(WerewolfRole.Werewolf),
    ...specials,
    ...Array(playerCount - wolves - specials.length).fill(WerewolfRole.Villager),
  ];
}

/**
 * @param {WerewolfRoleValue} role 玩家身份。
 * @returns {WerewolfFactionValue} 所属阵营。
 */
export function getWerewolfFaction(role) {
  return role === WerewolfRole.Werewolf ? WerewolfFaction.Wolves : WerewolfFaction.Village;
}

/**
 * @param {{ value: string|boolean|null }[]} votes 已收齐的票，null 为弃票。
 * @param {readonly string[]} targetIds 按座位顺序排列的候选玩家。
 * @returns {string[]} 得票最高的候选，没有有效票时为空。
 */
export function getHighestVotedIds(votes, targetIds) {
  const counts = targetIds.map((id) => votes.filter(({ value }) => value === id).length);
  const max = Math.max(0, ...counts);
  return max === 0 ? [] : targetIds.filter((_, index) => counts[index] === max);
}
