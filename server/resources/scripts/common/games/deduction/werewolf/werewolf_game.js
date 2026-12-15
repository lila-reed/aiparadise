import { DeductionGame } from "../deduction_game.js";
import {
  createDeductionPlayerIds, DeductionActionHistory, DeductionBallot, DeductionDiscussion,
  requireDeductionChoice, requireDeductionDeal, shuffleDeductionRoles,
} from "../deduction_rules.js";
import {
  WEREWOLF_DEFAULT_PLAYERS, WEREWOLF_MAX_PLAYERS, WEREWOLF_MIN_PLAYERS, WEREWOLF_NIGHT_RESULT,
  WerewolfDecisionType, WerewolfElimination, WerewolfFaction, WerewolfPhase, WerewolfPotion, WerewolfRole,
  WerewolfSpeechTopic, createWerewolfDeck, getHighestVotedIds, getWerewolfFaction,
} from "./werewolf_rules.js";

/** 标识实时对局和回放的玩法。 */
const GAME_ID = "werewolf";

/** @typedef {import("./werewolf_rules.js").WerewolfRoleValue} WerewolfRoleValue */
/** @typedef {import("./werewolf_rules.js").WerewolfFactionValue} WerewolfFactionValue */
/** @typedef {import("./werewolf_rules.js").WerewolfEliminationSource} WerewolfEliminationSource */
/** @typedef {import("../deduction_game.js").DeductionSetup} DeductionSetup */
/** @typedef {import("../deduction_rules.js").DeductionDecision} DeductionDecision */
/** @typedef {import("../deduction_rules.js").DeductionSpeechRequest} DeductionSpeechRequest */
/** @typedef {typeof WerewolfPhase[keyof typeof WerewolfPhase]} WerewolfPhaseValue */

/** @typedef {{ potion: typeof WerewolfPotion.Save } | { potion: typeof WerewolfPotion.Poison, targetId: string }} WerewolfWitchChoice 用一种药；提交 null 跳过。 */

/** @typedef {{ playerId: string, source: WerewolfEliminationSource }} PendingHunter 需要结算技能的猎人。 */

/**
 * @typedef {{ round: number, playerId: string } & (
 *   { type: typeof WerewolfDecisionType.Inspect, targetId: string, faction: WerewolfFactionValue }
 *   | { type: typeof WerewolfDecisionType.Witch, targetId: string|null, potion: typeof WerewolfPotion[keyof typeof WerewolfPotion]|null }
 *   | { type: typeof WerewolfDecisionType.WolfVote|typeof WerewolfDecisionType.Guard|typeof WerewolfDecisionType.DayVote|typeof WerewolfDecisionType.Hunt, targetId: string|null }
 * )} WerewolfActionRecord 经裁判验证的个人或狼队行动及其私有结果。
 */

/**
 * @typedef {object} WerewolfNightResult
 * @property {typeof WEREWOLF_NIGHT_RESULT} type 夜晚结果事件。
 * @property {null} playerId 裁判发布的全场公开事件。
 * @property {number} round 已结束的夜晚编号。
 * @property {string[]} deadIds 当晚出局的座位，空数组表示平安夜。
 */

/**
 * @typedef {DeductionSpeechRequest
 *   | { id: string, type: typeof WerewolfDecisionType.WolfVote|typeof WerewolfDecisionType.Guard|typeof WerewolfDecisionType.Inspect|typeof WerewolfDecisionType.DayVote|typeof WerewolfDecisionType.Hunt, targetIds: string[], canPass: boolean }
 *   | { id: string, type: typeof WerewolfDecisionType.Witch, wolfVictimId: string|null, saveTargetId: string|null, poisonTargetIds: string[] }} WerewolfRequest 发言或玩法决策请求。
 */

/**
 * @typedef {object} WerewolfPrivateState
 * @property {string} playerId 当前座位。
 * @property {WerewolfRoleValue|null} role 自己的身份。
 * @property {WerewolfFactionValue|null} faction 自己的阵营。
 * @property {string[]} wolfTeammateIds 狼人认识的队友。
 * @property {{ round: number, targetId: string, faction: WerewolfFactionValue }[]} inspections 先知的验人历史。
 * @property {(WerewolfActionRecord|WerewolfNightResult)[]} actionHistory 当前座位可见的行动记录。
 * @property {{ antidote: boolean, poison: boolean }|null} potions 女巫剩余药品。
 * @property {string|null} lastGuardTargetId 守卫上一夜的目标。
 * @property {WerewolfRequest|null} request 当前的合法决策请求。
 */

/**
 * @typedef {object} WerewolfDayVoteResult
 * @property {number} round 投票所在轮次。
 * @property {boolean} runoff 是否为平票加投。
 * @property {{ playerId: string, targetId: string|null }[]} votes 已揭晓的选票。
 * @property {string[]} leadingIds 并列最高票的玩家，无有效票时为空。
 * @property {string|null} exiledId 这一轮放逐的玩家。
 */

/**
 * @typedef {object} WerewolfState
 * @property {WerewolfPhaseValue} phase 公开阶段。
 * @property {number} round 当前夜晚及白天编号，开局前为 0。
 * @property {{ playerId: string, alive: boolean, role: WerewolfRoleValue|null }[]} players 公开玩家数据，终局揭示角色。
 * @property {WerewolfPrivateState|null} self 当前座位视角，旁观时为 null。
 * @property {WerewolfDayVoteResult[]} dayVotes 已揭晓的白天投票。
 * @property {string[]} runoffCandidateIds 当前加投候选。
 * @property {{ round: number, playerId: string, source: WerewolfEliminationSource }[]} eliminations 公开出局记录。
 * @property {WerewolfNightResult[]} nightResults 每个已结算夜晚的公开结果。
 * @property {string|null} hunterId 正在决定是否开枪的猎人。
 * @property {WerewolfFactionValue|null} winner 终局胜方。
 */

/**
 * @typedef {object} WerewolfNight
 * @property {DeductionBallot} wolves 狼人密封票。
 * @property {boolean} guardPending 守卫是否还有待处理的技能。
 * @property {boolean} seerPending 先知是否还有待处理的技能。
 * @property {string|null} guardTargetId 本夜的守护目标。
 * @property {string|null} wolfVictimId 由狼人投票确定的袭击目标。
 * @property {boolean} witchPending 是否正在请求女巫用药。
 */

/**
 * 六至十二人狼人杀。好人须放逐或击杀全部狼人，狼人存活数达到好人存活数即获胜。
 * 白天平票加投一次。女巫每夜最多使用一种药，解药不可救自己，猎人中毒时不能开枪。
 * 守护与解药都能阻止袭击，狼人投票平票时当夜没有袭击目标。
 * @extends {DeductionGame<WerewolfState>}
 */
export class WerewolfGame extends DeductionGame {
  /**
   * @param {object} [options] 初始配置。
   * @param {readonly string[]} [options.playerIds] 按座位排列的玩家标识。
   * @param {() => number} [options.random] 发牌随机源。
   */
  constructor({ playerIds = createDeductionPlayerIds(WEREWOLF_DEFAULT_PLAYERS), random = Math.random } = {}) {
    super({
      gameId: GAME_ID, playerIds, minPlayers: WEREWOLF_MIN_PLAYERS, maxPlayers: WEREWOLF_MAX_PLAYERS, random,
      createRules: (ids) => new WerewolfRules(ids),
    });
  }
}

/** 狼人杀的夜间技能、白天放逐以及终局裁判。 */
class WerewolfRules {
  /** 管理狼人私聊与白天公聊。 */
  discussion = new DeductionDiscussion();
  /** @type {readonly string[]} 固定座位。 */
  #ids;
  /** @type {WerewolfRoleValue[]} 板型身份牌。 */
  #deck;
  /** @type {Map<string, WerewolfRoleValue>} 发出的身份牌。 */
  #roles = new Map();
  /** @type {Set<string>} 存活的玩家。 */
  #alive;
  /** @type {WerewolfPhaseValue} 公开阶段。 */
  #phase = WerewolfPhase.Ready;
  /** 白天与紧邻的前一夜使用相同轮次。 */
  #round = 0;
  /** @type {WerewolfNight|null} 夜间行动和结算数据。 */
  #night = null;
  /** @type {DeductionActionHistory<WerewolfActionRecord|WerewolfNightResult>} 技能、选票及公开夜晚结果。 */
  #actionHistory = new DeductionActionHistory();
  /** 女巫剩余的一次性药品。 */
  #potions = { antidote: true, poison: true };
  /** @type {string|null} 上一夜的守护目标，隔夜可以重新选择。 */
  #lastGuardTargetId = null;
  /** @type {string[]} 当前加投候选。 */
  #runoffCandidates = [];
  /** @type {DeductionBallot|null} 白天的密封投票。 */
  #dayBallot = null;
  /** @type {WerewolfDayVoteResult[]} 白天已揭晓的投票。 */
  #dayVotes = [];
  /** @type {WerewolfState["eliminations"]} 已公开的出局结果。 */
  #eliminations = [];
  /** @type {PendingHunter|null} 待结算的猎人技能。 */
  #hunter = null;
  /** @type {WerewolfFactionValue|null} 终局胜方。 */
  #winner = null;

  /** @param {readonly string[]} ids 已验证的座位。 */
  constructor(ids) {
    this.#ids = ids;
    this.#deck = createWerewolfDeck(ids.length);
    this.#alive = new Set(ids);
  }

  /**
   * @param {() => number} random 开局随机源。
   * @returns {DeductionSetup} 已洗好的身份牌。
   */
  createSetup(random) {
    return { roles: shuffleDeductionRoles(this.#deck, random) };
  }

  /**
   * @param {DeductionSetup} setup 启动实时或回放对局的身份牌。
   * @returns {DeductionSetup} 认可的开局记录。
   */
  applySetup({ roles }) {
    const deck = /** @type {WerewolfRoleValue[]} */ (requireDeductionDeal(roles, this.#deck));
    this.#roles = new Map(this.#ids.map((id, index) => [id, deck[index]]));
    this.#beginNight();
    return { roles: deck };
  }

  /**
   * @param {string|null} playerId 座位或旁观视角。
   * @returns {WerewolfState} 当前视角的状态数据。
   */
  getState(playerId) {
    return {
      phase: this.#phase, round: this.#round, winner: this.#winner,
      players: this.#ids.map((id) => ({
        playerId: id, alive: this.#alive.has(id), role: this.#phase === WerewolfPhase.Finished ? this.#roles.get(id) ?? null : null,
      })),
      self: playerId === null ? null : this.#getPrivateState(playerId),
      dayVotes: this.#dayVotes, runoffCandidateIds: this.#runoffCandidates,
      eliminations: this.#eliminations, hunterId: this.#hunter?.playerId ?? null,
      nightResults: this.#actionHistory.getVisible(null).filter((action) => action.type === WEREWOLF_NIGHT_RESULT),
    };
  }

  /** @returns {(WerewolfActionRecord|WerewolfNightResult)[]} 全知旁观可见的已发生行动。 */
  getActionHistory() {
    return this.#actionHistory.getAll();
  }

  /**
   * @param {string} playerId 目标座位。
   * @returns {WerewolfRequest|null} 该座位待处理的决策请求。
   */
  getRequest(playerId) {
    const speech = this.discussion.getRequest(playerId);
    if (speech !== null) {
      return speech;
    }
    const id = `${this.#round}:${this.#phase}`;
    if (this.#phase === WerewolfPhase.Hunter && playerId === this.#hunter?.playerId) {
      return { id, type: WerewolfDecisionType.Hunt, targetIds: this.#livingIds, canPass: true };
    }
    if (!this.#alive.has(playerId)) {
      return null;
    }
    if (this.#phase === WerewolfPhase.DayVote && this.#dayBallot?.canVote(playerId)) {
      const runoff = this.#runoffCandidates.length > 0;
      const candidates = runoff ? this.#runoffCandidates : this.#livingIds;
      return {
        id: `${id}:${Number(runoff)}`, type: WerewolfDecisionType.DayVote,
        targetIds: candidates.filter((other) => playerId !== other), canPass: true,
      };
    }
    if (this.#phase === WerewolfPhase.Night && this.#night !== null && this.discussion.speakerId === null) {
      return this.#getNightRequest(playerId, this.#night);
    }
    return null;
  }

  /**
   * @param {string} playerId 决策座位。
   * @param {DeductionDecision} decision 待校验的决策。
   * @returns {DeductionDecision} 实际执行的决策。
   */
  applyDecision(playerId, { type, value }) {
    const request = this.getRequest(playerId);
    const round = this.#round;
    if (request?.type === WerewolfDecisionType.Witch) {
      return { type, value: this.#applyPotion(playerId, value, request) };
    }
    if (request === null || !("targetIds" in request)) {
      throw new Error("当前没有有效的狼人杀决策请求。");
    }
    const targetId = value === null && request.canPass ? null : requireDeductionChoice(value, request.targetIds);
    if (request.type === WerewolfDecisionType.DayVote) {
      const ballot = /** @type {DeductionBallot} */ (this.#dayBallot);
      const completed = ballot.cast(playerId, targetId);
      this.#actionHistory.record({ round, playerId, type: request.type, targetId });
      if (completed) {
        this.#resolveDayVote(ballot);
      }
    } else if (request.type === WerewolfDecisionType.Hunt) {
      const hunter = /** @type {PendingHunter} */ (this.#hunter);
      this.#actionHistory.record({ round, playerId, type: request.type, targetId });
      if (targetId !== null) {
        this.#eliminate([targetId], WerewolfElimination.Hunt);
      }
      this.#hunter = null;
      this.#afterEliminations(hunter.source);
    } else {
      const night = /** @type {WerewolfNight} */ (this.#night);
      if (request.type === WerewolfDecisionType.WolfVote) {
        night.wolves.cast(playerId, targetId);
        const audience = this.#livingIds.filter((id) => this.#isWolf(id));
        this.#actionHistory.record({ round, playerId, type: request.type, targetId }, audience);
      } else if (request.type === WerewolfDecisionType.Guard) {
        night.guardTargetId = targetId;
        night.guardPending = false;
        this.#lastGuardTargetId = targetId;
        this.#actionHistory.record({ round, playerId, type: request.type, targetId });
      } else if (request.type === WerewolfDecisionType.Inspect && targetId !== null) {
        const faction = this.#isWolf(targetId) ? WerewolfFaction.Wolves : WerewolfFaction.Village;
        this.#actionHistory.record({ round, playerId, type: request.type, targetId, faction });
        night.seerPending = false;
      }
      this.#advanceNight(night);
    }
    return { type, value: targetId };
  }

  /** 白天发言完成后开始投票；狼人讨论完成后开放夜间行动。 */
  finishDiscussion() {
    if (this.#phase === WerewolfPhase.DayDiscussion) {
      this.#phase = WerewolfPhase.DayVote;
      this.#dayBallot = new DeductionBallot(this.#livingIds);
    }
  }

  /** @returns {string[]} 按座位顺序排列的存活者。 */
  get #livingIds() {
    return this.#ids.filter((id) => this.#alive.has(id));
  }

  /**
   * @param {string} id 玩家标识。
   * @returns {boolean} 是否持有狼人身份。
   */
  #isWolf(id) {
    return this.#roles.get(id) === WerewolfRole.Werewolf;
  }

  /**
   * @param {WerewolfRoleValue} role 要查找的特殊角色。
   * @returns {string|null} 对应的存活玩家。
   */
  #findLivingRole(role) {
    return this.#livingIds.find((id) => this.#roles.get(id) === role) ?? null;
  }

  /**
   * @param {string} playerId 当前座位。
   * @returns {WerewolfPrivateState} 该角色可见的私有状态。
   */
  #getPrivateState(playerId) {
    const role = this.#roles.get(playerId) ?? null;
    const actionHistory = this.#actionHistory.getVisible(playerId);
    return {
      playerId, role, faction: role === null ? null : getWerewolfFaction(role),
      wolfTeammateIds: role === WerewolfRole.Werewolf ? this.#ids.filter((id) => id !== playerId && this.#isWolf(id)) : [],
      inspections: actionHistory.filter((action) => action.type === WerewolfDecisionType.Inspect)
        .map(({ round, targetId, faction }) => ({ round, targetId, faction })),
      actionHistory,
      potions: role === WerewolfRole.Witch ? this.#potions : null,
      lastGuardTargetId: role === WerewolfRole.Guard ? this.#lastGuardTargetId : null,
      request: this.getRequest(playerId),
    };
  }

  /**
   * @param {string} playerId 存活玩家。
   * @param {WerewolfNight} night 当前夜晚。
   * @returns {WerewolfRequest|null} 玩家需要响应的夜间技能。
   */
  #getNightRequest(playerId, night) {
    const role = this.#roles.get(playerId);
    const id = `${this.#round}:${this.#phase}:${role}`;
    if (night.witchPending) {
      if (role !== WerewolfRole.Witch) {
        return null;
      }
      const wolfVictimId = this.#potions.antidote ? night.wolfVictimId : null;
      return {
        id, type: WerewolfDecisionType.Witch, wolfVictimId,
        saveTargetId: wolfVictimId !== playerId ? wolfVictimId : null,
        poisonTargetIds: this.#potions.poison ? this.#livingIds.filter((other) => other !== playerId) : [],
      };
    }
    if (role === WerewolfRole.Werewolf && night.wolves.canVote(playerId)) {
      return { id, type: WerewolfDecisionType.WolfVote, targetIds: this.#livingIds.filter((other) => !this.#isWolf(other)), canPass: true };
    }
    if (role === WerewolfRole.Guard && night.guardPending) {
      return { id, type: WerewolfDecisionType.Guard, targetIds: this.#livingIds.filter((other) => other !== this.#lastGuardTargetId), canPass: true };
    }
    if (role === WerewolfRole.Seer && night.seerPending) {
      return { id, type: WerewolfDecisionType.Inspect, targetIds: this.#livingIds.filter((other) => other !== playerId), canPass: false };
    }
    return null;
  }

  /** 开始新一夜，由存活的狼人按座位私聊。 */
  #beginNight() {
    this.#round += 1;
    this.#phase = WerewolfPhase.Night;
    this.#dayBallot = null;
    this.#runoffCandidates = [];
    const wolves = this.#livingIds.filter((id) => this.#isWolf(id));
    this.#night = {
      wolves: new DeductionBallot(wolves), guardPending: this.#findLivingRole(WerewolfRole.Guard) !== null,
      seerPending: this.#findLivingRole(WerewolfRole.Seer) !== null, guardTargetId: null, wolfVictimId: null, witchPending: false,
    };
    this.discussion.begin(`${this.#round}:wolves`, this.#round, WerewolfSpeechTopic.Wolves, wolves, wolves);
  }

  /** @param {WerewolfNight} night 当前夜晚，待狼人、守卫和先知完成后结算。 */
  #advanceNight(night) {
    if (!night.wolves.isComplete || night.guardPending || night.seerPending) {
      return;
    }
    const targets = getHighestVotedIds(night.wolves.getResult(), this.#livingIds);
    night.wolfVictimId = targets.length === 1 ? targets[0] : null;
    const witch = this.#findLivingRole(WerewolfRole.Witch);
    const canSave = this.#potions.antidote && night.wolfVictimId !== null && night.wolfVictimId !== witch;
    if (witch !== null && (canSave || this.#potions.poison)) {
      night.witchPending = true;
    } else {
      this.#resolveNight(night, false, null);
    }
  }

  /**
   * @param {string} playerId 女巫座位。
   * @param {unknown} value 女巫提交的药品选择，null 表示跳过。
   * @param {Extract<WerewolfRequest, { type: typeof WerewolfDecisionType.Witch }>} request 可用药品和目标。
   * @returns {WerewolfWitchChoice|null} 实际用药记录。
   */
  #applyPotion(playerId, value, request) {
    const night = /** @type {WerewolfNight} */ (this.#night);
    /** @type {WerewolfWitchChoice|null} */
    let choice = null;
    if (value !== null) {
      if (typeof value === "object" && "potion" in value && value.potion === WerewolfPotion.Save && request.saveTargetId !== null) {
        choice = { potion: WerewolfPotion.Save };
      } else if (typeof value === "object" && "potion" in value && value.potion === WerewolfPotion.Poison && "targetId" in value) {
        const targetId = requireDeductionChoice(value.targetId, request.poisonTargetIds);
        choice = { potion: WerewolfPotion.Poison, targetId };
      } else {
        throw new RangeError("女巫当前无法执行该用药操作。");
      }
    }
    const saved = choice?.potion === WerewolfPotion.Save;
    const poisonTargetId = choice?.potion === WerewolfPotion.Poison ? choice.targetId : null;
    if (saved) this.#potions.antidote = false;
    if (poisonTargetId !== null) this.#potions.poison = false;
    this.#actionHistory.record({
      round: this.#round, playerId, type: request.type, targetId: saved ? request.saveTargetId : poisonTargetId,
      potion: choice?.potion ?? null,
    });
    this.#resolveNight(night, saved, poisonTargetId);
    return choice;
  }

  /**
   * @param {WerewolfNight} night 已完成行动的夜晚。
   * @param {boolean} saved 是否使用解药阻止袭击。
   * @param {string|null} poisonTargetId 中毒玩家。
   */
  #resolveNight(night, saved, poisonTargetId) {
    const wolfVictim = saved || night.wolfVictimId === night.guardTargetId ? null : night.wolfVictimId;
    const deaths = this.#livingIds.filter((id) => id === wolfVictim || id === poisonTargetId);
    this.#night = null;
    this.#resolveDeaths(deaths, WerewolfElimination.Night, poisonTargetId);
  }

  /**
   * @param {boolean} runoff 是否为加投前的候选人发言。
   */
  #beginDayDiscussion(runoff) {
    this.#phase = WerewolfPhase.DayDiscussion;
    const speakers = runoff ? this.#runoffCandidates : this.#livingIds;
    const topic = runoff ? WerewolfSpeechTopic.Runoff : WerewolfSpeechTopic.Day;
    this.discussion.begin(`${this.#round}:${topic}`, this.#round, topic, speakers);
  }

  /** @param {DeductionBallot} ballot 已收齐的白天投票。 */
  #resolveDayVote(ballot) {
    const runoff = this.#runoffCandidates.length > 0;
    const leadingIds = getHighestVotedIds(ballot.getResult(), runoff ? this.#runoffCandidates : this.#livingIds);
    const votes = ballot.getResult().map(({ playerId, value }) => ({ playerId, targetId: typeof value === "string" ? value : null }));
    const exiledId = leadingIds.length === 1 ? leadingIds[0] : null;
    this.#dayVotes.push({ round: this.#round, runoff, votes, leadingIds, exiledId });
    this.#dayBallot = null;
    if (exiledId !== null) {
      this.#runoffCandidates = [];
      this.#resolveDeaths([exiledId], WerewolfElimination.Exile, null);
    } else if (!runoff && leadingIds.length > 1) {
      this.#runoffCandidates = leadingIds;
      this.#beginDayDiscussion(true);
    } else {
      this.#beginNight();
    }
  }

  /**
   * @param {readonly string[]} ids 出局玩家。
   * @param {WerewolfEliminationSource} source 出局来源。
   */
  #eliminate(ids, source) {
    for (const id of ids) {
      this.#alive.delete(id);
      this.#eliminations.push({ round: this.#round, playerId: id, source });
    }
  }

  /**
   * @param {string[]} ids 一批同时出局的玩家。
   * @param {WerewolfEliminationSource} source 出局来源。
   * @param {string|null} poisonTargetId 中毒的玩家无法触发猎人技能。
   */
  #resolveDeaths(ids, source, poisonTargetId) {
    this.#eliminate(ids, source);
    const hunter = ids.find((id) => id !== poisonTargetId && this.#roles.get(id) === WerewolfRole.Hunter);
    if (hunter !== undefined && this.#alive.size > 0) {
      this.#hunter = { playerId: hunter, source };
      this.#phase = WerewolfPhase.Hunter;
    } else {
      this.#afterEliminations(source);
    }
  }

  /** @param {WerewolfEliminationSource} source 触发这一批出局的来源。 */
  #afterEliminations(source) {
    if (source === WerewolfElimination.Night) {
      const deadIds = this.#eliminations.filter(({ round }) => round === this.#round).map(({ playerId }) => playerId);
      this.#actionHistory.record({ type: WEREWOLF_NIGHT_RESULT, playerId: null, round: this.#round, deadIds });
    }
    const wolves = this.#livingIds.filter((id) => this.#isWolf(id)).length;
    if (wolves === 0 || wolves >= this.#alive.size - wolves) {
      this.#winner = wolves === 0 ? WerewolfFaction.Village : WerewolfFaction.Wolves;
      this.#phase = WerewolfPhase.Finished;
    } else if (source === WerewolfElimination.Night) {
      this.#beginDayDiscussion(false);
    } else {
      this.#beginNight();
    }
  }
}
