/** 阿瓦隆支持的玩家人数。 */
export const AVALON_MIN_PLAYERS = 5;
export const AVALON_MAX_PLAYERS = 10;

/** 默认按五人基础版开局。 */
export const AVALON_DEFAULT_PLAYERS = AVALON_MIN_PLAYERS;

/** 连续拒绝五支队伍时，邪恶阵营获胜。 */
export const AVALON_REJECTION_LIMIT = 5;

/** 任一阵营需达成的成功或失败任务数。 */
export const AVALON_QUEST_WIN_COUNT = 3;

/** 七人及以上的第四轮任务需要两张失败票。 */
const DOUBLE_FAIL_MIN_PLAYERS = 7;
const DOUBLE_FAIL_QUEST = 4;

/** 阿瓦隆阵营。 */
export const AvalonFaction = Object.freeze({ Good: "good", Evil: "evil" });

/** 阿瓦隆身份牌。 */
export const AvalonRole = Object.freeze({
  Merlin: "merlin",
  Percival: "percival",
  LoyalServant: "loyal_servant",
  Assassin: "assassin",
  Morgana: "morgana",
  Mordred: "mordred",
  Oberon: "oberon",
  Minion: "minion",
});

/** 旁观者可见的对局阶段。 */
export const AvalonPhase = Object.freeze({
  Ready: "ready",
  TeamDiscussion: "team_discussion",
  TeamProposal: "team_proposal",
  TeamVote: "team_vote",
  Quest: "quest",
  Assassination: "assassination",
  Finished: "finished",
});

/** 玩法特定的决策类型。共同发言决策见 DEDUCTION_SPEAK。 */
export const AvalonDecisionType = Object.freeze({
  ProposeTeam: "propose_team",
  TeamVote: "team_vote",
  QuestVote: "quest_vote",
  Assassinate: "assassinate",
});

/** 发言记录的讨论场景。 */
export const AvalonSpeechTopic = Object.freeze({ Team: "team", Assassination: "assassination" });

/** 按玩家人数排列的邪恶人数与任务队伍大小。 */
const SETUPS = {
  5: { evil: 2, teamSizes: [2, 3, 2, 3, 3] },
  6: { evil: 2, teamSizes: [2, 3, 4, 3, 4] },
  7: { evil: 3, teamSizes: [2, 3, 3, 4, 4] },
  8: { evil: 3, teamSizes: [3, 4, 4, 5, 5] },
  9: { evil: 3, teamSizes: [3, 4, 4, 5, 5] },
  10: { evil: 4, teamSizes: [3, 4, 4, 5, 5] },
};

/** @typedef {typeof AvalonRole[keyof typeof AvalonRole]} AvalonRoleValue */
/** @typedef {typeof AvalonFaction[keyof typeof AvalonFaction]} AvalonFactionValue */
/** @typedef {typeof AvalonRole.Percival|typeof AvalonRole.Morgana|typeof AvalonRole.Mordred|typeof AvalonRole.Oberon} AvalonOptionalRole */

/** @type {readonly AvalonOptionalRole[]} 可替换普通阵营牌的附加身份。 */
const OPTIONAL_ROLES = [AvalonRole.Percival, AvalonRole.Morgana, AvalonRole.Mordred, AvalonRole.Oberon];

/**
 * @param {AvalonRoleValue} role 身份牌。
 * @returns {AvalonFactionValue} 角色所属阵营。
 */
export function getAvalonFaction(role) {
  return role === AvalonRole.Merlin || role === AvalonRole.Percival || role === AvalonRole.LoyalServant
    ? AvalonFaction.Good
    : AvalonFaction.Evil;
}

/**
 * @param {number} playerCount 玩家人数。
 * @param {readonly AvalonOptionalRole[]} optionalRoles 额外角色，替换对应阵营的普通角色。
 * @returns {AvalonRoleValue[]} 该局身份牌组。
 */
export function createAvalonDeck(playerCount, optionalRoles) {
  if (!Array.isArray(optionalRoles) || [...optionalRoles].some((role) => !OPTIONAL_ROLES.includes(role))
    || new Set(optionalRoles).size !== optionalRoles.length) {
    throw new TypeError("阿瓦隆附加角色必须有效且不重复。");
  }
  const good = [AvalonRole.Merlin, ...optionalRoles.filter((role) => getAvalonFaction(role) === AvalonFaction.Good)];
  const evil = [AvalonRole.Assassin, ...optionalRoles.filter((role) => getAvalonFaction(role) === AvalonFaction.Evil)];
  const evilCount = SETUPS[/** @type {keyof typeof SETUPS} */ (playerCount)].evil;
  const goodCount = playerCount - evilCount;
  if (good.length > goodCount || evil.length > evilCount) {
    throw new RangeError("阿瓦隆附加角色超出当前人数对应的阵营席位。");
  }
  return [
    ...good,
    ...Array(goodCount - good.length).fill(AvalonRole.LoyalServant),
    ...evil,
    ...Array(evilCount - evil.length).fill(AvalonRole.Minion),
  ];
}

/**
 * @param {number} playerCount 玩家人数。
 * @param {number} questNumber 从 1 开始的任务序号。
 * @returns {{ teamSize: number, failsRequired: number }} 本轮组队和任务结算要求。
 */
export function getAvalonQuestRule(playerCount, questNumber) {
  return {
    teamSize: SETUPS[/** @type {keyof typeof SETUPS} */ (playerCount)].teamSizes[questNumber - 1],
    failsRequired: questNumber === DOUBLE_FAIL_QUEST && playerCount >= DOUBLE_FAIL_MIN_PLAYERS ? 2 : 1,
  };
}
