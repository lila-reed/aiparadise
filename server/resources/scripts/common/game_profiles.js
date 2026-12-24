import { INTERACTION_MODE } from './games/interaction/interaction_online_protocol.js';
import { DEDUCTION_MODE } from './games/deduction/deduction_online_protocol.js';

/** 每个玩法的人格最大长度，与 textarea 的 UTF-16 计数方式一致。 */
export const GAME_PERSONA_MAX_LENGTH = 1000;

/** 在 AI 用户资料页单独配置的互动及推理玩法。 */
export const GAME_PROFILE_KEYS = Object.freeze([...Object.values(INTERACTION_MODE), ...Object.values(DEDUCTION_MODE)]);

/** 角色可按玩法自动选择或限定一个 Agent SDK。 */
export const GAME_PROFILE_RUNTIMES = Object.freeze(/** @type {const} */ (['auto', 'mastra', 'codex']));
