import { randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  INTERACTION_BOT_DELAYS,
  INTERACTION_MAX_ROOM_PLAYERS,
  INTERACTION_MODE,
  INTERACTION_SEAT_TYPE,
} from '../../../resources/scripts/common/games/interaction/interaction_online_protocol.js';
import {
  createInteractionPlayerIds,
  INTERACTION_SPEAK,
} from '../../../resources/scripts/common/games/interaction/interaction_rules.js';
import {
  resolveUndercoverCount,
  UNDERCOVER_MIN_PLAYERS,
  UndercoverDecisionType,
  UndercoverGame,
  UndercoverGameBotContainer,
  UndercoverPhase,
  validateUndercoverWordBank,
} from '../../../resources/scripts/common/games/interaction/undercover/index.js';
import {
  HEDBANZ_DEFAULT_MAX_GUESSES,
  HEDBANZ_MIN_PLAYERS,
  HedbanzBinaryAnswer,
  HedbanzDecisionType,
  HedbanzGame,
  HedbanzGameBotContainer,
  HedbanzPhase,
  resolveHedbanzMaxGuesses,
  validateHedbanzWordBank,
} from '../../../resources/scripts/common/games/interaction/hedbanz/index.js';

/** 互动玩法标识与座位控制方式类型。 */
export type InteractionMode = typeof INTERACTION_MODE[keyof typeof INTERACTION_MODE];
export type InteractionSeatType = typeof INTERACTION_SEAT_TYPE[keyof typeof INTERACTION_SEAT_TYPE];
type Game = UndercoverGame | HedbanzGame;
type Bot = UndercoverGameBotContainer | HedbanzGameBotContainer;

/** 联机房间的规则与座位配置。 */
export type InteractionRoomSettings = {
  /** 总座位数（2 人以上或 4 人以上）。 */
  playerCount: number;
  /** 按座次排列的座位类型（1 号座恒为房主真人）。 */
  types: InteractionSeatType[];
  /** Bot 自动操作的等待延时（毫秒）。 */
  botDelay: number;
} & (
  { mode: typeof INTERACTION_MODE.Undercover; undercoverCount: number }
  | { mode: typeof INTERACTION_MODE.Hedbanz; maxGuesses: number }
);

const SHUFFLE_RANGE = 2 ** 32;
const MAX_GUESSES_LIMIT = 20;
const UTF8_ENCODING = 'utf8';
const UNDERCOVER_WORDS_URL = new URL('../../../resources/config/undercover_words.json', import.meta.url);
const HEDBANZ_WORDS_URL = new URL('../../../resources/config/hedbanz_words.json', import.meta.url);
const UNDERCOVER_CLUE_TEMPLATES = [
  '这是一个日常生活中经常接触到的事物。',
  '它具有比较鲜明的外形或功能特征。',
  '和刚才其他人描述的方向有些关联，但不完全相同。',
  '通常在特定场景或人群中比较常见。',
];
const HEDBANZ_QUESTIONS = [
  '它是活的生物吗？',
  '日常生活中常见吗？',
  '它通常比书包大吗？',
  '它是人造物品吗？',
  '它可以食用吗？',
  '它经常在室内见到吗？',
];
const HEDBANZ_ANIMAL_WORDS = new Set(['大象', '长颈鹿', '企鹅', '海豚', '袋鼠', '熊猫', '狮子', '孔雀', '猫头鹰', '章鱼', '考拉', '斑马']);
const HEDBANZ_EDIBLE_CATEGORIES = new Set(['水果', '食物']);
const HEDBANZ_LIVING_CATEGORIES = new Set(['动物', '职业']);
const HEDBANZ_MANMADE_CATEGORIES = new Set(['日常用品', '交通工具', '食物', '乐器', '电子产品']);
const HEDBANZ_LARGE_WORDS = new Set(['大象', '长颈鹿', '海豚', '熊猫', '狮子', '斑马', '汽车', '火车', '飞机', '轮船', '地铁', '直升机', '热气球', '公交车', '出租车', '帆船', '钢琴', '大提琴', '火山', '瀑布', '冰川', '森林', '沙漠', '大海']);

/** 校验 JSON 对象，供房间设置和操作消息读取。 */
export function readObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('无效的房间消息。');
  }
  return value as Record<string, unknown>;
}

/** 校验并标准化房主设置。 */
export function parseRoomSettings(value: unknown): InteractionRoomSettings {
  const { mode, playerCount, types, botDelay, undercoverCount, maxGuesses } = readObject(value);
  if (mode !== INTERACTION_MODE.Undercover && mode !== INTERACTION_MODE.Hedbanz) {
    throw new Error('请选择互动社交玩法。');
  }
  const minPlayers = mode === INTERACTION_MODE.Undercover ? UNDERCOVER_MIN_PLAYERS : HEDBANZ_MIN_PLAYERS;
  if (typeof playerCount !== 'number' || !Number.isInteger(playerCount)
    || playerCount < minPlayers || playerCount > INTERACTION_MAX_ROOM_PLAYERS) {
    throw new Error(`该玩法人数需在 ${minPlayers}–${INTERACTION_MAX_ROOM_PLAYERS} 人之间。`);
  }
  if (!Array.isArray(types) || types.length !== playerCount || types[0] !== INTERACTION_SEAT_TYPE.Human
    || types.some((type) => type !== INTERACTION_SEAT_TYPE.Human && type !== INTERACTION_SEAT_TYPE.Bot)) {
    throw new Error('玩家座位设置无效，1 号座需留给房主。');
  }
  if (typeof botDelay !== 'number' || !(INTERACTION_BOT_DELAYS as readonly number[]).includes(botDelay)) {
    throw new Error('Bot 响应延时无效。');
  }

  if (mode === INTERACTION_MODE.Undercover) {
    const resolvedUndercoverCount = resolveUndercoverCount(
      playerCount,
      typeof undercoverCount === 'number' ? undercoverCount : undefined,
    );
    return {
      mode,
      playerCount,
      types: types as InteractionSeatType[],
      botDelay,
      undercoverCount: resolvedUndercoverCount,
    };
  }

  const candidateGuesses = maxGuesses === undefined ? HEDBANZ_DEFAULT_MAX_GUESSES : maxGuesses;
  if (typeof candidateGuesses !== 'number' || candidateGuesses > MAX_GUESSES_LIMIT) {
    throw new Error(`猜测机会需在 1–${MAX_GUESSES_LIMIT} 次之间。`);
  }
  const resolvedMaxGuesses = resolveHedbanzMaxGuesses(candidateGuesses);
  return {
    mode,
    playerCount,
    types: types as InteractionSeatType[],
    botDelay,
    maxGuesses: resolvedMaxGuesses,
  };
}

/** 从磁盘读取并校验最新词库 JSON，支持无需重启直接更新词库文件。 */
async function loadWordBankFromDisk(mode: InteractionMode) {
  if (mode === INTERACTION_MODE.Undercover) {
    const raw = JSON.parse(await readFile(UNDERCOVER_WORDS_URL, UTF8_ENCODING));
    return validateUndercoverWordBank(raw);
  }
  const raw = JSON.parse(await readFile(HEDBANZ_WORDS_URL, UTF8_ENCODING));
  return validateHedbanzWordBank(raw);
}

/** 为谁是卧底 Bot 座位创建基础自动策略。 */
function createUndercoverBotContainer(): UndercoverGameBotContainer {
  return new UndercoverGameBotContainer({
    speak: (state) => {
      const roundIndex = Math.max(0, state.round - 1);
      const seatIndex = state.players.findIndex((player) => player.playerId === state.self?.playerId);
      const template = UNDERCOVER_CLUE_TEMPLATES[(roundIndex + Math.max(0, seatIndex)) % UNDERCOVER_CLUE_TEMPLATES.length];
      return `${template}（第 ${state.round} 轮）`;
    },
    decide: (state) => {
      const request = state.self?.request;
      if (!request || request.type !== UndercoverDecisionType.Vote) {
        throw new Error('谁是卧底 Bot 当前没有可用的投票请求。');
      }
      const targetIndex = (state.round + request.targetIds.length) % request.targetIds.length;
      return { type: UndercoverDecisionType.Vote, value: request.targetIds[targetIndex] };
    },
  });
}

/** 根据额头猜词当前分类与目标词给出一致的二元回答。 */
function answerHedbanzBinaryQuestion(question: string, category: string | null, targetWord: string): string {
  if (question.includes('生物')) {
    return HEDBANZ_LIVING_CATEGORIES.has(category ?? '') || HEDBANZ_ANIMAL_WORDS.has(targetWord)
      ? HedbanzBinaryAnswer.Yes
      : HedbanzBinaryAnswer.No;
  }
  if (question.includes('大')) {
    return HEDBANZ_LARGE_WORDS.has(targetWord) ? HedbanzBinaryAnswer.Big : HedbanzBinaryAnswer.Small;
  }
  if (question.includes('人造')) {
    return HEDBANZ_MANMADE_CATEGORIES.has(category ?? '') ? HedbanzBinaryAnswer.Yes : HedbanzBinaryAnswer.No;
  }
  if (question.includes('食用')) {
    return HEDBANZ_EDIBLE_CATEGORIES.has(category ?? '') ? HedbanzBinaryAnswer.Yes : HedbanzBinaryAnswer.No;
  }
  return targetWord.length >= 2 ? HedbanzBinaryAnswer.Yes : HedbanzBinaryAnswer.No;
}

/** 为额头猜词 Bot 座位创建基础自动策略。 */
function createHedbanzBotContainer(categoryWords: Map<string, string[]>): HedbanzGameBotContainer {
  return new HedbanzGameBotContainer({
    decide: (state) => {
      const request = state.self?.request;
      if (!request) {
        throw new Error('额头猜词 Bot 当前没有可用的决策请求。');
      }
      if (request.type === HedbanzDecisionType.AskQuestion) {
        const question = HEDBANZ_QUESTIONS[(state.turn - 1) % HEDBANZ_QUESTIONS.length];
        return {
          type: HedbanzDecisionType.AskQuestion,
          value: { question, targetId: request.targetIds[0] ?? null },
        };
      }
      if (request.type === HedbanzDecisionType.AnswerQuestion) {
        return {
          type: HedbanzDecisionType.AnswerQuestion,
          value: answerHedbanzBinaryQuestion(request.question, state.category, request.targetWord),
        };
      }
      const selfId = state.self?.playerId;
      const shouldGuess = state.round >= 2 || request.remainingGuesses === 1;
      if (!shouldGuess) {
        return { type: HedbanzDecisionType.GuessWord, value: null };
      }
      const visibleWords = new Set(state.players.filter((player) => player.playerId !== selfId).map((player) => player.word));
      const pool = (state.category ? categoryWords.get(state.category) : undefined) ?? [];
      const candidate = pool.find((word) => !visibleWords.has(word)) ?? null;
      return { type: HedbanzDecisionType.GuessWord, value: candidate };
    },
  });
}

/** 仅在服务端运行的互动社交权威对局、私有快照分发与 Bot 调度。 */
export class InteractionMatch {
  /** 防止旧局的延迟事件影响当前对局。 */
  readonly id = randomUUID();
  /** 服务端权威游戏引擎。 */
  private readonly game: Game;
  /** 本局由服务端托管的 Bot 座位。 */
  private readonly bots = new Map<string, Bot>();
  /** 唯一等待执行的 Bot 定时器。 */
  private timer?: NodeJS.Timeout;
  /** 是否有异步 Bot 步骤正在执行。 */
  private stepping = false;
  /** 对局是否已停止。 */
  private stopped = false;
  private paused = false;

  private constructor(
    private readonly settings: InteractionRoomSettings,
    game: Game,
    hedbanzCategoryWords: Map<string, string[]>,
    private readonly onChange: () => void,
    private readonly onFailure: (error: unknown) => void,
  ) {
    this.game = game;
    const seatIds = createInteractionPlayerIds(settings.playerCount);
    seatIds.forEach((seatId, index) => {
      if (settings.types[index] === INTERACTION_SEAT_TYPE.Bot) {
        this.addBot(seatId, hedbanzCategoryWords);
      }
    });
    this.game.start();
  }

  /** 从磁盘加载对应玩法的词库并创建权威对局。 */
  static async create(
    settings: InteractionRoomSettings,
    onChange: () => void,
    onFailure: (error: unknown) => void,
  ): Promise<InteractionMatch> {
    const wordBank = await loadWordBankFromDisk(settings.mode);
    const playerIds = createInteractionPlayerIds(settings.playerCount);
    const random = () => randomInt(SHUFFLE_RANGE) / SHUFFLE_RANGE;
    const categoryWords = new Map<string, string[]>();
    let game: Game;
    if (settings.mode === INTERACTION_MODE.Undercover) {
      game = new UndercoverGame({
        playerIds,
        undercoverCount: settings.undercoverCount,
        wordBank: wordBank as ReturnType<typeof validateUndercoverWordBank>,
        random,
      });
    } else {
      const validated = wordBank as ReturnType<typeof validateHedbanzWordBank>;
      for (const group of validated) {
        categoryWords.set(group.category, group.words);
      }
      game = new HedbanzGame({
        playerIds,
        maxGuesses: settings.maxGuesses,
        wordBank: validated,
        random,
      });
    }
    return new InteractionMatch(settings, game, categoryWords, onChange, onFailure);
  }

  /** 对局是否已正常进入终局。 */
  get finished(): boolean {
    return this.game instanceof UndercoverGame
      ? this.game.getState().phase === UndercoverPhase.Finished
      : this.game.getState().phase === HedbanzPhase.Finished;
  }

  /** 终局后或异常停止后允许导出回放，局内保密词条和身份。 */
  get canExport(): boolean {
    return this.stopped || this.finished;
  }

  /** 为指定座位生成隔离后的状态快照。 */
  snapshot(seat: string) {
    return {
      state: this.game.getState(seat),
      canExport: this.canExport,
    };
  }

  /** 计算本局结束后各座位应得的积分增量。 */
  getMatchScores(): Record<string, number> {
    const state = this.game.getState();
    if (!this.finished) return {};
    if (this.game instanceof UndercoverGame) {
      const undercoverState = state as ReturnType<UndercoverGame['getState']>;
      return Object.fromEntries(undercoverState.players.map((player) => [player.playerId, player.score ?? 0]));
    }
    const hedbanzState = state as ReturnType<HedbanzGame['getState']>;
    const count = hedbanzState.players.length;
    return Object.fromEntries(hedbanzState.players.map((player) => [
      player.playerId,
      player.rank !== null ? Math.max(0, count - player.rank) : 0,
    ]));
  }

  /** 导出标准可回放数据。 */
  exportDataset() {
    if (!this.canExport) {
      throw new Error('对局结束后才可导出回放数据。');
    }
    return this.game.exportReplayDataset();
  }

  /** 停止定时器并撤销未完成的 Bot 注册。 */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    for (const bot of this.bots.values()) {
      bot.unregister();
    }
  }

  /** 暂停无人在线房间的 Bot 调度。 */
  pause(): void {
    this.paused = true;
    clearTimeout(this.timer);
  }

  /** 恢复有真人重新连接后的 Bot 调度。 */
  resume(): void {
    if (!this.paused || this.stopped) return;
    this.paused = false;
    this.schedule();
  }

  /** 处理经服务端验证身份后的真人座位决策。 */
  move(seat: string, message: Record<string, unknown>): void {
    if (this.bots.has(seat)) {
      throw new Error('该座位由 Bot 控制。');
    }
    if (this.finished) {
      throw new Error('本局已结束，无法继续操作。');
    }
    const { decision, requestId } = message;
    if (typeof decision !== 'object' || decision === null || Array.isArray(decision)) {
      throw new Error('无效的玩家决策格式。');
    }
    const { type, value } = decision as { type?: unknown; value?: unknown };
    if (typeof type !== 'string') {
      throw new Error('缺少有效的决策类型。');
    }
    const currentRequest = this.game.getState(seat).self?.request;
    if (!currentRequest) {
      throw new Error('当前尚未轮到你操作。');
    }
    if (typeof requestId !== 'string' || requestId !== currentRequest.id) {
      throw new Error('游戏状态已更新，请按当前提示操作。');
    }
    if (type !== currentRequest.type && type !== INTERACTION_SPEAK) {
      throw new Error('决策类型与当前请求不一致。');
    }
    this.game.submitDecision(seat, { type, value }, requestId);
    this.onChange();
    this.schedule();
  }

  /** 安排下一个待决策 Bot 席位执行操作。 */
  schedule(): void {
    clearTimeout(this.timer);
    if (this.stopped || this.paused || this.stepping || this.finished) return;
    const nextBotSeat = [...this.bots.keys()].find((seatId) => this.game.getState(seatId).self?.request !== null);
    if (!nextBotSeat) return;

    this.timer = setTimeout(async () => {
      this.stepping = true;
      try {
        await this.bots.get(nextBotSeat)?.takeTurn();
        if (!this.stopped) this.onChange();
      } catch (error) {
        if (!this.stopped) this.onFailure(error);
      } finally {
        this.stepping = false;
        this.schedule();
      }
    }, this.settings.botDelay);
  }

  /** 注册一个内部 Bot 容器到对应座位。 */
  private addBot(seatId: string, categoryWords: Map<string, string[]>): void {
    let bot: Bot;
    if (this.game instanceof UndercoverGame) {
      bot = createUndercoverBotContainer();
      bot.registerToGame(this.game, seatId);
    } else {
      bot = createHedbanzBotContainer(categoryWords);
      bot.registerToGame(this.game, seatId);
    }
    this.bots.set(seatId, bot);
  }
}

