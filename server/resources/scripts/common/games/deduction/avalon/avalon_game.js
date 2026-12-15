import { DeductionGame } from "../deduction_game.js";
import {
  createDeductionPlayerIds, DeductionActionHistory, DeductionBallot, DeductionDiscussion, randomDeductionIndex,
  requireDeductionChoice, requireDeductionDeal, shuffleDeductionRoles,
} from "../deduction_rules.js";
import {
  AVALON_DEFAULT_PLAYERS, AVALON_MAX_PLAYERS, AVALON_MIN_PLAYERS, AVALON_QUEST_WIN_COUNT, AVALON_REJECTION_LIMIT,
  AvalonDecisionType, AvalonFaction, AvalonPhase, AvalonRole, AvalonSpeechTopic,
  createAvalonDeck, getAvalonFaction, getAvalonQuestRule,
} from "./avalon_rules.js";

/** 标识实时对局和回放的玩法。 */
const GAME_ID = "avalon";

/** @typedef {import("./avalon_rules.js").AvalonRoleValue} AvalonRoleValue */
/** @typedef {import("./avalon_rules.js").AvalonOptionalRole} AvalonOptionalRole */
/** @typedef {import("./avalon_rules.js").AvalonFactionValue} AvalonFactionValue */
/** @typedef {import("../deduction_game.js").DeductionSetup} DeductionSetup */
/** @typedef {import("../deduction_rules.js").DeductionDecision} DeductionDecision */
/** @typedef {import("../deduction_rules.js").DeductionSpeechRequest} DeductionSpeechRequest */

/** @typedef {typeof AvalonPhase[keyof typeof AvalonPhase]} AvalonPhaseValue */

/**
 * @typedef {DeductionSpeechRequest
 *   | { id: string, type: typeof AvalonDecisionType.ProposeTeam, targetIds: readonly string[], teamSize: number }
 *   | { id: string, type: typeof AvalonDecisionType.TeamVote|typeof AvalonDecisionType.QuestVote, choices: readonly boolean[] }
 *   | { id: string, type: typeof AvalonDecisionType.Assassinate, targetIds: string[] }} AvalonRequest 发言、选人、投票或刺杀请求。
 */

/**
 * @typedef {object} AvalonTeamResult
 * @property {number} questNumber 当前任务。
 * @property {string} leaderId 提议队伍的队长。
 * @property {string[]} teamIds 提议的队员。
 * @property {{ playerId: string, approved: boolean }[]} votes 全体玩家的公开表决。
 * @property {boolean} approved 队伍是否通过。
 */

/**
 * @typedef {object} AvalonQuestResult
 * @property {number} questNumber 任务序号。
 * @property {string[]} teamIds 执行任务的队员。
 * @property {number} failCount 匿名失败票数。
 * @property {number} failsRequired 导致任务失败所需的票数。
 * @property {boolean} success 任务是否成功。
 */

/**
 * @typedef {object} AvalonPrivateState
 * @property {string} playerId 当前座位。
 * @property {AvalonRoleValue|null} role 自己的身份。
 * @property {AvalonFactionValue|null} faction 自己的阵营。
 * @property {string[]} knownEvilIds 所见的邪恶玩家。
 * @property {string[]} merlinCandidateIds 派西维尔看到的梅林候选。
 * @property {AvalonActionRecord[]} actionHistory 当前座位自己提交的行动记录。
 * @property {AvalonRequest|null} request 当前待处理的决策。
 */

/**
 * @typedef {{ round: number, playerId: string } & (
 *   { type: typeof AvalonDecisionType.ProposeTeam, value: string[] }
 *   | { type: typeof AvalonDecisionType.TeamVote|typeof AvalonDecisionType.QuestVote, value: boolean }
 *   | { type: typeof AvalonDecisionType.Assassinate, value: string }
 * )} AvalonActionRecord 当前座位自己提交的组队、选票或刺杀。
 */

/**
 * @typedef {object} AvalonState
 * @property {AvalonPhaseValue} phase 当前阶段。
 * @property {number} questNumber 当前任务序号，开局前为 0。
 * @property {string|null} leaderId 当前队长。
 * @property {number} teamSize 当前任务队伍人数，开局前为 0。
 * @property {number} failsRequired 当前任务的失败门槛，开局前为 0。
 * @property {string[]} teamIds 当前提议或执行任务的队员。
 * @property {number} rejectedTeams 当前任务中连续被否决的队伍数。
 * @property {{ playerId: string, role: AvalonRoleValue|null }[]} players 公开玩家信息，终局揭示角色。
 * @property {AvalonPrivateState|null} self 按座位过滤的私有状态。
 * @property {AvalonTeamResult[]} teamVotes 已揭晓的组队表决。
 * @property {AvalonQuestResult[]} quests 已结算的任务。
 * @property {{ assassinId: string, targetId: string, hit: boolean }|null} assassination 刺杀结果。
 * @property {AvalonFactionValue|null} winner 终局胜方。
 */

/** 五至十人阿瓦隆对局。 @extends {DeductionGame<AvalonState>} */
export class AvalonGame extends DeductionGame {
  /**
   * @param {object} [options] 开局配置。
   * @param {readonly string[]} [options.playerIds] 按座位顺序排列的玩家标识。
   * @param {readonly AvalonOptionalRole[]} [options.optionalRoles] 可选的特殊身份牌。
   * @param {() => number} [options.random] 发牌和选择首位队长的随机源。
   */
  constructor({ playerIds = createDeductionPlayerIds(AVALON_DEFAULT_PLAYERS), optionalRoles = [], random = Math.random } = {}) {
    super({
      gameId: GAME_ID, playerIds, minPlayers: AVALON_MIN_PLAYERS, maxPlayers: AVALON_MAX_PLAYERS, random,
      createRules: (ids) => new AvalonRules(ids, optionalRoles), options: { optionalRoles },
    });
  }
}

/** 阿瓦隆的发牌、组队、任务与刺杀裁判。 */
class AvalonRules {
  /** 管理组队公聊与刺杀私聊。 */
  discussion = new DeductionDiscussion();
  /** @type {readonly string[]} 固定座位。 */
  #ids;
  /** @type {AvalonRoleValue[]} 板型身份牌。 */
  #deck;
  /** @type {Map<string, AvalonRoleValue>} 发出的身份牌。 */
  #roles = new Map();
  /** @type {AvalonPhaseValue} 公开阶段。 */
  #phase = AvalonPhase.Ready;
  /** 当前任务序号。 */
  #round = 0;
  /** 队长座位。 */
  #leader = 0;
  /** 本轮连续被否决的队伍数。 */
  #rejected = 0;
  /** @type {string[]} 当前提议的任务队员。 */
  #team = [];
  /** @type {DeductionBallot|null} 当前的组队或任务表决。 */
  #ballot = null;
  /** @type {AvalonTeamResult[]} 已结算的组队表决。 */
  #teamVotes = [];
  /** @type {AvalonQuestResult[]} 已结算的任务。 */
  #quests = [];
  /** @type {DeductionActionHistory<AvalonActionRecord>} 按座位保留的个人决策。 */
  #actionHistory = new DeductionActionHistory();
  /** @type {AvalonState["assassination"]} 刺杀结果。 */
  #assassination = null;
  /** @type {AvalonFactionValue|null} 终局胜方。 */
  #winner = null;

  /**
   * @param {readonly string[]} ids 已验证的座位。
   * @param {readonly AvalonOptionalRole[]} optionalRoles 额外身份。
   */
  constructor(ids, optionalRoles) {
    this.#ids = ids;
    this.#deck = createAvalonDeck(ids.length, optionalRoles);
  }

  /**
   * @param {() => number} random 开局随机源。
   * @returns {DeductionSetup} 发牌和首位队长的回放数据。
   */
  createSetup(random) {
    return {
      roles: shuffleDeductionRoles(this.#deck, random),
      leaderId: this.#ids[randomDeductionIndex(this.#ids.length, random)],
    };
  }

  /**
   * @param {DeductionSetup} setup 验证后用于开局的数据。
   * @returns {DeductionSetup} 认可的开局记录。
   */
  applySetup({ roles, leaderId }) {
    const deck = /** @type {AvalonRoleValue[]} */ (requireDeductionDeal(roles, this.#deck));
    const leader = requireDeductionChoice(leaderId, this.#ids);
    this.#roles = new Map(this.#ids.map((id, index) => [id, deck[index]]));
    this.#leader = this.#ids.indexOf(leader);
    this.#round = 1;
    this.#beginTeamDiscussion();
    return { roles: deck, leaderId: leader };
  }

  /**
   * @param {string|null} playerId 座位或旁观视角。
   * @returns {AvalonState} 当前视角的状态数据。
   */
  getState(playerId) {
    const questRule = this.#round === 0 ? { teamSize: 0, failsRequired: 0 } : this.#questRule;
    return {
      phase: this.#phase, questNumber: this.#round, leaderId: this.#round === 0 ? null : this.#leaderId,
      ...questRule, teamIds: this.#team, rejectedTeams: this.#rejected,
      players: this.#ids.map((id) => ({
        playerId: id, role: this.#phase === AvalonPhase.Finished ? this.#roles.get(id) ?? null : null,
      })),
      self: playerId === null ? null : this.#getPrivateState(playerId),
      teamVotes: this.#teamVotes, quests: this.#quests, assassination: this.#assassination, winner: this.#winner,
    };
  }

  /** @returns {AvalonActionRecord[]} 全知旁观可见的已提交行动。 */
  getActionHistory() {
    return this.#actionHistory.getAll();
  }

  /**
   * @param {string} playerId 目标座位。
   * @returns {AvalonRequest|null} 该座位待处理的决策请求。
   */
  getRequest(playerId) {
    const speech = this.discussion.getRequest(playerId);
    if (speech !== null) {
      return speech;
    }
    const id = `${this.#round}:${this.#rejected}:${this.#phase}`;
    if (this.#phase === AvalonPhase.TeamProposal && this.#leaderId === playerId) {
      return { id, type: AvalonDecisionType.ProposeTeam, targetIds: this.#ids, teamSize: this.#questRule.teamSize };
    }
    if (this.#phase === AvalonPhase.TeamVote && this.#ballot?.canVote(playerId)) {
      return { id, type: AvalonDecisionType.TeamVote, choices: [true, false] };
    }
    if (this.#phase === AvalonPhase.Quest && this.#ballot?.canVote(playerId)) {
      return {
        id, type: AvalonDecisionType.QuestVote,
        choices: this.#isEvil(playerId) ? [true, false] : [true],
      };
    }
    if (this.#phase === AvalonPhase.Assassination && this.discussion.speakerId === null
      && this.#roles.get(playerId) === AvalonRole.Assassin) {
      const teammates = this.#knownEvil(playerId, AvalonRole.Assassin);
      const targetIds = this.#ids.filter((other) => other !== playerId && !teammates.includes(other));
      return { id, type: AvalonDecisionType.Assassinate, targetIds };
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
    switch (request?.type) {
      case AvalonDecisionType.ProposeTeam: {
        if (!Array.isArray(value) || value.length !== request.teamSize || new Set(value).size !== request.teamSize) {
          throw new RangeError("必须选择规定数量的不同队员。");
        }
        const team = Array.from(value, (id) => requireDeductionChoice(id, request.targetIds));
        this.#team = team;
        this.#ballot = new DeductionBallot(this.#ids);
        this.#phase = AvalonPhase.TeamVote;
        this.#actionHistory.record({ round, playerId, type: request.type, value: team });
        return { type, value: team };
      }
      case AvalonDecisionType.TeamVote:
      case AvalonDecisionType.QuestVote: {
        const vote = requireDeductionChoice(value, request.choices);
        const ballot = /** @type {DeductionBallot} */ (this.#ballot);
        if (ballot.cast(playerId, vote)) {
          if (request.type === AvalonDecisionType.TeamVote) {
            this.#resolveTeamVote(ballot);
          } else {
            this.#resolveQuest(ballot);
          }
        }
        this.#actionHistory.record({ round, playerId, type: request.type, value: vote });
        return { type, value: vote };
      }
      case AvalonDecisionType.Assassinate: {
        const targetId = requireDeductionChoice(value, request.targetIds);
        const hit = this.#roles.get(targetId) === AvalonRole.Merlin;
        this.#assassination = { assassinId: playerId, targetId, hit };
        this.#finish(hit ? AvalonFaction.Evil : AvalonFaction.Good);
        this.#actionHistory.record({ round, playerId, type: request.type, value: targetId });
        return { type, value: targetId };
      }
      default:
        throw new Error("当前没有有效的阿瓦隆决策请求。");
    }
  }

  /** 公开讨论结束后由队长提名；刺杀讨论结束后开放刺杀请求。 */
  finishDiscussion() {
    if (this.#phase === AvalonPhase.TeamDiscussion) {
      this.#phase = AvalonPhase.TeamProposal;
    }
  }

  /** @returns {string} 当前队长标识。 */
  get #leaderId() {
    return this.#ids[this.#leader];
  }

  /** @returns {{ teamSize: number, failsRequired: number }} 当前任务规则。 */
  get #questRule() {
    return getAvalonQuestRule(this.#ids.length, this.#round);
  }

  /**
   * @param {string} playerId 玩家标识。
   * @returns {boolean} 是否属于邪恶阵营。
   */
  #isEvil(playerId) {
    const role = this.#roles.get(playerId);
    return role !== undefined && getAvalonFaction(role) === AvalonFaction.Evil;
  }

  /**
   * @param {string} playerId 当前座位。
   * @param {AvalonRoleValue|null} role 当前座位角色。
   * @returns {string[]} 当前玩家认识的邪恶座位。
   */
  #knownEvil(playerId, role) {
    if (role === AvalonRole.Merlin) {
      return this.#ids.filter((id) => this.#isEvil(id) && this.#roles.get(id) !== AvalonRole.Mordred);
    }
    if (role !== null && role !== AvalonRole.Oberon && getAvalonFaction(role) === AvalonFaction.Evil) {
      return this.#ids.filter((id) => id !== playerId && this.#isEvil(id) && this.#roles.get(id) !== AvalonRole.Oberon);
    }
    return [];
  }

  /**
   * @param {string} playerId 当前座位。
   * @returns {AvalonPrivateState} 仅当前座位可见的数据。
   */
  #getPrivateState(playerId) {
    const role = this.#roles.get(playerId) ?? null;
    return {
      playerId, role, faction: role === null ? null : getAvalonFaction(role),
      knownEvilIds: this.#knownEvil(playerId, role),
      merlinCandidateIds: role === AvalonRole.Percival
        ? this.#ids.filter((id) => this.#roles.get(id) === AvalonRole.Merlin || this.#roles.get(id) === AvalonRole.Morgana)
        : [],
      actionHistory: this.#actionHistory.getVisible(playerId),
      request: this.getRequest(playerId),
    };
  }

  /** 从当前队长开始，按座位顺序讨论本次组队。 */
  #beginTeamDiscussion() {
    this.#team = [];
    this.#ballot = null;
    this.#phase = AvalonPhase.TeamDiscussion;
    const order = [...this.#ids.slice(this.#leader), ...this.#ids.slice(0, this.#leader)];
    this.discussion.begin(`${this.#round}:${this.#rejected}:team`, this.#round, AvalonSpeechTopic.Team, order);
  }

  /** @param {DeductionBallot} ballot 收齐的组队表决。 */
  #resolveTeamVote(ballot) {
    const votes = ballot.getResult().map(({ playerId, value }) => ({ playerId, approved: value === true }));
    const approved = votes.filter((vote) => vote.approved).length > votes.length / 2;
    this.#teamVotes.push({ questNumber: this.#round, leaderId: this.#leaderId, teamIds: this.#team, votes, approved });
    if (approved) {
      this.#rejected = 0;
      this.#ballot = new DeductionBallot(this.#team);
      this.#phase = AvalonPhase.Quest;
    } else {
      this.#rejected += 1;
      if (this.#rejected === AVALON_REJECTION_LIMIT) {
        this.#finish(AvalonFaction.Evil);
      } else {
        this.#leader = (this.#leader + 1) % this.#ids.length;
        this.#beginTeamDiscussion();
      }
    }
  }

  /** @param {DeductionBallot} ballot 收齐的匿名任务票。 */
  #resolveQuest(ballot) {
    const failCount = ballot.getResult().filter(({ value }) => value === false).length;
    const { failsRequired } = this.#questRule;
    this.#quests.push({ questNumber: this.#round, teamIds: this.#team, failCount, failsRequired, success: failCount < failsRequired });
    this.#ballot = null;
    const successes = this.#quests.filter((quest) => quest.success).length;
    if (this.#quests.length - successes === AVALON_QUEST_WIN_COUNT) {
      this.#finish(AvalonFaction.Evil);
    } else if (successes === AVALON_QUEST_WIN_COUNT) {
      this.#phase = AvalonPhase.Assassination;
      const evil = this.#ids.filter((id) => this.#isEvil(id) && this.#roles.get(id) !== AvalonRole.Oberon);
      this.discussion.begin(`${this.#round}:assassination`, this.#round, AvalonSpeechTopic.Assassination, evil, evil);
    } else {
      this.#round += 1;
      this.#leader = (this.#leader + 1) % this.#ids.length;
      this.#beginTeamDiscussion();
    }
  }

  /** @param {AvalonFactionValue} winner 获胜阵营。 */
  #finish(winner) {
    this.#winner = winner;
    this.#phase = AvalonPhase.Finished;
    this.#ballot = null;
  }
}
