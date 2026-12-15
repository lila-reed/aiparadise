import { randomInt, randomUUID } from 'node:crypto';
import {
  HeartsGame, HeartsGameBotContainer, HeartsGameBotExample, HeartsPhase,
} from '../../../resources/scripts/common/games/poker/hearts/index.js';
import {
  LandloadGame, LandloadGameBotContainer, LandloadGameBotExample, LandloadPhase,
} from '../../../resources/scripts/common/games/poker/landload/index.js';
import {
  HUOLONG_MAX_DECK_COUNT, HUOLONG_MIN_DECK_COUNT, HuolongGame, HuolongGameBotContainer,
  HuolongGameBotExample, HuolongPhase, HuolongTrumpMode,
} from '../../../resources/scripts/common/games/poker/huolong/index.js';
import type { HuolongRules } from '../../../resources/scripts/common/games/poker/huolong/huolong_types.js';
import {
  MODE, POKER_BOT_DELAYS, POKER_MOVE, POKER_POSITIONS, RANDOM_BIDDER, SEAT_TYPE,
} from '../../../resources/scripts/common/games/poker/poker_online_protocol.js';

/** 联机房间的玩法和座位配置。 */
export type Mode = typeof MODE[keyof typeof MODE];
type SeatType = typeof SEAT_TYPE[keyof typeof SEAT_TYPE];
type Game = HeartsGame | LandloadGame | HuolongGame;
type Bot = HeartsGameBotContainer | LandloadGameBotContainer | HuolongGameBotContainer;
export type Position = typeof POKER_POSITIONS[Mode][number];
export type RoomSettings = {
  /** 玩法可用座位的控制方式，按引擎座序排列。 */
  types: SeatType[];
  /** 机器人两步操作之间的间隔。 */
  botDelay: number;
} & (
  { mode: typeof MODE.Hearts; rule: number } |
  { mode: typeof MODE.Landload; rule: Position | typeof RANDOM_BIDDER } |
  { mode: typeof MODE.Huolong; rule: HuolongRules }
);

const DRAW_DELAY_MS = 30;
const SHUFFLE_RANGE = 2 ** 32;
const MAX_CARDS = 54 * HUOLONG_MAX_DECK_COUNT;

/** 校验 JSON 对象，供房间配置和操作消息读取。 */
export function readObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('无效的房间消息。');
  return value as Record<string, unknown>;
}

/** 校验房主设置，并只保留玩法支持的字段。 */
export function parseRoomSettings(value: unknown): RoomSettings {
  const { mode, types, rule, botDelay } = readObject(value);
  if (mode !== MODE.Hearts && mode !== MODE.Landload && mode !== MODE.Huolong) throw new Error('请选择扑克玩法。');
  if (!Array.isArray(types) || types.length !== POKER_POSITIONS[mode].length
    || types[0] !== SEAT_TYPE.Human || types.some(type => type !== SEAT_TYPE.Human && type !== SEAT_TYPE.Bot)) {
    throw new Error('座位设置无效，南位需留给房主。');
  }
  if (typeof botDelay !== 'number' || !POKER_BOT_DELAYS.includes(botDelay)) throw new Error('Bot 出牌延时无效。');
  const settings = { types: types as SeatType[], botDelay };
  if (mode === MODE.Hearts) {
    if (typeof rule !== 'number' || !Number.isSafeInteger(rule) || rule < 1) throw new Error('终局分数应为正整数。');
    return { mode, rule, ...settings };
  }
  if (mode === MODE.Landload) {
    const bidder = POKER_POSITIONS.landload.find(position => position === rule);
    if (!bidder && rule !== RANDOM_BIDDER) throw new Error('首叫座位无效。');
    return { mode, rule: bidder ?? RANDOM_BIDDER, ...settings };
  }
  const { deckCount, trumpMode, constantTrumpTwo, allowJokerPlanting, allowDowngrade } = readObject(rule);
  if (typeof deckCount !== 'number' || !Number.isInteger(deckCount)
    || deckCount < HUOLONG_MIN_DECK_COUNT || deckCount > HUOLONG_MAX_DECK_COUNT
    || (trumpMode !== HuolongTrumpMode.Fixed && trumpMode !== HuolongTrumpMode.Changeable)
    || typeof constantTrumpTwo !== 'boolean' || typeof allowJokerPlanting !== 'boolean' || typeof allowDowngrade !== 'boolean') {
    throw new Error('攉龙规则设置无效。');
  }
  return { mode, rule: { deckCount, trumpMode, constantTrumpTwo, allowJokerPlanting, allowDowngrade }, ...settings };
}

/** 校验网络消息携带的牌标识列表，牌的归属与玩法合法性由引擎检查。 */
function readCards(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_CARDS || value.some(card => typeof card !== 'string')) {
    throw new Error('出牌数据无效。');
  }
  return value;
}

/** 仅在服务器运行的对局、座位决策和 Bot 调度。 */
export class PokerMatch {
  /** 防止上一场对局的延迟指令影响新的对局。 */
  readonly id = randomUUID();
  /** 服务器权威引擎。 */
  private readonly game: Game;
  /** 正在运行的机器人座位，包含托管的人类座位。 */
  private readonly bots = new Map<string, Bot>();
  /** 摸牌阶段已跳过的亮王机会，以该座位手牌数和定主进度标识。 */
  private readonly skipped = new Map<string, string>();
  /** 等待执行的唯一 Bot 或摸牌步骤。 */
  private timer?: NodeJS.Timeout;
  /** 是否有异步 Bot 决策等待返回。 */
  private stepping = false;
  /** 已停止的对局保留数据以便导出。 */
  private stopped = false;
  /** 暂停所有 Bot 调度，但保留可恢复的对局状态。 */
  private paused = false;

  constructor(
    /** 房间已经锁定的规则。 */ private readonly settings: RoomSettings,
    /** 将最新快照分发给各座位。 */ private readonly onChange: () => void,
    /** Bot 无法继续时结束对局。 */ private readonly onFailure: (error: unknown) => void,
  ) {
    const options = { playerIds: POKER_POSITIONS[settings.mode], random: () => randomInt(SHUFFLE_RANGE) / SHUFFLE_RANGE };
    this.game = settings.mode === MODE.Hearts ? new HeartsGame({ ...options, scoreLimit: settings.rule })
      : settings.mode === MODE.Landload ? new LandloadGame({
        ...options, firstBidder: settings.rule === RANDOM_BIDDER ? undefined : settings.rule,
      })
      : new HuolongGame({ ...options, ...settings.rule });
    options.playerIds.forEach((id, index) => {
      if (settings.types[index] === SEAT_TYPE.Bot) this.addBot(id);
    });
    this.game.start();
  }

  /** 终局或小局结算完成时开放回放，活跃对局中的牌序继续保密。 */
  get canExport(): boolean {
    const { phase } = this.game.getState();
    return this.stopped || phase === HeartsPhase.RoundEnded || phase === HeartsPhase.GameOver;
  }

  /** 斗地主结算后可继续开下一小局，其他两种玩法达到终局才结束整场。 */
  get finished(): boolean {
    return !(this.game instanceof LandloadGame) && this.game.getState().phase === HeartsPhase.GameOver;
  }

  /** 由房间为指定席位取得可见信息。 */
  snapshot(id: string) {
    const state = this.game.getState(id);
    if (this.game instanceof HuolongGame && state.phase === HuolongPhase.PlantingJokers && state.self) {
      return {
        state: { ...state, self: { ...state.self, plantingOptions: this.game.getPlantingOptions(id) } },
        autoplay: this.bots.has(id), declarationReady: false, canExport: this.canExport,
      };
    }
    return {
      state, autoplay: this.bots.has(id),
      declarationReady: this.declarationReady(id), canExport: this.canExport,
    };
  }

  /** 保留标准扑克回放格式，供网页现有回放器载入。 */
  exportDataset() {
    if (!this.canExport) throw new Error('结算后可导出联机回放。');
    return this.game.exportReplayDataset();
  }

  /** 停止调度并撤销尚未提交的机器人决策。 */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    for (const bot of this.bots.values()) bot.unregister();
  }

  /** 根据真人在线状态暂停或恢复 Bot 调度。 */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) clearTimeout(this.timer);
    else this.schedule();
  }

  /** 注册指定玩法的初学者 Bot。 */
  private addBot(id: string): void {
    let bot: Bot;
    if (this.game instanceof HeartsGame) {
      bot = new HeartsGameBotContainer(new HeartsGameBotExample());
      bot.registerToGame(this.game, id);
    } else if (this.game instanceof LandloadGame) {
      bot = new LandloadGameBotContainer(new LandloadGameBotExample());
      bot.registerToGame(this.game, id);
    } else {
      bot = new HuolongGameBotContainer(new HuolongGameBotExample());
      bot.registerToGame(this.game, id);
    }
    this.bots.set(id, bot);
  }

  /** 切换此真人座位的控制权，保留原始身份和牌面视角。 */
  setAutoplay(id: string, enabled: boolean): void {
    if (enabled === this.bots.has(id)) return;
    if (enabled) this.addBot(id);
    else {
      this.bots.get(id)?.unregister();
      this.bots.delete(id);
    }
    this.changed();
  }

  /** 处理已由房间验证身份的真人座位操作。 */
  move(id: Position, message: Record<string, unknown>): void {
    if (this.bots.has(id)) throw new Error('请先取消托管。');
    const { command, value, revision, round } = message;
    const state = this.game.getState();
    const simultaneousPass = this.game instanceof HeartsGame && state.phase === HeartsPhase.Passing
      && command === POKER_MOVE.SubmitPass && round === state.roundNumber;
    if (!simultaneousPass && revision !== state.actionCount) throw new Error('牌桌已更新，请按当前状态操作。');
    if (command === POKER_MOVE.NextRound || command === POKER_MOVE.Redeal) {
      if (id !== 'south') throw new Error('由房主继续游戏。');
      this.roundAction(command);
    } else if (this.game instanceof HeartsGame) {
      if (command === POKER_MOVE.SubmitPass) this.game.submitPass(id, readCards(value));
      else if (command === POKER_MOVE.PlayCard && typeof value === 'string') this.game.playCard(id, value);
      else throw new Error('无效的红心大战操作。');
    } else if (this.game instanceof LandloadGame) {
      if (command === POKER_MOVE.SubmitBid && typeof value === 'number') this.game.submitBid(id, value);
      else if (command === POKER_MOVE.PlayCards) this.game.playCards(id, readCards(value));
      else throw new Error('无效的斗地主操作。');
    } else {
      switch (command) {
        case POKER_MOVE.DeclareTrump:
        case POKER_MOVE.SkipDeclaration: {
          if (!this.declarationReady(id)) throw new Error('当前没有可用的亮王机会。');
          if (command === POKER_MOVE.DeclareTrump) this.game.declareTrump(id);
          else this.skipped.set(id, this.declarationKey(this.game, id));
          break;
        }
        case POKER_MOVE.ReturnBottom: this.game.returnBottomCards(id, readCards(value)); break;
        case POKER_MOVE.PlantJokers: this.game.plantJokers(id, readCards(value)); break;
        case POKER_MOVE.TakeBottom: this.game.takeBottomCards(id, readCards(value)); break;
        case POKER_MOVE.PlayCards: this.game.playCards(id, readCards(value)); break;
        default: throw new Error('无效的攉龙操作。');
      }
    }
    this.changed();
  }

  /** 推进到下一轮，或在未定主时重发。 */
  private roundAction(command: typeof POKER_MOVE.NextRound | typeof POKER_MOVE.Redeal): void {
    if (command === POKER_MOVE.NextRound) this.game.startNextRound();
    else if (!(this.game instanceof HeartsGame)) this.game.redeal();
    else throw new Error('红心大战当前无法重发。');
  }

  /** 同一手牌和亮王进度只暂停一次，避免重复询问。 */
  private declarationKey(game: HuolongGame, id: string): string {
    const state = game.getState(id);
    const jokers = state.pendingDeclaration?.jokerCount ?? state.declaration?.jokerCount ?? 0;
    return `${state.dealNumber}:${state.self?.hand.length}:${jokers}`;
  }

  /** 检查摸牌是否正等待该真人座位决定亮王。 */
  private declarationReady(id: string): boolean {
    return this.game instanceof HuolongGame && !this.stopped && !this.bots.has(id)
      && Boolean(this.game.getState(id).self?.canDeclareTrump)
      && this.skipped.get(id) !== this.declarationKey(this.game, id);
  }

  /** 广播一次状态变化并重新安排服务端自动动作。 */
  private changed(): void {
    this.onChange();
    this.schedule();
  }

  /** 按当前阶段只安排一个服务端步骤。 */
  schedule(): void {
    clearTimeout(this.timer);
    if (this.stopped || this.paused || this.stepping || this.finished) return;
    const { phase, currentPlayerId, players } = this.game.getState();
    const drawing = this.game instanceof HuolongGame && phase === HuolongPhase.Drawing;
    if (drawing && POKER_POSITIONS.huolong.some(id => this.declarationReady(id))) return;
    const roundAction = this.bots.has('south') && (
      phase === HuolongPhase.Redeal ? POKER_MOVE.Redeal
        : phase === HeartsPhase.RoundEnded || (this.game instanceof LandloadGame && phase === LandloadPhase.GameOver)
          ? POKER_MOVE.NextRound : null
    );
    const id = phase === HeartsPhase.Passing
      ? players.find(player => 'hasPassed' in player && !player.hasPassed && this.bots.has(player.playerId))?.playerId
      : currentPlayerId;
    if (!roundAction && !drawing && (!id || !this.bots.has(id))) return;
    this.timer = setTimeout(async () => {
      this.stepping = true;
      try {
        if (roundAction) this.roundAction(roundAction);
        else if (drawing && this.game instanceof HuolongGame && id) await this.drawStep(this.game, id);
        else if (id) await this.bots.get(id)?.takeTurn();
        if (!this.stopped) this.onChange();
      } catch (error) {
        if (!this.stopped) this.onFailure(error);
      } finally {
        this.stepping = false;
        this.schedule();
      }
    }, drawing ? Math.min(DRAW_DELAY_MS, this.settings.botDelay) : this.settings.botDelay);
  }

  /** 摸牌前允许 Bot 响应亮王机会，即使当前并非它摸牌。 */
  private async drawStep(game: HuolongGame, current: string): Promise<void> {
    const revision = game.getState().actionCount;
    for (const [id, bot] of this.bots) {
      if (id !== current && game.getState(id).self?.canDeclareTrump && await bot.takeTurn()) return;
      if (this.stopped || game.getState().actionCount !== revision) return;
    }
    if (POKER_POSITIONS.huolong.some(id => this.declarationReady(id))) return;
    const bot = this.bots.get(current);
    if (bot) await bot.takeTurn();
    else game.drawCard(current);
  }
}
