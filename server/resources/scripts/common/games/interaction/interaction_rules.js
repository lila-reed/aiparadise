/** 一回合发言使用的可见范围。 */
export const InteractionSpeechChannel = Object.freeze({
  Public: "public",
  Private: "private",
});

/** 互动游戏共用的发言决策标识。 */
export const INTERACTION_SPEAK = "speak";

/** 默认随机范围和 URL 协议常量。 */
const MIN_RANDOM_SAMPLE = 0;
const MAX_RANDOM_SAMPLE = 1;
const FILE_PROTOCOL = "file:";
const DEFAULT_PLAYER_PREFIX = "player-";

/**
 * 深拷贝可 JSON 序列化的游戏数据，避免外部修改内部状态。
 * @template Data
 * @param {Data} data 待复制的数据。
 * @returns {Data} 独立副本。
 */
export function copyInteractionData(data) {
  return JSON.parse(JSON.stringify(data));
}

/**
 * 按操作发生时的座位权限保存行动记录，供实时对局和回放共用。
 * @template {{ playerId: string|null }} Action
 */
export class InteractionActionHistory {
  /** @type {{ action: Action, audience: readonly string[]|null }[]} 已确认的行动及其可见听众。 */
  #entries = [];

  /**
   * @param {Action} action 已由裁判验证的行动。
   * @param {readonly string[]|null} [audience] 有权查看行动的座位，null 表示全场公开。
   */
  record(action, audience = action.playerId === null ? null : [action.playerId]) {
    this.#entries.push({ action, audience: audience === null ? null : [...audience] });
  }

  /**
   * @param {string|null} playerId 查看记录的座位，null 表示只读取公开行动。
   * @returns {Action[]} 该座位按实际提交顺序可见的行动。
   */
  getVisible(playerId) {
    return this.#entries
      .filter(({ audience }) => audience === null || (playerId !== null && audience.includes(playerId)))
      .map(({ action }) => action);
  }

  /** @returns {Action[]} 全知旁观可以读取的所有已发生行动。 */
  getAll() {
    return this.#entries.map(({ action }) => action);
  }
}

/**
 * @typedef {object} InteractionDecision
 * @property {string} type 决策类型，必须与当前请求一致。
 * @property {unknown} value 决策内容，由对应规则验证。
 */

/**
 * @typedef {object} InteractionRequest
 * @property {string} id 当前决策的标识，可用于拒绝过期提交。
 * @property {string} type 游戏期待的决策类型。
 */

/**
 * @typedef {object} InteractionSpeechRequest
 * @property {string} id 本次发言的标识。
 * @property {typeof INTERACTION_SPEAK} type 发言类型。
 * @property {"public"|"private"} channel 发言范围。
 * @property {string} topic 发言场景，由各游戏定义。
 * @property {boolean} allowSkip 是否允许提交 null 跳过发言。
 * @property {string} [targetId] 本次发言面向的玩家。
 * @property {string} [guess] 被点评的猜测。
 */

/**
 * @typedef {object} InteractionSpeech
 * @property {string} playerId 发言玩家。
 * @property {number} round 发言所在轮次，从 1 开始。
 * @property {"public"|"private"} channel 发言范围。
 * @property {string} topic 发言场景。
 * @property {string|null} text 发言内容，null 表示跳过。
 * @property {string} [requestId] 用于关联语音的发言请求编号。
 * @property {number} [turn] 发言所在的回合。
 * @property {string} [targetId] 被点评玩家。
 */

/** 管理按座位轮流发言的队列及各视角可读的历史。 */
export class InteractionDiscussion {
  /** @type {{ turn?: number, targetId?: string, guess?: string }|undefined} 公开点评和感言的关联信息。 */
  #context;
  /** @type {{ id: string, round: number, topic: string, speakers: readonly string[], audience: readonly string[]|null, allowSkip: boolean }|null} 当前发言安排。 */
  #current = null;
  /** 当前发言者在安排中的索引。 */
  #index = 0;
  /** @type {{ speech: InteractionSpeech, audience: readonly string[]|null }[]} 带可见范围的发言历史。 */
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
   * @param {boolean} [allowSkip=true] 是否允许提交 null 跳过发言。
   * @param {{ turn?: number, targetId?: string, guess?: string }} [context] 需要关联语音或点评对象的发言信息。
   */
  begin(id, round, topic, speakers, audience = null, allowSkip = true, context) {
    this.#context = context;
    this.#current = {
      id,
      round,
      topic,
      speakers: [...speakers],
      audience: audience === null ? null : [...audience],
      allowSkip,
    };
    this.#index = 0;
  }

  /**
   * @param {string} playerId 请求视角。
   * @returns {InteractionSpeechRequest|null} 当前发言者的发言请求。
   */
  getRequest(playerId) {
    const current = this.#current;
    if (current === null || this.speakerId !== playerId) {
      return null;
    }
    return {
      id: `${current.id}:speech:${this.#index}`,
      type: INTERACTION_SPEAK,
      channel: current.audience === null ? InteractionSpeechChannel.Public : InteractionSpeechChannel.Private,
      topic: current.topic,
      allowSkip: current.allowSkip,
      ...this.#context,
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
    if (text === null) {
      if (!current.allowSkip) {
        throw new TypeError("本轮发言必须提供非空文本，不能跳过。");
      }
    } else if (typeof text !== "string" || text.trim().length === 0) {
      throw new TypeError(current.allowSkip ? "发言必须提供非空文本，跳过时请提交 null。" : "发言必须提供非空文本。");
    }
    const { audience, round, topic } = current;
    const details = this.#context && { requestId: request.id, turn: this.#context.turn, targetId: request.targetId };
    this.#history.push({ speech: { playerId, round, topic, channel: request.channel, text, ...details }, audience });
    this.#index += 1;
    if (this.speakerId === null) {
      this.#current = null;
    }
  }

  /**
   * @param {string|null} playerId 玩家视角，null 表示旁观或公开视角。
   * @returns {InteractionSpeech[]} 按发言顺序排列的可见历史。
   */
  getHistory(playerId) {
    return this.#history
      .filter(({ audience }) => audience === null || (playerId !== null && audience.includes(playerId)))
      .map(({ speech }) => ({ ...speech }));
  }

  /** @returns {InteractionSpeech[]} 全知旁观可以读取的所有已提交发言。 */
  getAll() {
    return this.#history.map(({ speech }) => ({ ...speech }));
  }
}

/**
 * 收集一轮密封投票或平行解答，按顺序交给裁判结算。
 * @template Value
 */
export class InteractionBallot {
  /** @type {readonly string[]} 有权提交的座位。 */
  #voters;
  /** @type {Map<string, Value>} 已提交的结果。 */
  #votes = new Map();

  /** @param {readonly string[]} voters 有权提交的座位。 */
  constructor(voters) {
    this.#voters = [...voters];
  }

  /** @returns {boolean} 是否已经收齐全部提交。 */
  get isComplete() {
    return this.#votes.size === this.#voters.length;
  }

  /**
   * @param {string} playerId 玩家标识。
   * @returns {boolean} 玩家是否有权且尚未提交。
   */
  canVote(playerId) {
    return this.#voters.includes(playerId) && !this.#votes.has(playerId);
  }

  /**
   * @param {string} playerId 提交玩家。
   * @param {Value} value 提交内容。
   * @returns {boolean} 是否已经收齐全部提交。
   */
  cast(playerId, value) {
    if (!this.canVote(playerId)) {
      throw new Error("当前玩家没有待提交的记录。");
    }
    this.#votes.set(playerId, value);
    return this.isComplete;
  }

  /** @returns {{ playerId: string, value: Value }[]} 按座位排列的全量记录。 */
  getResult() {
    if (!this.isComplete) {
      throw new Error("尚未收齐全部提交。");
    }
    return this.#voters.map((playerId) => ({
      playerId,
      value: /** @type {Value} */ (this.#votes.get(playerId)),
    }));
  }
}

/**
 * @param {number} count 默认玩家人数。
 * @returns {string[]} 按座位顺序排列的默认玩家标识。
 */
export function createInteractionPlayerIds(count) {
  return Array.from({ length: count }, (_, index) => `${DEFAULT_PLAYER_PREFIX}${index + 1}`);
}

/**
 * @param {number} count 抽样范围上界。
 * @param {() => number} random 返回 [0, 1) 的随机源。
 * @returns {number} 范围内的随机索引。
 */
export function randomInteractionIndex(count, random) {
  if (!Number.isInteger(count) || count <= 0) {
    throw new RangeError("抽样数量必须是正整数。");
  }
  const value = random();
  if (!Number.isFinite(value) || value < MIN_RANDOM_SAMPLE || value >= MAX_RANDOM_SAMPLE) {
    throw new RangeError("发牌随机源必须返回 [0, 1) 内的数值。");
  }
  return Math.floor(value * count);
}

/**
 * @template Item
 * @param {readonly Item[]} items 待洗牌的条目列表。
 * @param {() => number} random 返回 [0, 1) 的随机源。
 * @returns {Item[]} 洗牌后的独立副本。
 */
export function shuffleInteractionItems(items, random) {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = randomInteractionIndex(index + 1, random);
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

/**
 * @template Choice
 * @param {unknown} value 提交的选项。
 * @param {readonly Choice[]} choices 当前合法选项。
 * @returns {Choice} 校验过的选项。
 */
export function requireInteractionChoice(value, choices) {
  if (!choices.includes(/** @type {Choice} */ (value))) {
    throw new RangeError("决策选项不合法。");
  }
  return /** @type {Choice} */ (value);
}

/**
 * 校验非空文本，返回去除首尾空白后的字符串。
 * @param {unknown} value 待校验文本。
 * @param {string} [message] 错误提示。
 * @returns {string} 非空文本。
 */
export function requireNonEmptyText(value, message = "文本内容必须是非空字符串。") {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(message);
  }
  return value.trim();
}

/**
 * 在浏览器和 Node.js 环境中以纯 JS 方式加载并校验外部 JSON 词库。
 * @template WordBank
 * @param {URL} defaultUrl 默认词库 JSON 地址。
 * @param {(raw: unknown) => WordBank} validate 词库校验函数。
 * @param {URL|string} [url=defaultUrl] 可选的自定义词库地址。
 * @returns {Promise<WordBank>} 校验通过的词库副本。
 */
export async function loadInteractionWordBank(defaultUrl, validate, url = defaultUrl) {
  let targetUrl;
  if (url instanceof URL) {
    targetUrl = url;
  } else if (typeof url === "string") {
    targetUrl = new URL(url, defaultUrl);
  } else {
    throw new TypeError("词库地址必须是 URL 或字符串。");
  }

  let raw;
  if (targetUrl.protocol !== FILE_PROTOCOL && typeof fetch === "function") {
    const response = await fetch(targetUrl);
    if (!response.ok) {
      throw new Error(`加载词库失败（HTTP ${response.status}）。`);
    }
    raw = await response.json();
  } else {
    const loaded = await import(targetUrl.href, { with: { type: "json" } });
    raw = loaded.default;
  }
  return validate(raw);
}
