/** 一回合发言使用的可见范围。 */
export const DeductionSpeechChannel = Object.freeze({
  Public: "public",
  Private: "private",
});

/** 两种游戏共同的发言决策。 */
export const DEDUCTION_SPEAK = "speak";

/**
 * 按操作发生时的座位权限保存行动记录，供实时对局和回放共用。
 * @template {{ playerId: string|null }} Action
 */
export class DeductionActionHistory {
  /** @type {{ action: Action, audience: readonly string[]|null }[]} 已确认的行动及其听众。 */
  #entries = [];

  /**
   * @param {Action} action 已由裁判验证的行动。
   * @param {readonly string[]|null} [audience] 有权查看行动的座位，无行动者的裁判事件对全场公开。
   */
  record(action, audience = action.playerId === null ? null : [action.playerId]) {
    this.#entries.push({ action, audience: audience === null ? null : [...audience] });
  }

  /**
   * @param {string|null} playerId 查看记录的座位，null 表示只读取公开行动。
   * @returns {Action[]} 该座位按实际提交顺序可见的行动。
   */
  getVisible(playerId) {
    return this.#entries.filter(({ audience }) => audience === null || (playerId !== null && audience.includes(playerId)))
      .map(({ action }) => action);
  }

  /** @returns {Action[]} 全知旁观可以读取的所有已发生行动。 */
  getAll() {
    return this.#entries.map(({ action }) => action);
  }
}

/**
 * @typedef {object} DeductionDecision
 * @property {string} type 决策类型，必须与当前请求一致。
 * @property {unknown} value 决策内容，由对应规则验证。
 */

/**
 * @typedef {object} DeductionRequest
 * @property {string} id 当前决策的标识，可用于拒绝过期提交。
 * @property {string} type 游戏期待的决策类型。
 */

/**
 * @typedef {object} DeductionSpeechRequest
 * @property {string} id 本次发言的标识。
 * @property {typeof DEDUCTION_SPEAK} type 发言类型。
 * @property {"public"|"private"} channel 发言范围。
 * @property {string} topic 发言场景，由各游戏定义。
 */

/**
 * @typedef {object} DeductionSpeech
 * @property {string} requestId 裁判分配的发言编号，同轮多次组队时仍能准确关联语音。
 * @property {string} playerId 发言玩家。
 * @property {number} round 发言所在轮次，从 1 开始。
 * @property {"public"|"private"} channel 发言范围。
 * @property {string} topic 发言场景。
 * @property {string|null} text 发言内容，null 表示跳过。
 */

/** 管理按座位轮流发言的队列及各视角可读的历史。 */
export class DeductionDiscussion {
  /** @type {{ id: string, round: number, topic: string, speakers: readonly string[], audience: readonly string[]|null }|null} 当前发言安排。 */
  #current = null;
  /** 当前发言者在安排中的索引。 */
  #index = 0;
  /** @type {{ speech: DeductionSpeech, audience: readonly string[]|null }[]} 带可见范围的历史。 */
  #history = [];

  /** @returns {string|null} 当前发言者。 */
  get speakerId() {
    return this.#current?.speakers[this.#index] ?? null;
  }

  /** @returns {string|null} 可以对全场显示的当前发言者。 */
  get publicSpeakerId() {
    return this.#current?.audience === null ? this.speakerId : null;
  }

  /**
   * @param {string} id 由游戏提供的讨论标识。
   * @param {number} round 当前轮次。
   * @param {string} topic 发言场景。
   * @param {readonly string[]} speakers 有序发言者。
   * @param {readonly string[]|null} [audience] 固定听众，null 表示公开。
   */
  begin(id, round, topic, speakers, audience = null) {
    this.#current = { id, round, topic, speakers: [...speakers], audience: audience === null ? null : [...audience] };
    this.#index = 0;
  }

  /**
   * @param {string} playerId 请求视角。
   * @returns {DeductionSpeechRequest|null} 当前发言者的发言请求。
   */
  getRequest(playerId) {
    const current = this.#current;
    if (current === null || this.speakerId !== playerId) {
      return null;
    }
    return {
      id: `${current.id}:speech:${this.#index}`,
      type: DEDUCTION_SPEAK,
      channel: current.audience === null ? DeductionSpeechChannel.Public : DeductionSpeechChannel.Private,
      topic: current.topic,
    };
  }

  /**
   * @param {string} playerId 当前发言者。
   * @param {unknown} text 发言内容或跳过。
   */
  speak(playerId, text) {
    const current = this.#current;
    const request = this.getRequest(playerId);
    if (current === null || request === null) {
      throw new Error("当前玩家未轮到发言。");
    }
    if (text !== null && (typeof text !== "string" || text.trim().length === 0)) {
      throw new TypeError("发言必须提供非空文本，跳过时请提交 null。");
    }
    const { audience, round, topic } = current;
    this.#history.push({ speech: { requestId: request.id, playerId, round, topic, channel: request.channel, text }, audience });
    this.#index += 1;
    if (this.speakerId === null) {
      this.#current = null;
    }
  }

  /**
   * @param {string|null} playerId 玩家视角，null 表示旁观。
   * @returns {DeductionSpeech[]} 按发言顺序排列的可见历史。
   */
  getHistory(playerId) {
    return this.#history
      .filter(({ audience }) => audience === null || (playerId !== null && audience.includes(playerId)))
      .map(({ speech }) => ({ ...speech }));
  }

  /** @returns {DeductionSpeech[]} 全知旁观可以读取的所有已提交发言。 */
  getAll() {
    return this.#history.map(({ speech }) => ({ ...speech }));
  }
}

/** 收集一轮密封选票，按座位顺序交给裁判结算。 */
export class DeductionBallot {
  /** @type {readonly string[]} 有投票权的座位。 */
  #voters;
  /** @type {Map<string, string|boolean|null>} 已投选票，null 表示弃票。 */
  #votes = new Map();

  /** @param {readonly string[]} voters 有投票权的座位。 */
  constructor(voters) {
    this.#voters = [...voters];
  }

  /** @returns {boolean} 是否已经收齐选票。 */
  get isComplete() {
    return this.#votes.size === this.#voters.length;
  }

  /**
   * @param {string} playerId 玩家标识。
   * @returns {boolean} 玩家是否有权且尚未投票。
   */
  canVote(playerId) {
    return this.#voters.includes(playerId) && !this.#votes.has(playerId);
  }

  /**
   * @param {string} playerId 投票玩家。
   * @param {string|boolean|null} value 选票。
   * @returns {boolean} 是否已经收齐选票。
   */
  cast(playerId, value) {
    if (!this.canVote(playerId)) {
      throw new Error("当前玩家没有待提交的选票。");
    }
    this.#votes.set(playerId, value);
    return this.isComplete;
  }

  /** @returns {{ playerId: string, value: string|boolean|null }[]} 按座位排列的全量选票。 */
  getResult() {
    if (!this.isComplete) {
      throw new Error("尚未收齐选票。");
    }
    return this.#voters.map((playerId) => ({ playerId, value: this.#votes.get(playerId) ?? null }));
  }
}

/**
 * @param {number} count 默认玩家人数。
 * @returns {string[]} 按座位顺序排列的默认玩家标识。
 */
export function createDeductionPlayerIds(count) {
  return Array.from({ length: count }, (_, index) => `player-${index + 1}`);
}

/**
 * @param {number} count 抽样范围上界。
 * @param {() => number} random 返回 [0, 1) 的随机源。
 * @returns {number} 范围内的随机索引。
 */
export function randomDeductionIndex(count, random) {
  const value = random();
  if (!Number.isFinite(value) || value < 0 || value >= 1) {
    throw new RangeError("发牌随机源必须返回 [0, 1) 内的数值。");
  }
  return Math.floor(value * count);
}

/**
 * @param {readonly string[]} roles 按板型配置的身份牌。
 * @param {() => number} random 发牌随机源。
 * @returns {string[]} 洗牌后的独立牌组。
 */
export function shuffleDeductionRoles(roles, random) {
  const deck = [...roles];
  for (let index = deck.length - 1; index > 0; index -= 1) {
    const other = randomDeductionIndex(index + 1, random);
    [deck[index], deck[other]] = [deck[other], deck[index]];
  }
  return deck;
}

/**
 * @param {unknown} roles 待校验的回放身份牌。
 * @param {readonly string[]} deck 配置要求的身份牌。
 * @returns {string[]} 校验后的独立牌组。
 */
export function requireDeductionDeal(roles, deck) {
  if (!Array.isArray(roles) || roles.length !== deck.length || roles.some((role) => typeof role !== "string")) {
    throw new TypeError("身份牌组无效。");
  }
  const expected = [...deck].sort();
  const actual = [...roles].sort();
  if (expected.some((role, index) => role !== actual[index])) {
    throw new RangeError("身份牌组与板型不匹配。");
  }
  return [...roles];
}

/**
 * @template Choice
 * @param {unknown} value 提交的选项。
 * @param {readonly Choice[]} choices 当前合法选项。
 * @returns {Choice} 校验过的选项。
 */
export function requireDeductionChoice(value, choices) {
  if (!choices.includes(/** @type {Choice} */ (value))) {
    throw new RangeError("决策选项不合法。");
  }
  return /** @type {Choice} */ (value);
}
