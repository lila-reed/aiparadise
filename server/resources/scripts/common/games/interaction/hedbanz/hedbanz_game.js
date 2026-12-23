import { InteractionGame } from "../interaction_game.js";
import {
  createInteractionPlayerIds,
  InteractionActionHistory,
  InteractionBallot,
  INTERACTION_SPEAK,
  InteractionDiscussion,
  randomInteractionIndex,
  requireInteractionChoice,
  requireNonEmptyText,
  shuffleInteractionItems,
} from "../interaction_rules.js";
import {
  getEligibleHedbanzGroups,
  HEDBANZ_DEFAULT_MAX_GUESSES,
  HEDBANZ_DEFAULT_PLAYERS,
  HEDBANZ_MIN_PLAYERS,
  HEDBANZ_QA_RESULT,
  HEDBANZ_WORD_BANK_URL,
  HedbanzDecisionType,
  HedbanzPhase,
  HedbanzPlayerStatus,
  loadHedbanzWordBank,
  normalizeHedbanzWord,
  resolveHedbanzMaxGuesses,
  validateHedbanzWordBank,
} from "./hedbanz_rules.js";

/** 标识实时对局和回放的玩法。 */
const GAME_ID = "hedbanz";
const MIN_ACTIVE_PLAYERS_FOR_PLAY = 2;
const INITIAL_RANK = 1;

/** @typedef {import("./hedbanz_rules.js").HedbanzWordGroup} HedbanzWordGroup */
/** @typedef {import("../interaction_rules.js").InteractionDecision} InteractionDecision */
/** @typedef {typeof HedbanzPhase[keyof typeof HedbanzPhase]} HedbanzPhaseValue */
/** @typedef {typeof HedbanzPlayerStatus[keyof typeof HedbanzPlayerStatus]} HedbanzPlayerStatusValue */

/**
 * @typedef {object} HedbanzSetup
 * @property {string} category 本局所选词组分类。
 * @property {string[]} words 按座位排列的各玩家词语。
 */

/**
 * @typedef {{ question: string, targetId?: string|null }} HedbanzAskValue 提问操作内容；targetId 为 null 或省略表示向全体其他在场玩家提问。
 */

/**
 * @typedef {import("../interaction_rules.js").InteractionSpeechRequest
 *   | { id: string, type: typeof HedbanzDecisionType.AskQuestion, targetIds: string[], canTargetAll: true }
 *   | { id: string, type: typeof HedbanzDecisionType.AnswerQuestion, questionerId: string, targetWord: string, question: string }
 *   | { id: string, type: typeof HedbanzDecisionType.GuessWord, remainingGuesses: number, canPass: true }} HedbanzRequest 提问、解答、猜词或发言请求。
 */

/**
 * @typedef {object} HedbanzQuestionRecord
 * @property {number} turn 所属回合（从 1 开始）。
 * @property {number} round 所属轮次（每轮每位在场玩家轮流一次）。
 * @property {string} questionerId 提问玩家。
 * @property {string|null} targetId 指定回答玩家，null 表示全体其他在场玩家。
 * @property {string[]} responderIds 实际需要给出回答的玩家列表。
 * @property {string} question 提问文本。
 * @property {{ playerId: string, answer: string }[]} answers 收集到的二元答案。
 */

/**
 * @typedef {object} HedbanzGuessRecord
 * @property {number} turn 所属回合。
 * @property {number} round 所属轮次。
 * @property {string} playerId 作出决定的玩家。
 * @property {string|null} guess 猜测的词，跳过时为 null。
 * @property {boolean|null} correct 是否猜对，跳过时为 null。
 * @property {number} remainingGuesses 本次操作后的剩余猜测次数。
 */

/**
 * @typedef {{ turn: number, round: number, playerId: string|null } & (
 *   { type: typeof HedbanzDecisionType.AskQuestion, targetId: string|null, question: string }
 *   | { type: typeof HedbanzDecisionType.AnswerQuestion, questionerId: string, answer: string }
 *   | { type: typeof HEDBANZ_QA_RESULT, questionerId: string, targetId: string|null, question: string, answers: { playerId: string, answer: string }[] }
 *   | { type: typeof HedbanzDecisionType.GuessWord, guess: string|null, correct: boolean|null, remainingGuesses: number }
 * )} HedbanzActionRecord 已确认的行动记录。
 */

/**
 * @typedef {object} HedbanzPlayerView
 * @property {string} playerId 玩家标识。
 * @property {HedbanzPlayerStatusValue} status 玩家当前状态。
 * @property {number} remainingGuesses 剩余猜测次数。
 * @property {number|null} rank 玩家最终名次（未确定时为 null）。
 * @property {string|null} word 该玩家额头上的词（自己不可见，他人可见，结束或全知旁观揭示）。
 */

/**
 * @typedef {object} HedbanzPrivateState
 * @property {string} playerId 当前座位。
 * @property {HedbanzPlayerStatusValue} status 自身当前状态。
 * @property {number} remainingGuesses 剩余猜测次数。
 * @property {number|null} rank 自身名次。
 * @property {string|null} word 自身词语（未结束时为 null，退场或终局揭示）。
 * @property {HedbanzActionRecord[]} actionHistory 当前座位可见的行动记录。
 * @property {HedbanzRequest|null} request 当前待处理的决策请求。
 */

/**
 * @typedef {object} HedbanzRankingEntry
 * @property {string} playerId 玩家标识。
 * @property {number} rank 最终名次（从 1 开始）。
 * @property {HedbanzPlayerStatusValue} status 终局状态。
 * @property {string} word 玩家拿到的词。
 */

/**
 * @typedef {object} HedbanzState
 * @property {HedbanzPhaseValue} phase 公开阶段。
 * @property {number} turn 当前回合序号，开局前为 0。
 * @property {number} round 当前轮次，开局前为 0。
 * @property {number} maxGuesses 每位玩家初始猜测次数上限。
 * @property {string|null} category 本局所选同类词组的分类。
 * @property {string|null} currentPlayerId 当前正在提问/猜词的玩家。
 * @property {HedbanzQuestionRecord|null} currentQuestion 当前回合进行中的问答状态。
 * @property {HedbanzPlayerView[]} players 按座位排列的玩家视角（包含他人可见词）。
 * @property {HedbanzPrivateState|null} self 当前座位私有视角，公开/旁观时为 null。
 * @property {HedbanzQuestionRecord[]} qaHistory 已完成的问答历史。
 * @property {HedbanzGuessRecord[]} guessHistory 公开猜测记录。
 * @property {HedbanzRankingEntry[]} rankings 终局排名列表（按名次升序，未结束为空）。
 * @property {string[]} winnerIds 第一名玩家列表（未结束为空）。
 * @property {import("../interaction_rules.js").InteractionSpeech[]} socialHistory 公开点评与感言。
 * @property {string|null} socialSpeakerId 当前社交发言者。
 */

/**
 * 二人以上额头猜词对局。
 * @extends {InteractionGame<HedbanzState>}
 */
export class HedbanzGame extends InteractionGame {
  /**
   * @param {object} [options] 开局配置。
   * @param {readonly string[]} [options.playerIds] 按座位顺序排列的玩家标识。
   * @param {number} [options.maxGuesses=HEDBANZ_DEFAULT_MAX_GUESSES] 每名玩家允许猜错的最大次数。
   * @param {boolean} [options.socialRounds=false] 是否启用猜错点评和终局感言。
   * @param {readonly HedbanzWordGroup[]} [options.wordBank] 词库数据，可通过 loadWordBank() 从 JSON 载入。
   * @param {() => number} [options.random] 抽取词组和分词的随机源。
   */
  constructor({
    playerIds = createInteractionPlayerIds(HEDBANZ_DEFAULT_PLAYERS),
    maxGuesses = HEDBANZ_DEFAULT_MAX_GUESSES,
    socialRounds = false,
    wordBank,
    random = Math.random,
  } = {}) {
    const resolvedMaxGuesses = resolveHedbanzMaxGuesses(maxGuesses);
    const validatedWordBank = wordBank === undefined ? null : validateHedbanzWordBank(wordBank);
    if (validatedWordBank !== null && Array.isArray(playerIds) && playerIds.length >= HEDBANZ_MIN_PLAYERS) {
      getEligibleHedbanzGroups(validatedWordBank, playerIds.length);
    }
    super({
      gameId: GAME_ID,
      playerIds,
      minPlayers: HEDBANZ_MIN_PLAYERS,
      random,
      createRules: (ids) => new HedbanzRules(ids, resolvedMaxGuesses, validatedWordBank, socialRounds),
      options: { maxGuesses: resolvedMaxGuesses, socialRounds },
    });
  }

  /**
   * 从独立的 JSON 文件加载额头猜词词库。
   * @param {URL|string} [url=HEDBANZ_WORD_BANK_URL] 词库 JSON 文件路径。
   * @returns {Promise<HedbanzWordGroup[]>} 校验通过的词库。
   */
  static loadWordBank(url = HEDBANZ_WORD_BANK_URL) {
    return loadHedbanzWordBank(url);
  }

  /**
   * 异步加载默认 JSON 词库并创建额头猜词对局。
   * @param {object} [options] 与构造函数相同的配置选项（若省略 wordBank 将自动从 JSON 加载）。
   * @param {readonly string[]} [options.playerIds] 按座位顺序排列的玩家标识。
   * @param {number} [options.maxGuesses] 每位玩家允许猜错的次数。
   * @param {readonly HedbanzWordGroup[]} [options.wordBank] 自定义词库。
   * @param {URL|string} [options.wordBankUrl] 自定义词库 JSON 地址。
   * @param {() => number} [options.random] 随机源。
   * @returns {Promise<HedbanzGame>} 可直接 start() 的对局实例。
   */
  static async create(options = {}) {
    const { wordBankUrl, ...rest } = options;
    const wordBank = rest.wordBank ?? await HedbanzGame.loadWordBank(wordBankUrl);
    return new HedbanzGame({ ...rest, wordBank });
  }
}

/** 额头猜词的发词、轮流二元问答、猜词消耗与前后名次结算裁判。 */
class HedbanzRules {
  /** @type {readonly string[]} 固定座位顺序。 */
  #ids;
  /** @type {number} 每人最大猜词机会。 */
  #maxGuesses;
  /** @type {HedbanzWordGroup[]|null} 可用词库。 */
  #wordBank;
  /** @type {string|null} 本局同类词组分类。 */
  #category = null;
  /** @type {Map<string, string>} 每位玩家分配到的词。 */
  #words = new Map();
  /** @type {Map<string, HedbanzPlayerStatusValue>} 玩家当前状态。 */
  #statuses = new Map();
  /** @type {Map<string, number>} 每位玩家剩余猜测机会。 */
  #remainingGuesses = new Map();
  /** @type {Map<string, number>} 已确定的玩家排名。 */
  #ranks = new Map();
  /** 下一个猜对玩家获得的靠前名次（从 1 起）。 */
  #nextTopRank = INITIAL_RANK;
  /** 下一个耗尽机会玩家获得的靠后名次（从总人数起）。 */
  #nextBottomRank;
  /** @type {HedbanzPhaseValue} 当前阶段。 */
  #phase = HedbanzPhase.Ready;
  /** 当前回合序号。 */
  #turn = 0;
  /** 当前轮次序号。 */
  #round = 0;
  /** 当前轮到提问的玩家座位索引。 */
  #currentIndex = 0;
  /** @type {{ questionerId: string, targetId: string|null, responderIds: string[], question: string, ballot: InteractionBallot<string>, answers: { playerId: string, answer: string }[] }|null} 当前进行中的提问。 */
  #pendingTurn = null;
  /** @type {boolean} */
  #socialRounds;
  /** 社交发言也按座次排队，所有座位都能参与。 */
  #social = new InteractionDiscussion();
  /** @type {HedbanzQuestionRecord[]} 已完成的问答历史。 */
  #qaHistory = [];
  /** @type {HedbanzGuessRecord[]} 猜测历史记录。 */
  #guessHistory = [];
  /** @type {InteractionActionHistory<HedbanzActionRecord>} 按权限记录的行动历史。 */
  #actionHistory = new InteractionActionHistory();

  /**
   * @param {readonly string[]} ids 已验证的座位。
   * @param {number} maxGuesses 猜测次数上限。
   * @param {HedbanzWordGroup[]|null} wordBank 校验过的词库。
   * @param {boolean} socialRounds 是否安排点评和感言，旧回放默认跳过。
   */
  constructor(ids, maxGuesses, wordBank, socialRounds = false) {
    this.#ids = ids;
    this.#maxGuesses = maxGuesses;
    this.#wordBank = wordBank;
    this.#socialRounds = socialRounds === true;
    this.#nextBottomRank = ids.length;
    for (const id of ids) {
      this.#statuses.set(id, HedbanzPlayerStatus.Active);
      this.#remainingGuesses.set(id, maxGuesses);
    }
  }

  /**
   * @param {() => number} random 开局随机源。
   * @returns {HedbanzSetup} 抽中的同类词组与座位发词。
   */
  createSetup(random) {
    if (this.#wordBank === null) {
      throw new Error("必须提供词库 wordBank（可通过 HedbanzGame.loadWordBank() 从 hedbanz_words.json 加载）。");
    }
    const eligibleGroups = getEligibleHedbanzGroups(this.#wordBank, this.#ids.length);
    const group = eligibleGroups[randomInteractionIndex(eligibleGroups.length, random)];
    const words = shuffleInteractionItems(group.words, random).slice(0, this.#ids.length);
    return { category: group.category, words };
  }

  /**
   * @param {Record<string, unknown>} setup 待校验的开局数据。
   * @returns {HedbanzSetup} 认可的开局记录。
   */
  applySetup(setup) {
    const category = requireNonEmptyText(setup.category, "额头猜词分类必须是非空字符串。");
    if (!Array.isArray(setup.words) || setup.words.length !== this.#ids.length) {
      throw new TypeError("额头猜词发词数量与玩家人数不匹配。");
    }
    const words = setup.words.map((word) => requireNonEmptyText(word, "额头猜词发词包含无效词条。"));
    if (new Set(words).size !== words.length) {
      throw new RangeError("同一局额头猜词分配给玩家的词不能重复。");
    }

    this.#category = category;
    this.#words = new Map(this.#ids.map((id, index) => [id, words[index]]));
    this.#turn = 1;
    this.#round = 1;
    this.#currentIndex = 0;
    this.#phase = HedbanzPhase.AskQuestion;
    return { category, words };
  }

  /**
   * @param {string|null} playerId 玩家视角或公开视角。
   * @returns {HedbanzState} 状态快照。
   */
  getState(playerId) {
    const finished = this.#phase === HedbanzPhase.Finished || this.#phase === HedbanzPhase.Reflection;
    return {
      phase: this.#phase,
      turn: this.#turn,
      round: this.#round,
      maxGuesses: this.#maxGuesses,
      category: this.#category,
      currentPlayerId: this.#phase === HedbanzPhase.Ready || finished ? null : this.#currentPlayerId,
      currentQuestion: this.#pendingTurn === null ? null : {
        turn: this.#turn,
        round: this.#round,
        questionerId: this.#pendingTurn.questionerId,
        targetId: this.#pendingTurn.targetId,
        responderIds: [...this.#pendingTurn.responderIds],
        question: this.#pendingTurn.question,
        answers: [...this.#pendingTurn.answers],
      },
      players: this.#ids.map((id) => this.#buildPlayerView(id, playerId, finished, false)),
      self: playerId === null ? null : this.#getPrivateState(playerId, finished),
      qaHistory: this.#qaHistory,
      guessHistory: this.#guessHistory,
      rankings: finished ? this.#buildRankings() : [],
      winnerIds: finished ? this.#ids.filter((id) => this.#ranks.get(id) === INITIAL_RANK) : [],
      socialHistory: this.#social.getHistory(playerId),
      socialSpeakerId: this.#social.publicSpeakerId,
    };
  }

  /** @returns {Record<string, unknown>} 全知旁观额外状态。 */
  getObserverData() {
    return {
      category: this.#category,
      players: this.#ids.map((id) => this.#buildPlayerView(id, null, true, true)),
      actionHistory: this.#actionHistory.getAll(),
    };
  }

  /** 问答由结构化记录提供，自由发言包含猜错点评和赛后感言。 */
  getSpeechHistory(playerId) {
    return this.#social.getHistory(playerId);
  }

  /**
   * @param {string} playerId 玩家标识。
   * @returns {HedbanzActionRecord[]} 玩家可见的行动记录。
   */
  getVisibleActionHistory(playerId) {
    return this.#actionHistory.getVisible(playerId);
  }

  /**
   * @param {string} playerId 目标座位。
   * @returns {HedbanzRequest|null} 该座位待处理的决策请求。
   */
  getRequest(playerId) {
    if (this.#social.speakerId !== null) return this.#social.getRequest(playerId);
    if (this.#statuses.get(playerId) !== HedbanzPlayerStatus.Active) {
      return null;
    }
    if (this.#phase === HedbanzPhase.AskQuestion && playerId === this.#currentPlayerId) {
      return {
        id: `${this.#turn}:${this.#phase}`,
        type: HedbanzDecisionType.AskQuestion,
        targetIds: this.#activeIds.filter((other) => other !== playerId),
        canTargetAll: true,
      };
    }
    if (this.#phase === HedbanzPhase.AnswerQuestion && this.#pendingTurn?.ballot.canVote(playerId)) {
      return {
        id: `${this.#turn}:${this.#phase}`,
        type: HedbanzDecisionType.AnswerQuestion,
        questionerId: this.#pendingTurn.questionerId,
        targetWord: /** @type {string} */ (this.#words.get(this.#pendingTurn.questionerId)),
        question: this.#pendingTurn.question,
      };
    }
    if (this.#phase === HedbanzPhase.GuessWord && playerId === this.#pendingTurn?.questionerId) {
      return {
        id: `${this.#turn}:${this.#phase}`,
        type: HedbanzDecisionType.GuessWord,
        remainingGuesses: /** @type {number} */ (this.#remainingGuesses.get(playerId)),
        canPass: true,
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
      throw new Error("当前没有有效的额头猜词决策请求。");
    }
    if (request.type === INTERACTION_SPEAK) {
      this.#social.speak(playerId, value);
      if (this.#social.speakerId === null) {
        if (this.#phase === HedbanzPhase.Comment) this.#advanceTurn();
        else this.#phase = HedbanzPhase.Finished;
      }
      return { type, value };
    }
    switch (request.type) {
      case HedbanzDecisionType.AskQuestion:
        return { type, value: this.#applyAskQuestion(playerId, value, request) };
      case HedbanzDecisionType.AnswerQuestion:
        return { type, value: this.#applyAnswerQuestion(playerId, value) };
      case HedbanzDecisionType.GuessWord:
        return { type, value: this.#applyGuessWord(playerId, value) };
      default:
        throw new Error("不支持的额头猜词决策类型。");
    }
  }

  /** @returns {string} 当前回合提问玩家标识。 */
  get #currentPlayerId() {
    return this.#ids[this.#currentIndex];
  }

  /** @returns {string[]} 仍在局内参与游戏的玩家列表。 */
  get #activeIds() {
    return this.#ids.filter((id) => this.#statuses.get(id) === HedbanzPlayerStatus.Active);
  }

  /**
   * @param {string} id 目标玩家。
   * @param {string|null} viewerId 当前查看视角。
   * @param {boolean} finished 游戏是否已结束。
   * @param {boolean} isObserver 是否全知旁观。
   * @returns {HedbanzPlayerView} 玩家视图。
   */
  #buildPlayerView(id, viewerId, finished, isObserver) {
    const status = /** @type {HedbanzPlayerStatusValue} */ (this.#statuses.get(id));
    const canSeeWord = isObserver
      || finished
      || status !== HedbanzPlayerStatus.Active
      || (viewerId !== null && viewerId !== id);
    return {
      playerId: id,
      status,
      remainingGuesses: /** @type {number} */ (this.#remainingGuesses.get(id)),
      rank: this.#ranks.get(id) ?? null,
      word: canSeeWord ? this.#words.get(id) ?? null : null,
    };
  }

  /**
   * @param {string} playerId 当前座位。
   * @param {boolean} finished 游戏是否已结束。
   * @returns {HedbanzPrivateState} 座位私有信息。
   */
  #getPrivateState(playerId, finished) {
    const status = /** @type {HedbanzPlayerStatusValue} */ (this.#statuses.get(playerId));
    const canSeeSelfWord = finished || status !== HedbanzPlayerStatus.Active;
    return {
      playerId,
      status,
      remainingGuesses: /** @type {number} */ (this.#remainingGuesses.get(playerId)),
      rank: this.#ranks.get(playerId) ?? null,
      word: canSeeSelfWord ? this.#words.get(playerId) ?? null : null,
      actionHistory: this.#actionHistory.getVisible(playerId),
      request: this.getRequest(playerId),
    };
  }

  /** @returns {HedbanzRankingEntry[]} 按排名升序排列的终局榜单。 */
  #buildRankings() {
    return [...this.#ids]
      .sort((left, right) => (this.#ranks.get(left) ?? Number.MAX_SAFE_INTEGER) - (this.#ranks.get(right) ?? Number.MAX_SAFE_INTEGER))
      .map((id) => ({
        playerId: id,
        rank: /** @type {number} */ (this.#ranks.get(id)),
        status: /** @type {HedbanzPlayerStatusValue} */ (this.#statuses.get(id)),
        word: /** @type {string} */ (this.#words.get(id)),
      }));
  }

  /**
   * @param {string} playerId 提问玩家。
   * @param {unknown} value 提问内容与目标。
   * @param {Extract<HedbanzRequest, { type: typeof HedbanzDecisionType.AskQuestion }>} request 当前请求。
   * @returns {HedbanzAskValue} 校验后的提问数据。
   */
  #applyAskQuestion(playerId, value, request) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError("提问决策必须提供包含 question 的对象。");
    }
    const raw = /** @type {{ question?: unknown, targetId?: unknown }} */ (value);
    const question = requireNonEmptyText(raw.question, "提问内容必须是非空字符串。");
    const targetId = raw.targetId === undefined || raw.targetId === null
      ? null
      : requireInteractionChoice(raw.targetId, request.targetIds);
    const responderIds = targetId === null ? [...request.targetIds] : [targetId];

    this.#pendingTurn = {
      questionerId: playerId,
      targetId,
      responderIds,
      question,
      ballot: new InteractionBallot(responderIds),
      answers: [],
    };
    this.#phase = HedbanzPhase.AnswerQuestion;
    this.#actionHistory.record(
      { turn: this.#turn, round: this.#round, playerId, type: HedbanzDecisionType.AskQuestion, targetId, question },
      null,
    );
    return { question, targetId };
  }

  /**
   * @param {string} playerId 回答玩家。
   * @param {unknown} value 二元回答内容。
   * @returns {string} 校验后的回答文本。
   */
  #applyAnswerQuestion(playerId, value) {
    const answer = requireNonEmptyText(value, "二元回答必须是非空字符串。");
    const pending = /** @type {NonNullable<typeof this.#pendingTurn>} */ (this.#pendingTurn);
    const completed = pending.ballot.cast(playerId, answer);
    this.#actionHistory.record({
      turn: this.#turn,
      round: this.#round,
      playerId,
      type: HedbanzDecisionType.AnswerQuestion,
      questionerId: pending.questionerId,
      answer,
    });

    if (completed) {
      const answers = pending.ballot.getResult().map(({ playerId: responderId, value: response }) => ({
        playerId: responderId,
        answer: response,
      }));
      pending.answers = answers;
      this.#qaHistory.push({
        turn: this.#turn,
        round: this.#round,
        questionerId: pending.questionerId,
        targetId: pending.targetId,
        responderIds: [...pending.responderIds],
        question: pending.question,
        answers,
      });
      this.#actionHistory.record({
        turn: this.#turn,
        round: this.#round,
        playerId: null,
        type: HEDBANZ_QA_RESULT,
        questionerId: pending.questionerId,
        targetId: pending.targetId,
        question: pending.question,
        answers,
      }, null);
      this.#phase = HedbanzPhase.GuessWord;
    }
    return answer;
  }

  /**
   * @param {string} playerId 决定是否猜词的玩家。
   * @param {unknown} value 猜测的词，或 null 表示放弃本次猜测机会。
   * @returns {string|null} 确认后的猜测词或 null。
   */
  #applyGuessWord(playerId, value) {
    /** @type {string|null} */
    let guess = null;
    /** @type {boolean|null} */
    let correct = null;
    let remainingGuesses = /** @type {number} */ (this.#remainingGuesses.get(playerId));

    if (value !== null) {
      guess = requireNonEmptyText(value, "猜测的词必须是非空字符串，不猜时请提交 null。");
      const actualWord = /** @type {string} */ (this.#words.get(playerId));
      correct = normalizeHedbanzWord(guess) === normalizeHedbanzWord(actualWord);
      if (correct) {
        this.#statuses.set(playerId, HedbanzPlayerStatus.Guessed);
        this.#ranks.set(playerId, this.#nextTopRank);
        this.#nextTopRank += 1;
      } else {
        remainingGuesses -= 1;
        this.#remainingGuesses.set(playerId, remainingGuesses);
        if (remainingGuesses === 0) {
          this.#statuses.set(playerId, HedbanzPlayerStatus.Exhausted);
          this.#ranks.set(playerId, this.#nextBottomRank);
          this.#nextBottomRank -= 1;
        }
      }
    }

    this.#guessHistory.push({ turn: this.#turn, round: this.#round, playerId, guess, correct, remainingGuesses });
    this.#actionHistory.record({
      turn: this.#turn,
      round: this.#round,
      playerId,
      type: HedbanzDecisionType.GuessWord,
      guess,
      correct,
      remainingGuesses,
    }, null);
    this.#pendingTurn = null;
    if (this.#socialRounds && guess !== null && correct === false) {
      this.#phase = HedbanzPhase.Comment;
      this.#social.begin(`${this.#turn}:comment`, this.#round, this.#phase,
        this.#ids.filter(id => id !== playerId), null, false, { turn: this.#turn, targetId: playerId, guess });
    } else {
      this.#advanceTurn();
    }
    return guess;
  }

  /** 检查剩余人数，结束对局或将提问权交给下一位仍在场玩家。 */
  #advanceTurn() {
    const activeIds = this.#activeIds;
    if (activeIds.length < MIN_ACTIVE_PLAYERS_FOR_PLAY) {
      if (activeIds.length === 1) {
        const lastPlayerId = activeIds[0];
        this.#statuses.set(lastPlayerId, HedbanzPlayerStatus.Remaining);
        this.#ranks.set(lastPlayerId, this.#nextTopRank);
      }
      this.#phase = this.#socialRounds ? HedbanzPhase.Reflection : HedbanzPhase.Finished;
      if (this.#socialRounds) {
        this.#social.begin("reflection", this.#round, this.#phase, this.#ids, null, false, { turn: this.#turn });
      }
      return;
    }

    const totalSeats = this.#ids.length;
    let nextIndex = this.#currentIndex;
    for (let offset = 1; offset <= totalSeats; offset += 1) {
      const candidateIndex = (this.#currentIndex + offset) % totalSeats;
      if (this.#statuses.get(this.#ids[candidateIndex]) === HedbanzPlayerStatus.Active) {
        nextIndex = candidateIndex;
        break;
      }
    }
    if (nextIndex <= this.#currentIndex) {
      this.#round += 1;
    }
    this.#currentIndex = nextIndex;
    this.#turn += 1;
    this.#phase = HedbanzPhase.AskQuestion;
  }
}
