import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import agentConfig from '../../../config/interaction_agents.json';
import type { InteractionAgents } from './interaction_agents.js';
import type { PlayerProfile } from './interaction_prompt.js';
import { MatchVoice, readRecording, spokenText, type GameSpeech } from './interaction_voice.js';
import { EASY_WORD_LIMIT, filterWordBank } from '../../../resources/scripts/common/games/interaction/interaction_topics.js';
import { undercoverClue } from './undercover_clues.js';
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

/** 本局 Bot 可用的词库资料，按玩法填充。 */
interface BotWords {
  /** 谁是卧底抽中词组的共用线索。 */
  clues: string[];
  /** 额头猜词按题材分组的候选词。 */
  categoryWords: Map<string, string[]>;
}
/** 开局时由宿主传入的语音服务与本局参与者资料。 */
interface MatchOptions {
  speech?: GameSpeech;
  profiles?: readonly PlayerProfile[];
}

/** 联机房间的规则与座位配置。 */
export type InteractionRoomSettings = {
  /** 省略时允许全部题材。 */
  topics?: string[];
  /** 高难度使用完整词库，低难度使用各题材的前十二个词。 */
  difficulty?: 'easy' | 'hard';
  /** 总座位数（2 人以上或 4 人以上）。 */
  playerCount: number;
  /** 按座次排列的座位类型（1 号座恒为房主真人）。 */
  types: InteractionSeatType[];
  /** AI 座按下标引用账号，真人和普通 Bot 对应 null。旧房间可省略。 */
  aiUserIds?: (number | null)[];
  /** 房主选择的识别连接编号。 */
  asrId?: number;
  /** 按座位保存是否使用 AI 角色的默认语音。 */
  aiVoices?: boolean[];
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
export function parseRoomSettings(value: unknown, spectatorHost = false): InteractionRoomSettings {
  const { mode, playerCount, types, aiUserIds, aiVoices, asrId, botDelay, undercoverCount, maxGuesses, topics, difficulty } = readObject(value);
  if (topics !== undefined && (!Array.isArray(topics) || !topics.length || new Set(topics).size !== topics.length
    || topics.some(topic => typeof topic !== 'string' || !topic.trim()))) throw new Error('请至少选择一个有效题材。');
  if (difficulty !== undefined && difficulty !== 'easy' && difficulty !== 'hard') throw new Error('请选择有效难度。');
  if (mode !== INTERACTION_MODE.Undercover && mode !== INTERACTION_MODE.Hedbanz) {
    throw new Error('请选择互动社交玩法。');
  }
  const minPlayers = mode === INTERACTION_MODE.Undercover ? UNDERCOVER_MIN_PLAYERS : HEDBANZ_MIN_PLAYERS;
  if (typeof playerCount !== 'number' || !Number.isInteger(playerCount)
    || playerCount < minPlayers || playerCount > INTERACTION_MAX_ROOM_PLAYERS) {
    throw new Error(`该玩法人数需在 ${minPlayers}–${INTERACTION_MAX_ROOM_PLAYERS} 人之间。`);
  }
  if (!Array.isArray(types) || types.length !== playerCount
    || (!spectatorHost && types[0] !== INTERACTION_SEAT_TYPE.Human)
    || types.some((type) => !Object.values(INTERACTION_SEAT_TYPE).includes(type))) {
    throw new Error('玩家座位设置无效，1 号座需留给房主。');
  }
  if (aiUserIds !== undefined || types.includes(INTERACTION_SEAT_TYPE.AI)) {
    if (!Array.isArray(aiUserIds) || aiUserIds.length !== playerCount
      || types.some((type, index) => type === INTERACTION_SEAT_TYPE.AI
        ? !Number.isSafeInteger(aiUserIds[index]) || aiUserIds[index] <= 0 : aiUserIds[index] !== null)) {
      throw new Error('请为每个 AI 座位选择有效的 AI 用户。');
    }
    const ids = aiUserIds.filter(id => id !== null);
    if (new Set(ids).size !== ids.length) throw new Error('同一 AI 用户只能占一个座位。');
  }
  if (typeof botDelay !== 'number' || !(INTERACTION_BOT_DELAYS as readonly number[]).includes(botDelay)) {
    throw new Error('Bot 响应延时无效。');
  }

  if (asrId !== undefined && (typeof asrId !== 'number' || !Number.isSafeInteger(asrId) || asrId <= 0)) {
    throw new Error('请选择有效的语音识别连接。');
  }
  if (aiVoices !== undefined && (!Array.isArray(aiVoices) || aiVoices.length !== playerCount
    || aiVoices.some((enabled, index) => typeof enabled !== 'boolean' || (enabled && types[index] !== INTERACTION_SEAT_TYPE.AI)))) {
    throw new Error('请检查 AI 用户语音开关。');
  }
  const seats = { playerCount, types, botDelay, ...(topics ? { topics } : {}),
    ...(difficulty ? { difficulty: difficulty as 'easy' | 'hard' } : {}), ...(aiUserIds ? { aiUserIds } : {}),
    ...(asrId ? { asrId } : {}), ...(aiVoices ? { aiVoices } : {}) };
  if (mode === INTERACTION_MODE.Undercover) {
    const resolvedUndercoverCount = resolveUndercoverCount(
      playerCount,
      typeof undercoverCount === 'number' ? undercoverCount : undefined,
    );
    return {
      mode,
      ...seats,
      undercoverCount: resolvedUndercoverCount,
    };
  }

  if (difficulty === 'easy' && playerCount > EASY_WORD_LIMIT) {
    throw new Error(`低难度额头猜词最多支持 ${EASY_WORD_LIMIT} 人，请减少人数或选择高难度。`);
  }
  const candidateGuesses = maxGuesses === undefined ? HEDBANZ_DEFAULT_MAX_GUESSES : maxGuesses;
  if (typeof candidateGuesses !== 'number' || candidateGuesses > MAX_GUESSES_LIMIT) {
    throw new Error(`猜测机会需在 1–${MAX_GUESSES_LIMIT} 次之间。`);
  }
  const resolvedMaxGuesses = resolveHedbanzMaxGuesses(candidateGuesses);
  return {
    mode,
    ...seats,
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
function createUndercoverBotContainer(clues: readonly string[]): UndercoverGameBotContainer {
  return new UndercoverGameBotContainer({
    speak: (state) => {
      if (state.phase === UndercoverPhase.Reflection) return '原来这两个词这么像，听大家描述时我也犹豫了好几次！';
      return undercoverClue(clues, state.speechHistory);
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
function createHedbanzBotContainer(categoryWords: Map<string, string[]>, aiFallback: boolean): HedbanzGameBotContainer {
  return new HedbanzGameBotContainer({
    speak: state => state.phase === HedbanzPhase.Comment
      ? '换个角度想想，试试从它常出现的地方入手。'
      : `原来我的词是「${state.self?.word}」，谢谢大家的提示！`,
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
        const answer = answerHedbanzBinaryQuestion(request.question, state.category, request.targetWord);
        return {
          type: HedbanzDecisionType.AnswerQuestion,
          value: aiFallback && answer === HedbanzBinaryAnswer.Yes ? '没错哦！'
            : aiFallback && answer === HedbanzBinaryAnswer.No ? '不是哦。' : answer,
        };
      }
      if (request.type !== HedbanzDecisionType.GuessWord) throw new Error('未知的猜词请求。');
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
  /** 每个 AI 座共用普通 Bot 作为超时或无效操作时的单步后备。 */
  private readonly aiSeats = new Map<string, { userId: number; turns: number; voice: boolean }>();
  /** 与文本动作关联、独立于引擎状态的原声。 */
  private readonly voice: MatchVoice;
  /** 同一座位同一请求最多进行一次识别。 */
  private readonly recognizing = new Map<string, AbortController>();
  /** 只公开最近一次代行的座位和本局代行次数。 */
  private aiFallback?: { seat: string; count: number };
  /** 暂停和停机时撤销当前模型请求。 */
  private pendingAI?: AbortController;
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
    botWords: BotWords,
    private readonly onChange: () => void,
    private readonly onFailure: (error: unknown) => void,
    private readonly agents?: Pick<InteractionAgents, 'decide'>,
    private readonly options: MatchOptions = {},
  ) {
    this.game = game;
    this.voice = new MatchVoice(options.speech);
    const seatIds = createInteractionPlayerIds(settings.playerCount);
    seatIds.forEach((seatId, index) => {
      if (settings.types[index] === INTERACTION_SEAT_TYPE.AI) {
        const userId = settings.aiUserIds?.[index];
        if (!userId || !agents) throw new Error('此座位无法使用 AI 用户。');
        this.aiSeats.set(seatId, { userId, turns: 0, voice: settings.aiVoices?.[index] ?? true });
      }
      if (settings.types[index] !== INTERACTION_SEAT_TYPE.Human) {
        this.addBot(seatId, botWords);
      }
    });
    this.game.start();
  }

  /** 从磁盘加载对应玩法的词库并创建权威对局。 */
  static async create(
    settings: InteractionRoomSettings,
    onChange: () => void,
    onFailure: (error: unknown) => void,
    agents?: Pick<InteractionAgents, 'decide'>,
    options: MatchOptions = {},
  ): Promise<InteractionMatch> {
    const bank = await loadWordBankFromDisk(settings.mode);
    const wordBank = filterWordBank(bank, settings.topics, settings.difficulty ?? 'hard',
      settings.mode === INTERACTION_MODE.Hedbanz ? settings.playerCount : 2);
    const playerIds = createInteractionPlayerIds(settings.playerCount);
    const random = () => randomInt(SHUFFLE_RANGE) / SHUFFLE_RANGE;
    const botWords: BotWords = { clues: [], categoryWords: new Map() };
    let game: Game;
    if (settings.mode === INTERACTION_MODE.Undercover) {
      // 词条和线索一起抽取，避免同一个词出现在多组时匹配到别组的线索。
      const group = (wordBank as ReturnType<typeof validateUndercoverWordBank>)[randomInt(wordBank.length)];
      botWords.clues = (group.clues ?? []).filter(clue => !group.words.some(word => clue.includes(word)));
      game = new UndercoverGame({
        socialRounds: true,
        playerIds,
        undercoverCount: settings.undercoverCount,
        wordBank: [group],
        random,
      });
    } else {
      const validated = wordBank as ReturnType<typeof validateHedbanzWordBank>;
      for (const group of validated) {
        botWords.categoryWords.set(group.category, group.words);
      }
      game = new HedbanzGame({
        socialRounds: true,
        playerIds,
        maxGuesses: settings.maxGuesses,
        wordBank: validated,
        random,
      });
    }
    return new InteractionMatch(settings, game, botWords, onChange, onFailure, agents, options);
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
      aiFallback: this.aiFallback,
      voiceClips: this.voice.list(),
      voiceWarning: this.voice.warning,
    };
  }

  /** 仅使用裁判的公共视角。额头词在本人出局或终局公开之前不可见。 */
  spectatorSnapshot() {
    return {
      state: this.game.getState(null),
      canExport: false,
      aiFallback: undefined,
      voiceClips: this.voice.list(),
      voiceWarning: this.voice.warning,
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
    return {
      ...this.game.exportReplayDataset(),
      playerNames: Object.fromEntries((this.options.profiles ?? []).map(p => [p.playerId, p.nickname])),
    };
  }

  /** 新产生的语音与该步状态一同发布，平行回答需等所有人提交。 */
  releaseAudio() {
    return this.voice.release(this.game.getState().phase === HedbanzPhase.AnswerQuestion);
  }

  /** 只允许重听已公开的片段。 */
  replayAudio(id: unknown) {
    return this.voice.replay(id);
  }

  /** 成员断线或会话接管时撤销其在途转写。 */
  cancelVoice(seat: string) {
    this.recognizing.get(seat)?.abort();
    this.recognizing.delete(seat);
  }

  /** 停止定时器并撤销未完成的 Bot 注册。 */
  stop(): void {
    this.stopped = true;
    for (const seat of this.recognizing.keys()) this.cancelVoice(seat);
    this.pendingAI?.abort();
    clearTimeout(this.timer);
    for (const bot of this.bots.values()) {
      bot.unregister();
    }
  }

  /** 暂停无人在线房间的 Bot 调度。 */
  pause(): void {
    this.paused = true;
    for (const seat of this.recognizing.keys()) this.cancelVoice(seat);
    this.pendingAI?.abort();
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
    if (this.recognizing.has(seat)) throw new Error('正在识别语音，请勿重复提交。');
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
    if (type !== currentRequest.type) {
      throw new Error('决策类型与当前请求不一致。');
    }
    this.game.submitDecision(seat, { type, value }, requestId);
    this.onChange();
    this.schedule();
  }

  /** 校验回合后才允许上传识别；录音和文本共用裁判规则，识别失败仍保留行动机会。 */
  async voiceMove(seat: string, message: Record<string, unknown>): Promise<void> {
    const view = this.game.getState(seat);
    const request = view.self?.request;
    if (this.stopped || this.paused || this.bots.has(seat) || !request || message.requestId !== request.id
      || (request.type !== INTERACTION_SPEAK && request.type !== HedbanzDecisionType.AskQuestion
        && request.type !== HedbanzDecisionType.AnswerQuestion)) throw new Error('当前不能发送语音。');
    if (this.recognizing.has(seat)) throw new Error('正在识别语音，请勿重复提交。');
    const targetId = message.targetId ?? null;
    if (targetId !== null && (request.type !== HedbanzDecisionType.AskQuestion
      || typeof targetId !== 'string' || !request.targetIds.includes(targetId))) throw new Error('无效的提问对象。');
    const { audio, wav } = readRecording(message.audio);
    this.voice.requireSpace(audio);
    const controller = new AbortController();
    this.recognizing.set(seat, controller);
    try {
      const text = this.aiSeats.size
        ? await this.voice.transcribe(wav, this.settings.asrId, controller.signal) : '【语音发言】';
      if (controller.signal.aborted || this.game.getState(seat).self?.request?.id !== request.id) return;
      this.voice.requireSpace(audio);
      const value = request.type === HedbanzDecisionType.AskQuestion ? { question: text, targetId } : text;
      this.game.submitDecision(seat, { type: request.type, value }, request.id, audio);
      this.voice.record(view, audio);
      this.onChange();
      this.schedule();
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (this.recognizing.get(seat) === controller) this.recognizing.delete(seat);
    }
  }

  /** 安排下一个待决策 Bot 席位执行操作。 */
  schedule(): void {
    clearTimeout(this.timer);
    if (this.stopped || this.paused || this.stepping || this.finished) return;
    const nextBotSeat = [...this.bots.keys()].find(seatId => this.game.getState(seatId).self?.request);
    if (!nextBotSeat) return;

    this.timer = setTimeout(async () => {
      this.stepping = true;
      try {
        const changed = await this.takeTurn(nextBotSeat);
        if (changed && !this.stopped) this.onChange();
      } catch (error) {
        if (!this.stopped) this.onFailure(error);
      } finally {
        this.stepping = false;
        this.schedule();
      }
    }, this.settings.botDelay);
  }

  /** 模型可能忽略中止信号，超时立即交给本地策略，断线、停局或旧请求均丢弃。 */
  private async takeTurn(seat: string): Promise<boolean> {
    const bot = this.bots.get(seat)!;
    const ai = this.aiSeats.get(seat);
    if (!ai) return bot.takeTurn();
    const view = this.game.getState(seat);
    const request = view.self?.request;
    if (!request) return false;
    // 避免真人出局后 AI 反复跳过猜测，导致模型调用无上限。
    if (ai.turns < agentConfig.maxTurnsPerSeat) {
      ai.turns++;
      const controller = this.pendingAI = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(agentConfig.turnTimeoutMs)]);
      try {
        const decision = await Promise.race([
          this.agents!.decide(ai.userId, this.settings.mode, view, signal, this.options.profiles).catch(() => null),
          once(signal, 'abort').then(() => null),
        ]);
        if (controller.signal.aborted || this.game.getState(seat).self?.request?.id !== request.id) return false;
        if (decision && !signal.aborted) {
          const text = ai.voice && spokenText(decision);
          const audio = text ? await this.voice.synthesize(ai.userId, text, controller.signal) : undefined;
          if (controller.signal.aborted || this.game.getState(seat).self?.request?.id !== request.id) return false;
          if (decision.type === INTERACTION_SPEAK) {
            bot.output.submitSpeech(decision.value as string, request.id, audio);
          } else {
            bot.output.submitDecision(decision, request.id, audio);
          }
          if (audio) this.voice.record(view, audio);
          return true;
        }
      } finally {
        this.pendingAI = undefined;
        controller.abort();
      }
    }
    this.aiFallback = { seat, count: (this.aiFallback?.count ?? 0) + 1 };
    return bot.takeTurn();
  }

  /** 注册一个内部 Bot 容器到对应座位。 */
  private addBot(seatId: string, botWords: BotWords): void {
    let bot: Bot;
    if (this.game instanceof UndercoverGame) {
      bot = createUndercoverBotContainer(botWords.clues);
      bot.registerToGame(this.game, seatId);
    } else {
      bot = createHedbanzBotContainer(botWords.categoryWords, this.aiSeats.has(seatId));
      bot.registerToGame(this.game, seatId);
    }
    this.bots.set(seatId, bot);
  }
}

