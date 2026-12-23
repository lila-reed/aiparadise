import { InteractionGame } from "../interaction_game.js";
import {
  createInteractionPlayerIds,
  INTERACTION_SPEAK,
  InteractionActionHistory,
  InteractionBallot,
  InteractionDiscussion,
  randomInteractionIndex,
  requireInteractionChoice,
  requireNonEmptyText,
  shuffleInteractionItems,
} from "../interaction_rules.js";
import {
  createUndercoverRoles,
  loadUndercoverWordBank,
  requireUndercoverDeal,
  resolveUndercoverCount,
  tallyUndercoverVotes,
  UNDERCOVER_DEFAULT_PLAYERS,
  UNDERCOVER_MIN_PLAYERS,
  UNDERCOVER_TIE_RUNOFF_PERCENT,
  UNDERCOVER_WORD_BANK_URL,
  UndercoverDecisionType,
  UndercoverPhase,
  UndercoverRole,
  UndercoverSpeechTopic,
  validateUndercoverWordBank,
} from "./undercover_rules.js";

/** 标识实时对局和回放的玩法。 */
const GAME_ID = "undercover";
const PERCENT_BASE = 100;
const ROUND_TWO_MIN_CANDIDATES = 2;

/** @typedef {import("./undercover_rules.js").UndercoverRoleValue} UndercoverRoleValue */
/** @typedef {import("./undercover_rules.js").UndercoverWordEntry} UndercoverWordEntry */
/** @typedef {import("../interaction_rules.js").InteractionDecision} InteractionDecision */
/** @typedef {import("../interaction_rules.js").InteractionSpeech} InteractionSpeech */
/** @typedef {import("../interaction_rules.js").InteractionSpeechRequest} InteractionSpeechRequest */
/** @typedef {typeof UndercoverPhase[keyof typeof UndercoverPhase]} UndercoverPhaseValue */

/**
 * @typedef {object} UndercoverSetup
 * @property {UndercoverRoleValue[]} roles 按座位排列的平民/卧底身份。
 * @property {string} civilianWord 平民拿到的词。
 * @property {string} undercoverWord 卧底拿到的词。
 * @property {string|null} category 词组分类。
 */

/**
 * @typedef {InteractionSpeechRequest
 *   | { id: string, type: typeof UndercoverDecisionType.Vote, runoff: boolean, targetIds: string[], canPass: false }} UndercoverRequest 发言或投票请求。
 */

/**
 * @typedef {{ round: number, playerId: string, type: typeof UndercoverDecisionType.Vote, runoff: boolean, targetId: string }} UndercoverActionRecord 已确认的投票行动。
 */

/**
 * @typedef {object} UndercoverVoteRoundResult
 * @property {number} round 所在轮次。
 * @property {boolean} runoff 是否为第二轮加投。
 * @property {{ playerId: string, targetId: string }[]} votes 本轮公开选票。
 * @property {Record<string, number>} totals 截至本轮的候选人累计得票。
 * @property {string[]} topIds 最高票玩家列表。
 * @property {string[]} eliminatedIds 本轮结算后出局的玩家列表。
 */

/**
 * @typedef {object} UndercoverPlayerView
 * @property {string} playerId 玩家标识。
 * @property {boolean} alive 是否仍存活。
 * @property {UndercoverRoleValue|null} role 玩家身份（仅终局或全知旁观可见）。
 * @property {string|null} word 玩家拿到的词（仅终局或全知旁观可见）。
 * @property {boolean|null} won 是否获胜（未结束时为 null）。
 * @property {number|null} score 终局得分（未结束时为 null）。
 */

/**
 * @typedef {object} UndercoverPrivateState
 * @property {string} playerId 当前座位。
 * @property {string|null} word 当前座位拿到的词（开局前为 null）。
 * @property {UndercoverRoleValue|null} role 当前座位身份（对局中保密为 null，终局揭示）。
 * @property {boolean|null} won 是否获胜（终局揭示）。
 * @property {number|null} score 终局得分（终局揭示）。
 * @property {UndercoverActionRecord[]} actionHistory 当前座位自己提交的投票记录。
 * @property {UndercoverRequest|null} request 当前待处理的决策请求。
 */

/**
 * @typedef {object} UndercoverState
 * @property {UndercoverPhaseValue} phase 公开阶段。
 * @property {number} round 当前轮次，开局前为 0。
 * @property {number} undercoverCount 本局设定的卧底数量。
 * @property {string|null} speakingPlayerId 当前公开发言者。
 * @property {InteractionSpeech[]} speechHistory 当前视角可见的发言历史。
 * @property {UndercoverPlayerView[]} players 按座位排列的公开玩家状态。
 * @property {UndercoverPrivateState|null} self 当前座位私有视角，公开/旁观时为 null。
 * @property {UndercoverVoteRoundResult[]} votes 已揭晓的各轮投票结果。
 * @property {string[]} runoffCandidateIds 当前进入第二轮加投的候选人。
 * @property {{ round: number, playerId: string }[]} eliminations 公开出局记录。
 * @property {string|null} civilianWord 平民词（终局揭示）。
 * @property {string|null} undercoverWord 卧底词（终局揭示）。
 * @property {string|null} category 词组分类（终局揭示）。
 * @property {UndercoverRoleValue|null} winner 终局获胜阵营。
 * @property {string[]} winnerIds 终局获胜玩家列表。
 * @property {import("../interaction_rules.js").InteractionSpeech[]} socialHistory 公开点评与感言。
 * @property {string|null} socialSpeakerId 当前社交发言者。
 */

/**
 * 四人以上谁是卧底对局。
 * @extends {InteractionGame<UndercoverState>}
 */
export class UndercoverGame extends InteractionGame {
  /**
   * @param {object} [options] 开局配置。
   * @param {readonly string[]} [options.playerIds] 按座位顺序排列的玩家标识。
   * @param {number} [options.undercoverCount] 卧底数量（占总人数 15%–35%）。
   * @param {boolean} [options.socialRounds=false] 是否启用终局感言。
   * @param {readonly UndercoverWordEntry[]} [options.wordBank] 词库数据，可通过 loadWordBank() 从 JSON 载入。
   * @param {() => number} [options.random] 开局抽词和分配身份的随机源。
   */
  constructor({
    playerIds = createInteractionPlayerIds(UNDERCOVER_DEFAULT_PLAYERS),
    undercoverCount,
    socialRounds = false,
    wordBank,
    random = Math.random,
  } = {}) {
    const resolvedUndercoverCount = Array.isArray(playerIds) && playerIds.length >= UNDERCOVER_MIN_PLAYERS
      ? resolveUndercoverCount(playerIds.length, undercoverCount)
      : undercoverCount;
    const validatedWordBank = wordBank === undefined ? null : validateUndercoverWordBank(wordBank);
    super({
      gameId: GAME_ID,
      playerIds,
      minPlayers: UNDERCOVER_MIN_PLAYERS,
      random,
      createRules: (ids) => new UndercoverRules(ids, /** @type {number} */ (resolvedUndercoverCount), validatedWordBank, socialRounds),
      options: { undercoverCount: resolvedUndercoverCount, socialRounds },
    });
  }

  /**
   * 从独立的 JSON 文件加载谁是卧底词库。
   * @param {URL|string} [url=UNDERCOVER_WORD_BANK_URL] 词库 JSON 文件路径。
   * @returns {Promise<UndercoverWordEntry[]>} 校验通过的词库。
   */
  static loadWordBank(url = UNDERCOVER_WORD_BANK_URL) {
    return loadUndercoverWordBank(url);
  }

  /**
   * 异步加载默认 JSON 词库并创建谁是卧底对局。
   * @param {object} [options] 与构造函数相同的配置选项（若省略 wordBank 将自动从 JSON 加载）。
   * @param {readonly string[]} [options.playerIds] 按座位顺序排列的玩家标识。
   * @param {number} [options.undercoverCount] 卧底数量。
   * @param {readonly UndercoverWordEntry[]} [options.wordBank] 自定义词库。
   * @param {URL|string} [options.wordBankUrl] 自定义词库 JSON 地址。
   * @param {() => number} [options.random] 随机源。
   * @returns {Promise<UndercoverGame>} 可直接 start() 的对局实例。
   */
  static async create(options = {}) {
    const { wordBankUrl, ...rest } = options;
    const wordBank = rest.wordBank ?? await UndercoverGame.loadWordBank(wordBankUrl);
    return new UndercoverGame({ ...rest, wordBank });
  }
}

/** 谁是卧底的发词、轮流发言、平票加投及积分结算裁判。 */
class UndercoverRules {
  /** 管理按座次轮流描述词条的公开发言。 */
  #discussion = new InteractionDiscussion();
  /** @type {readonly string[]} 固定座位顺序。 */
  #ids;
  /** @type {number} 本局卧底人数。 */
  #undercoverCount;
  /** @type {UndercoverWordEntry[]|null} 可用的词库。 */
  #wordBank;
  /** @type {Map<string, UndercoverRoleValue>} 玩家身份。 */
  #roles = new Map();
  /** @type {Map<string, string>} 玩家分到的词。 */
  #words = new Map();
  /** @type {string|null} 平民词。 */
  #civilianWord = null;
  /** @type {string|null} 卧底词。 */
  #undercoverWord = null;
  /** @type {string|null} 词组分类。 */
  #category = null;
  /** @type {Set<string>} 存活玩家。 */
  #alive;
  /** @type {UndercoverPhaseValue} 当前阶段。 */
  #phase = UndercoverPhase.Ready;
  /** 当前轮次。 */
  #round = 0;
  /** @type {InteractionBallot<string>|null} 当前投票箱。 */
  #ballot = null;
  /** @type {{ playerId: string, value: string }[]} 第一轮投票暂存，用于同票加投累加。 */
  #round1Votes = [];
  /** @type {string[]} 第二轮加投候选人。 */
  #runoffCandidateIds = [];
  /** @type {UndercoverVoteRoundResult[]} 已揭晓的投票结果。 */
  #votes = [];
  /** @type {{ round: number, playerId: string }[]} 出局玩家记录。 */
  #eliminations = [];
  /** @type {InteractionActionHistory<UndercoverActionRecord>} 个人投票历史。 */
  #actionHistory = new InteractionActionHistory();
  /** @type {Map<string, { won: boolean, score: number }>} 终局个人胜负与得分。 */
  #settlements = new Map();
  /** @type {UndercoverRoleValue|null} 获胜阵营。 */
  #winner = null;
  /** @type {boolean} */
  #socialRounds;
  /** 社交发言也按座次排队，所有座位都能参与。 */
  #social = new InteractionDiscussion();

  /**
   * @param {readonly string[]} ids 已验证的座位。
   * @param {number} undercoverCount 卧底数量。
   * @param {UndercoverWordEntry[]|null} wordBank 已校验的词库。
   * @param {boolean} socialRounds 是否安排感言，旧回放默认跳过。
   */
  constructor(ids, undercoverCount, wordBank, socialRounds = false) {
    this.#ids = ids;
    this.#undercoverCount = undercoverCount;
    this.#wordBank = wordBank;
    this.#socialRounds = socialRounds === true;
    this.#alive = new Set(ids);
  }

  /**
   * @param {() => number} random 开局随机源。
   * @returns {UndercoverSetup} 身份牌与所选词组。
   */
  createSetup(random) {
    if (this.#wordBank === null) {
      throw new Error("必须提供词库 wordBank（可通过 UndercoverGame.loadWordBank() 从 undercover_words.json 加载）。");
    }
    const entry = this.#wordBank[randomInteractionIndex(this.#wordBank.length, random)];
    const [civilianWord, undercoverWord] = shuffleInteractionItems(entry.words, random);
    const roles = shuffleInteractionItems(createUndercoverRoles(this.#ids.length, this.#undercoverCount), random);
    return {
      roles,
      civilianWord,
      undercoverWord,
      category: entry.category,
    };
  }

  /**
   * @param {Record<string, unknown>} setup 待校验的开局数据。
   * @returns {UndercoverSetup} 认可的开局记录。
   */
  applySetup(setup) {
    const roles = requireUndercoverDeal(setup.roles, this.#ids.length, this.#undercoverCount);
    const civilianWord = requireNonEmptyText(setup.civilianWord, "平民词必须是非空字符串。");
    const undercoverWord = requireNonEmptyText(setup.undercoverWord, "卧底词必须是非空字符串。");
    if (civilianWord === undercoverWord) {
      throw new RangeError("平民词与卧底词不能相同。");
    }
    const category = setup.category === undefined || setup.category === null
      ? null
      : requireNonEmptyText(setup.category, "词组分类无效。");

    this.#roles = new Map(this.#ids.map((id, index) => [id, roles[index]]));
    this.#civilianWord = civilianWord;
    this.#undercoverWord = undercoverWord;
    this.#category = category;
    this.#words = new Map(this.#ids.map((id, index) => [
      id,
      roles[index] === UndercoverRole.Undercover ? undercoverWord : civilianWord,
    ]));

    this.#round = 1;
    this.#beginSpeech();
    return { roles, civilianWord, undercoverWord, category };
  }

  /**
   * @param {string|null} playerId 玩家视角或公开视角。
   * @returns {UndercoverState} 状态快照。
   */
  getState(playerId) {
    const finished = this.#phase === UndercoverPhase.Finished || this.#phase === UndercoverPhase.Reflection;
    return {
      phase: this.#phase,
      round: this.#round,
      undercoverCount: this.#undercoverCount,
      speakingPlayerId: this.#discussion.publicSpeakerId,
      speechHistory: this.#discussion.getHistory(playerId),
      players: this.#ids.map((id) => this.#buildPlayerView(id, finished)),
      self: playerId === null ? null : this.#getPrivateState(playerId, finished),
      votes: this.#votes,
      runoffCandidateIds: this.#runoffCandidateIds,
      eliminations: this.#eliminations,
      civilianWord: finished ? this.#civilianWord : null,
      undercoverWord: finished ? this.#undercoverWord : null,
      category: finished ? this.#category : null,
      winner: this.#winner,
      winnerIds: finished ? this.#ids.filter((id) => this.#settlements.get(id)?.won) : [],
      socialHistory: this.#social.getHistory(playerId),
      socialSpeakerId: this.#social.publicSpeakerId,
    };
  }

  /** @returns {Record<string, unknown>} 全知旁观额外状态。 */
  getObserverData() {
    return {
      civilianWord: this.#civilianWord,
      undercoverWord: this.#undercoverWord,
      category: this.#category,
      players: this.#ids.map((id) => this.#buildPlayerView(id, true)),
      actionHistory: this.#actionHistory.getAll(),
    };
  }

  /**
   * @param {string|null} playerId 视角标识。
   * @returns {InteractionSpeech[]} 可见的发言历史。
   */
  getSpeechHistory(playerId) {
    return [...this.#discussion.getHistory(playerId), ...this.#social.getHistory(playerId)];
  }

  /**
   * @param {string} playerId 玩家标识。
   * @returns {UndercoverActionRecord[]} 玩家自己提交的投票历史。
   */
  getVisibleActionHistory(playerId) {
    return this.#actionHistory.getVisible(playerId);
  }

  /**
   * @param {string} playerId 目标座位。
   * @returns {UndercoverRequest|null} 待处理的决策请求。
   */
  getRequest(playerId) {
    if (this.#phase === UndercoverPhase.Reflection) return this.#social.getRequest(playerId);
    const speech = this.#discussion.getRequest(playerId);
    if (speech !== null) {
      return speech;
    }
    if (!this.#alive.has(playerId)) {
      return null;
    }
    if ((this.#phase === UndercoverPhase.Vote || this.#phase === UndercoverPhase.RunoffVote)
      && this.#ballot?.canVote(playerId)) {
      const runoff = this.#phase === UndercoverPhase.RunoffVote;
      const candidates = runoff ? this.#runoffCandidateIds : this.#livingIds;
      return {
        id: `${this.#round}:${this.#phase}`,
        type: UndercoverDecisionType.Vote,
        runoff,
        targetIds: candidates.filter((other) => other !== playerId),
        canPass: false,
      };
    }
    return null;
  }

  /**
   * @param {string} playerId 决策座位。
   * @param {InteractionDecision} decision 提交的决策。
   * @returns {InteractionDecision} 校验并确认后的决策。
   */
  applyDecision(playerId, { type, value }) {
    const request = this.getRequest(playerId);
    if (request === null) {
      throw new Error("当前没有有效的谁是卧底决策请求。");
    }
    if (request.type === INTERACTION_SPEAK) {
      if (this.#phase === UndercoverPhase.Reflection) {
        this.#social.speak(playerId, value);
        if (this.#social.speakerId === null) this.#phase = UndercoverPhase.Finished;
        return { type, value };
      }
      this.#discussion.speak(playerId, value);
      if (this.#discussion.speakerId === null) {
        this.#beginVote();
      }
      return { type, value };
    }
    const targetId = requireInteractionChoice(value, request.targetIds);
    const runoff = request.runoff;
    const ballot = /** @type {InteractionBallot<string>} */ (this.#ballot);
    const completed = ballot.cast(playerId, targetId);
    this.#actionHistory.record({ round: this.#round, playerId, type: UndercoverDecisionType.Vote, runoff, targetId });
    if (completed) {
      this.#resolveBallot(ballot, runoff);
    }
    return { type, value: targetId };
  }

  /** @returns {string[]} 按座次排列的存活玩家。 */
  get #livingIds() {
    return this.#ids.filter((id) => this.#alive.has(id));
  }

  /**
   * @param {string} id 玩家标识。
   * @param {boolean} reveal 是否揭示身份和词语。
   * @returns {UndercoverPlayerView} 玩家视图。
   */
  #buildPlayerView(id, reveal) {
    const settlement = this.#settlements.get(id);
    return {
      playerId: id,
      alive: this.#alive.has(id),
      role: reveal ? this.#roles.get(id) ?? null : null,
      word: reveal ? this.#words.get(id) ?? null : null,
      won: settlement?.won ?? null,
      score: settlement?.score ?? null,
    };
  }

  /**
   * @param {string} playerId 当前座位。
   * @param {boolean} finished 是否已终局。
   * @returns {UndercoverPrivateState} 座位私有视角。
   */
  #getPrivateState(playerId, finished) {
    const settlement = this.#settlements.get(playerId);
    return {
      playerId,
      word: this.#words.get(playerId) ?? null,
      role: finished ? this.#roles.get(playerId) ?? null : null,
      won: settlement?.won ?? null,
      score: settlement?.score ?? null,
      actionHistory: this.#actionHistory.getVisible(playerId),
      request: this.getRequest(playerId),
    };
  }

  /** 开始一轮按座次的公开发言。 */
  #beginSpeech() {
    this.#phase = UndercoverPhase.Speak;
    this.#ballot = null;
    this.#round1Votes = [];
    this.#runoffCandidateIds = [];
    this.#discussion.begin(
      `${this.#round}:${UndercoverPhase.Speak}`,
      this.#round,
      UndercoverSpeechTopic.Describe,
      this.#livingIds,
      null,
      false,
    );
  }

  /** 发言全部结束后进入第一轮投票。 */
  #beginVote() {
    this.#phase = UndercoverPhase.Vote;
    this.#ballot = new InteractionBallot(this.#livingIds);
  }

  /**
   * 结算第一轮或第二轮投票，决定直接出局、触发加投或进入下一轮。
   * @param {InteractionBallot<string>} ballot 已收齐的投票箱。
   * @param {boolean} runoff 是否为第二轮加投。
   */
  #resolveBallot(ballot, runoff) {
    const rawVotes = ballot.getResult();
    const publicVotes = rawVotes.map(({ playerId, value }) => ({ playerId, targetId: value }));
    const livingIds = this.#livingIds;
    const livingCount = livingIds.length;
    const candidates = runoff ? this.#runoffCandidateIds : livingIds;
    const { totals, topIds } = tallyUndercoverVotes(runoff ? this.#round1Votes : rawVotes, runoff ? rawVotes : [], candidates);
    this.#ballot = null;

    const reachedHalfThreshold = topIds.length * PERCENT_BASE >= livingCount * UNDERCOVER_TIE_RUNOFF_PERCENT;
    if (!runoff && topIds.length >= ROUND_TWO_MIN_CANDIDATES && reachedHalfThreshold) {
      this.#votes.push({ round: this.#round, runoff: false, votes: publicVotes, totals, topIds, eliminatedIds: [] });
      this.#round1Votes = rawVotes;
      this.#runoffCandidateIds = topIds;
      this.#phase = UndercoverPhase.RunoffVote;
      this.#ballot = new InteractionBallot(livingIds);
      return;
    }

    const eliminatedIds = topIds.length === 1 || (topIds.length >= ROUND_TWO_MIN_CANDIDATES && !reachedHalfThreshold)
      ? topIds
      : [];
    this.#votes.push({ round: this.#round, runoff, votes: publicVotes, totals, topIds, eliminatedIds });
    this.#round1Votes = [];
    this.#runoffCandidateIds = [];

    for (const id of eliminatedIds) {
      this.#alive.delete(id);
      this.#eliminations.push({ round: this.#round, playerId: id });
    }
    this.#checkVictoryOrContinue();
  }

  /** 在投票淘汰结算后判定胜负或开启下一轮发言。 */
  #checkVictoryOrContinue() {
    const livingIds = this.#livingIds;
    const livingUndercovers = livingIds.filter((id) => this.#roles.get(id) === UndercoverRole.Undercover).length;
    const totalUndercovers = this.#ids.filter((id) => this.#roles.get(id) === UndercoverRole.Undercover).length;
    const totalCivilians = this.#ids.length - totalUndercovers;

    if (livingUndercovers === 0) {
      const civilianScore = totalUndercovers - livingUndercovers;
      this.#finish(UndercoverRole.Civilian, (id) => {
        const won = this.#roles.get(id) === UndercoverRole.Civilian;
        return { won, score: won ? civilianScore : 0 };
      });
      return;
    }

    if (livingUndercovers * 2 >= livingIds.length) {
      const undercoverScore = Math.max(0, totalCivilians - livingUndercovers);
      this.#finish(UndercoverRole.Undercover, (id) => {
        const won = this.#roles.get(id) === UndercoverRole.Undercover && this.#alive.has(id);
        return { won, score: won ? undercoverScore : 0 };
      });
      return;
    }

    this.#round += 1;
    this.#beginSpeech();
  }

  /**
   * 结束对局并记录每个座位的胜负与积分。
   * @param {UndercoverRoleValue} winner 获胜阵营。
   * @param {(playerId: string) => { won: boolean, score: number }} scoreForPlayer 计算单名玩家结算结果的函数。
   */
  #finish(winner, scoreForPlayer) {
    this.#winner = winner;
    if (this.#socialRounds) {
      this.#phase = UndercoverPhase.Reflection;
      this.#social.begin("reflection", this.#round, this.#phase, this.#ids, null, false, {});
    } else {
      this.#phase = UndercoverPhase.Finished;
    }
    this.#ballot = null;
    for (const id of this.#ids) {
      this.#settlements.set(id, scoreForPlayer(id));
    }
  }
}
