import { DEDUCTION_SPEAK } from "./deduction_rules.js";
import { DEDUCTION_MODE } from "./deduction_online_protocol.js";
import { AvalonFaction, AvalonPhase } from "./avalon/avalon_rules.js";
import { WerewolfPhase, WerewolfDecisionType } from "./werewolf/werewolf_rules.js";

/** 夜间同时开放的技能先按职位、再按座位排序。 */
const NIGHT_REQUEST_ORDER = [
  DEDUCTION_SPEAK, WerewolfDecisionType.WolfVote, WerewolfDecisionType.Guard, WerewolfDecisionType.Inspect, WerewolfDecisionType.Witch,
];

/** @typedef {{ id: string, type: string, topic?: string }} TurnRequest 当前决定所需的请求元数据。 */
/** @typedef {{ playerId: string, request: TurnRequest }} PendingTurn 当前等待的座位与请求。 */

/**
 * @param {string} mode 玩法标识。
 * @param {string} phase 对局阶段。
 * @param {readonly string[]} ids 有序座位。
 * @param {(id: string) => TurnRequest|null} readRequest 读取裁判对该座位的请求。
 * @returns {PendingTurn|null} 当前待处理的行动。
 */
export function findDeductionTurn(mode, phase, ids, readRequest) {
  const wolfNight = mode === DEDUCTION_MODE.Werewolf && phase === WerewolfPhase.Night;
  let pending = null;
  let rank = NIGHT_REQUEST_ORDER.length;
  for (const playerId of ids) {
    const request = readRequest(playerId);
    if (request === null) continue;
    if (!wolfNight) return { playerId, request };
    const priority = NIGHT_REQUEST_ORDER.indexOf(request.type);
    if (priority === 0) return { playerId, request };
    if (priority >= 0 && priority < rank) {
      rank = priority;
      pending = { playerId, request };
    }
  }
  return pending;
}

/**
 * @param {string} mode 玩法标识。
 * @param {string} phase 对局阶段。
 * @returns {boolean} 是否存在需要隐藏行动座位的步骤。
 */
export function isPrivateDeductionPhase(mode, phase) {
  return mode === DEDUCTION_MODE.Werewolf ? phase === WerewolfPhase.Night : phase === AvalonPhase.Assassination;
}

/**
 * @param {string} mode 玩法标识。
 * @param {{ phase: string, observer?: unknown, self: { playerId: string, faction?: string|null, wolfTeammateIds?: string[], knownEvilIds?: string[] }|null, players: { playerId: string, alive?: boolean }[] }} state 接收座位可见的状态。
 * @param {PendingTurn} pending 裁判当前等待的行动。
 * @returns {{ playerId: string|null, type: string, topic?: string }} 可传给该座位的行动提示。
 */
export function describeDeductionTurn(mode, state, pending) {
  const { playerId, request } = pending;
  const { type, topic } = request;
  const self = state.self;
  let visible = !isPrivateDeductionPhase(mode, state.phase) || Boolean(state.observer) || self?.playerId === playerId;
  if (!visible && mode === DEDUCTION_MODE.Werewolf) {
    const alive = state.players.some((player) => player.playerId === self?.playerId && player.alive);
    visible = type === DEDUCTION_SPEAK || Boolean(type === WerewolfDecisionType.WolfVote && alive && self?.wolfTeammateIds?.includes(playerId));
  } else if (!visible) {
    visible = Boolean(type === DEDUCTION_SPEAK && self?.faction === AvalonFaction.Evil && self.knownEvilIds?.includes(playerId));
  }
  return visible ? { playerId, type } : { playerId: null, type, topic };
}
