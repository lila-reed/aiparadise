import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { DEDUCTION_SPEAK, DeductionGameOutput } from '../../../resources/scripts/common/games/deduction/index.js';
import config from '../../../config/deduction_agents.json';
import type { PlayerProfile } from '../game_players.js';
import type { DeductionAgents } from './deduction_agents.js';
import { fallbackDeductionDecision } from './deduction_prompt.js';
import { DEDUCTION_MODE, deductionPlayerIds } from '../../../resources/scripts/common/games/deduction/deduction_online_protocol.js';
import { describeDeductionTurn, findDeductionTurn, isPrivateDeductionPhase } from '../../../resources/scripts/common/games/deduction/deduction_turn.js';
import { AvalonGame, AvalonRole, AVALON_MIN_PLAYERS, AVALON_MAX_PLAYERS } from '../../../resources/scripts/common/games/deduction/avalon/index.js';
import { createAvalonDeck, type AvalonOptionalRole } from '../../../resources/scripts/common/games/deduction/avalon/avalon_rules.js';
import { WerewolfGame, WEREWOLF_DEFAULT_PLAYERS, WEREWOLF_MIN_PLAYERS, WEREWOLF_MAX_PLAYERS } from '../../../resources/scripts/common/games/deduction/werewolf/index.js';
import { createWerewolfDeck } from '../../../resources/scripts/common/games/deduction/werewolf/werewolf_rules.js';
import type { DeductionSpeech } from '../../../resources/scripts/common/games/deduction/deduction_rules.js';

const RANDOM_RANGE = 2 ** 32;
const OPTIONAL_ROLES: readonly AvalonOptionalRole[] = [AvalonRole.Percival, AvalonRole.Morgana, AvalonRole.Mordred, AvalonRole.Oberon];

/** 开局前由房主管理的房间设置。 */
export interface RoomSettings {
  /** 狼人杀或阿瓦隆。 */
  mode: typeof DEDUCTION_MODE[keyof typeof DEDUCTION_MODE];
  /** 真人和 AI 座位总数。 */
  playerCount: number;
  /** 与座位一一对应，null 表示真人。旧客户端不传时全部为真人。 */
  aiUserIds?: (number | null)[];
  /** 阿瓦隆附加角色。 */
  optionalRoles: AvalonOptionalRole[];
}

/** 将网络对象检查集中在服务端输入边界。 */
export function readObject(input: unknown): Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('无效的圆桌联机消息。');
  return input as Record<string, unknown>;
}

/** 校验规则、人数及可选角色，未指定时开默认狼人杀房间。 */
export function parseRoomSettings(
  input: unknown = { mode: DEDUCTION_MODE.Werewolf, playerCount: WEREWOLF_DEFAULT_PLAYERS },
  spectatorHost = false,
): RoomSettings {
  const { mode, playerCount, aiUserIds, optionalRoles = mode === DEDUCTION_MODE.Avalon ? [AvalonRole.Percival] : [] } = readObject(input);
  if (mode !== DEDUCTION_MODE.Werewolf && mode !== DEDUCTION_MODE.Avalon) throw new Error('不支持该推理玩法。');
  const [min, max] = mode === DEDUCTION_MODE.Werewolf ? [WEREWOLF_MIN_PLAYERS, WEREWOLF_MAX_PLAYERS] : [AVALON_MIN_PLAYERS, AVALON_MAX_PLAYERS];
  if (typeof playerCount !== 'number' || !Number.isInteger(playerCount) || playerCount < min || playerCount > max) {
    throw new Error(`该玩法人数应为 ${min}–${max} 人。`);
  }
  if (!Array.isArray(optionalRoles) || optionalRoles.some((role) => !OPTIONAL_ROLES.includes(role))
    || (mode === DEDUCTION_MODE.Werewolf && optionalRoles.length > 0)) throw new Error('可选身份无效。');
  if (mode === DEDUCTION_MODE.Avalon) createAvalonDeck(playerCount, optionalRoles);
  if (aiUserIds !== undefined) {
    if (!Array.isArray(aiUserIds) || aiUserIds.length !== playerCount || (!spectatorHost && aiUserIds[0] !== null)
      || aiUserIds.some(id => id !== null && (!Number.isSafeInteger(id) || id <= 0))) {
      throw new Error('AI 座位设置无效，首座须留给真人房主。');
    }
    const ids = aiUserIds.filter(id => id !== null);
    if (new Set(ids).size !== ids.length) throw new Error('同一 AI 用户只能占一个座位。');
  }
  return { mode, playerCount, optionalRoles: [...optionalRoles], ...(aiUserIds ? { aiUserIds: [...aiUserIds] } : {}) };
}

/** 仅由房间提供，客户端不能传入模型、身份或决策策略。 */
interface MatchAI {
  agents: Pick<DeductionAgents, 'decide'>;
  profiles: readonly PlayerProfile[];
  onChange(match: DeductionMatch): void;
  onFailure(): void;
}

/** 运行权威规则并将每次变动投影到一个座位。 */
export class DeductionMatch {
  /** 对局唯一标识，隔离过期操作。 */
  readonly id = randomUUID();
  /** 按座次排列的玩家标识。 */
  private readonly playerIds: string[];
  /** 用规则生成公开的牌组，不使用裁判实际发牌顺序。 */
  private readonly lineup: string[];
  /** 服务端独占的裁判。 */
  private readonly game: AvalonGame | WerewolfGame;
  /** 当前可以提交操作的座位与请求。 */
  private pending: ReturnType<typeof findDeductionTurn> = null;
  /** 最新动作是发言时才保留，用于牌桌聊天气泡。 */
  private lastSpeech: DeductionSpeech | null = null;
  /** 仅登记 AI 座位的输出端口，不给模型传递裁判实例。 */
  private readonly aiSeats = new Map<string, { id: number; output: DeductionGameOutput; turns: number }>();
  /** 正在推进的唯一 AI 队列。 */
  private running?: AbortController;
  /** 私密阶段的新增代行次数延后到公开阶段再显示。 */
  private fallbackCount = 0;
  private publicFallbackCount = 0;

  constructor(private readonly settings: RoomSettings, private readonly ai?: MatchAI) {
    this.playerIds = deductionPlayerIds(settings.playerCount);
    this.lineup = settings.mode === DEDUCTION_MODE.Avalon
      ? createAvalonDeck(settings.playerCount, settings.optionalRoles) : createWerewolfDeck(settings.playerCount);
    const options = { playerIds: this.playerIds, random: () => randomInt(RANDOM_RANGE) / RANDOM_RANGE };
    this.game = settings.mode === DEDUCTION_MODE.Avalon ? new AvalonGame({ ...options, optionalRoles: settings.optionalRoles }) : new WerewolfGame(options);
    settings.aiUserIds?.forEach((id, index) => {
      if (id === null) return;
      if (!ai) throw new Error('当前未启用 AI 用户。');
      const playerId = this.playerIds[index];
      const output = new DeductionGameOutput();
      this.game.registerOutput(output, playerId);
      this.aiSeats.set(playerId, { id, output, turns: 0 });
    });
    this.game.start();
    this.updateTurn();
  }

  /** 裁判已产生获胜阵营。 */
  get finished(): boolean {
    return this.game.getState().winner !== null;
  }

  /** 校验座位、当前请求和操作，然后由 JS 裁判推进一帧。 */
  move(playerId: string, input: Record<string, unknown>): void {
    if (this.aiSeats.has(playerId)) throw new Error('不能代替 AI 用户提交操作。');
    if (this.pending?.playerId !== playerId || input.requestId !== this.pending.request.id) throw new Error('当前没有对应的行动请求。');
    const decision = readObject(input.decision);
    if (decision.type !== this.pending.request.type) throw new Error('操作与当前行动不匹配。');
    this.game.submitDecision(playerId, { type: this.pending.request.type, value: decision.value }, this.pending.request.id);
    this.afterAction(playerId, this.pending.request.type);
  }

  /** 无真人在线或房间关闭时撤销推理，恢复后仍由同一待处理请求开始。 */
  pause(): void {
    this.running?.abort();
    this.running = undefined;
  }

  /** 只为裁判当前选中的座位发起调用；重复广播和重连不会重复推理。 */
  resume(): void {
    if (this.running || !this.ai || !this.pending || !this.aiSeats.has(this.pending.playerId)) return;
    const controller = this.running = new AbortController();
    void this.driveAI(this.ai, controller.signal).catch(() => {
      if (!controller.signal.aborted) this.ai?.onFailure();
    }).finally(() => {
      if (this.running === controller) this.running = undefined;
    });
  }

  /** 夜间技能和密封投票可有多个待选座位，始终按与真人一致的顺序逐个推进。 */
  private async driveAI(ai: MatchAI, signal: AbortSignal): Promise<void> {
    while (!signal.aborted && this.pending) {
      const turn = this.pending;
      const seat = this.aiSeats.get(turn.playerId);
      if (!seat) return;
      // 代行连续触发时也给网络事件和取消信号处理机会。
      await setImmediate();
      if (signal.aborted || this.pending !== turn) return;
      const view = { ...this.game.getState(turn.playerId), lineup: this.lineup };
      const request = view.self?.request;
      if (!request || request.id !== turn.request.id) throw new Error('AI 座位请求不一致。');
      let decision;
      if (seat.turns < config.maxTurnsPerSeat) {
        seat.turns++;
        const done = new AbortController();
        const timeout = AbortSignal.any([signal, done.signal, AbortSignal.timeout(config.turnTimeoutMs)]);
        try {
          decision = await Promise.race([
            ai.agents.decide(seat.id, this.settings.mode, view, timeout, ai.profiles.filter(p => p.playerId !== turn.playerId)),
            once(timeout, 'abort').then(() => null),
          ]);
        } catch {
          // 连接或输出失败只代行本次请求，不将上游错误传给玩家。
        } finally {
          done.abort();
        }
      }
      if (signal.aborted || this.pending !== turn) return;
      if (!decision || decision.type !== request.type) {
        decision = fallbackDeductionDecision(view);
        this.fallbackCount++;
      }
      if (request.type === DEDUCTION_SPEAK) seat.output.speak(decision.value as string | null, request.id);
      else seat.output.submitDecision(decision, request.id);
      this.afterAction(turn.playerId, request.type);
      ai.onChange(this);
    }
  }

  /** 只记录裁判已接受的操作，后续按各接收者可见历史过滤聊天气泡。 */
  private afterAction(playerId: string, type: string): void {
    this.lastSpeech = type === DEDUCTION_SPEAK ? this.game.getState(playerId).speechHistory.at(-1) ?? null : null;
    if (!isPrivateDeductionPhase(this.settings.mode, this.game.getState().phase)) this.publicFallbackCount = this.fallbackCount;
    this.updateTurn();
  }

  /** 按座位生成可播放的快照。未授权的行动者和发言不出现在网络帧中。 */
  snapshot(playerId: string) {
    const state = this.game.getState(playerId);
    if (state.self && this.pending?.playerId !== playerId) state.self.request = null;
    const latest = state.speechHistory.at(-1);
    const speech = this.lastSpeech;
    const lastSpeech = latest && speech && latest.playerId === speech.playerId && latest.round === speech.round
      && latest.topic === speech.topic && latest.channel === speech.channel && latest.text === speech.text ? latest : null;
    return {
      state, lastSpeech, privateAction: isPrivateDeductionPhase(this.settings.mode, state.phase),
      turn: this.pending ? describeDeductionTurn(this.settings.mode, state, this.pending) : null,
      canExport: state.winner !== null,
      ...(this.publicFallbackCount ? { aiFallbackCount: this.publicFallbackCount } : {}),
    };
  }

  /** 返回不含座位私密信息的公开观战快照。 */
  spectatorSnapshot() {
    const state = this.game.getState();
    const privateAction = isPrivateDeductionPhase(this.settings.mode, state.phase);
    return {
      state,
      lastSpeech: this.lastSpeech?.channel === 'public' ? this.lastSpeech : null,
      privateAction,
      turn: !privateAction && this.pending ? describeDeductionTurn(this.settings.mode, state, this.pending) : null,
      canExport: false,
      ...(this.publicFallbackCount ? { aiFallbackCount: this.publicFallbackCount } : {}),
    };
  }

  /** 获取用于终局回放的裁判记录。 */
  exportDataset() {
    return this.game.exportReplayDataset();
  }

  /** 按共用行动顺序选择下一位玩家。 */
  private updateTurn(): void {
    this.pending = findDeductionTurn(this.settings.mode, this.game.getState().phase, this.playerIds,
      (playerId) => this.game.getState(playerId).self?.request ?? null);
  }
}
