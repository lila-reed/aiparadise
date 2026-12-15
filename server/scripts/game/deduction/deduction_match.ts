import { randomInt, randomUUID } from 'node:crypto';
import { DEDUCTION_SPEAK } from '../../../resources/scripts/common/games/deduction/index.js';
import { DEDUCTION_MODE, deductionPlayerIds } from '../../../resources/scripts/common/games/deduction/deduction_online_protocol.js';
import { describeDeductionTurn, findDeductionTurn, isPrivateDeductionPhase } from '../../../resources/scripts/common/games/deduction/deduction_turn.js';
import { AvalonGame, AvalonRole, AVALON_MIN_PLAYERS, AVALON_MAX_PLAYERS } from '../../../resources/scripts/common/games/deduction/avalon/index.js';
import { createAvalonDeck, type AvalonOptionalRole } from '../../../resources/scripts/common/games/deduction/avalon/avalon_rules.js';
import { WerewolfGame, WEREWOLF_DEFAULT_PLAYERS, WEREWOLF_MIN_PLAYERS, WEREWOLF_MAX_PLAYERS } from '../../../resources/scripts/common/games/deduction/werewolf/index.js';
import type { DeductionSpeech } from '../../../resources/scripts/common/games/deduction/deduction_rules.js';

const RANDOM_RANGE = 2 ** 32;
const OPTIONAL_ROLES: readonly AvalonOptionalRole[] = [AvalonRole.Percival, AvalonRole.Morgana, AvalonRole.Mordred, AvalonRole.Oberon];

/** 开局前由房主管理的房间设置。 */
export interface RoomSettings {
  /** 狼人杀或阿瓦隆。 */
  mode: typeof DEDUCTION_MODE[keyof typeof DEDUCTION_MODE];
  /** 开局所需的真人玩家数。 */
  playerCount: number;
  /** 阿瓦隆附加角色。 */
  optionalRoles: AvalonOptionalRole[];
}

/** 将网络对象检查集中在服务端输入边界。 */
export function readObject(input: unknown): Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('无效的圆桌联机消息。');
  return input as Record<string, unknown>;
}

/** 校验规则、人数及可选角色，未指定时开默认狼人杀房间。 */
export function parseRoomSettings(input: unknown = { mode: DEDUCTION_MODE.Werewolf, playerCount: WEREWOLF_DEFAULT_PLAYERS }): RoomSettings {
  const { mode, playerCount, optionalRoles = mode === DEDUCTION_MODE.Avalon ? [AvalonRole.Percival] : [] } = readObject(input);
  if (mode !== DEDUCTION_MODE.Werewolf && mode !== DEDUCTION_MODE.Avalon) throw new Error('不支持该推理玩法。');
  const [min, max] = mode === DEDUCTION_MODE.Werewolf ? [WEREWOLF_MIN_PLAYERS, WEREWOLF_MAX_PLAYERS] : [AVALON_MIN_PLAYERS, AVALON_MAX_PLAYERS];
  if (typeof playerCount !== 'number' || !Number.isInteger(playerCount) || playerCount < min || playerCount > max) {
    throw new Error(`该玩法人数应为 ${min}–${max} 人。`);
  }
  if (!Array.isArray(optionalRoles) || optionalRoles.some((role) => !OPTIONAL_ROLES.includes(role))
    || (mode === DEDUCTION_MODE.Werewolf && optionalRoles.length > 0)) throw new Error('可选身份无效。');
  if (mode === DEDUCTION_MODE.Avalon) createAvalonDeck(playerCount, optionalRoles);
  return { mode, playerCount, optionalRoles: [...optionalRoles] };
}

/** 运行权威规则并将每次变动投影到一个座位。 */
export class DeductionMatch {
  /** 对局唯一标识，隔离过期操作。 */
  readonly id = randomUUID();
  /** 按座次排列的玩家标识。 */
  private readonly playerIds: string[];
  /** 服务端独占的裁判。 */
  private readonly game: AvalonGame | WerewolfGame;
  /** 当前可以提交操作的座位与请求。 */
  private pending: ReturnType<typeof findDeductionTurn> = null;
  /** 最新动作是发言时才保留，用于牌桌聊天气泡。 */
  private lastSpeech: DeductionSpeech | null = null;

  constructor(private readonly settings: RoomSettings) {
    this.playerIds = deductionPlayerIds(settings.playerCount);
    const options = { playerIds: this.playerIds, random: () => randomInt(RANDOM_RANGE) / RANDOM_RANGE };
    this.game = settings.mode === DEDUCTION_MODE.Avalon ? new AvalonGame({ ...options, optionalRoles: settings.optionalRoles }) : new WerewolfGame(options);
    this.game.start();
    this.updateTurn();
  }

  /** 裁判已产生获胜阵营。 */
  get finished(): boolean {
    return this.game.getState().winner !== null;
  }

  /** 校验座位、当前请求和操作，然后由 JS 裁判推进一帧。 */
  move(playerId: string, input: Record<string, unknown>): void {
    if (this.pending?.playerId !== playerId || input.requestId !== this.pending.request.id) throw new Error('当前没有对应的行动请求。');
    const decision = readObject(input.decision);
    if (decision.type !== this.pending.request.type) throw new Error('操作与当前行动不匹配。');
    this.game.submitDecision(playerId, { type: this.pending.request.type, value: decision.value }, this.pending.request.id);
    this.lastSpeech = decision.type === DEDUCTION_SPEAK ? this.game.getState(playerId).speechHistory.at(-1) ?? null : null;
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
