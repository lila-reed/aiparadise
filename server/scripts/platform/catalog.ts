import type { Plugin } from './plugin_host.js';
import { AI_USERS } from '../ai_user/plugin.js';
import { gameSpeech, MODEL_ADMIN_PLUGIN } from '../features/model_admin/plugin.js';
import { LLM_CHAT } from '../features/llm_chat/plugin.js';
import { AGENT_LAB } from '../features/agent_lab/plugin.js';
import { POKER } from '../game/poker/plugin.js';
import { MAHJONG } from '../game/mahjong/plugin.js';
import { BOARD } from '../game/board/plugin.js';
import { deductionPlugin } from '../game/deduction/plugin.js';
import { interactionPlugin } from '../game/interaction/plugin.js';

/** 仅从仓库内显式导入可信插件。纯浏览器应用只需标识。 */
export function pluginCatalog(disabled: readonly string[]): readonly Plugin[] {
  const withAI = !disabled.includes(AI_USERS.id);
  const speech = disabled.includes(MODEL_ADMIN_PLUGIN.id) ? undefined : gameSpeech;
  return [
    { id: 'snake01' }, { id: 'tank' }, { id: 'bill' },
    POKER, MAHJONG, BOARD, deductionPlugin(withAI, speech), interactionPlugin(withAI, speech),
    AI_USERS, MODEL_ADMIN_PLUGIN, LLM_CHAT, AGENT_LAB,
  ];
}
