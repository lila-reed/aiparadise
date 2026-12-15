import type { Plugin } from './plugin_host.js';
import { AI_USERS } from '../ai_user/plugin.js';
import { MODEL_ADMIN_PLUGIN } from '../features/model_admin/plugin.js';
import { LLM_CHAT } from '../features/llm_chat/plugin.js';
import { AGENT_LAB } from '../features/agent_lab/plugin.js';
import { POKER } from '../game/poker/plugin.js';
import { MAHJONG } from '../game/mahjong/plugin.js';
import { DEDUCTION } from '../game/deduction/plugin.js';
import { INTERACTION } from '../game/interaction/plugin.js';

/** 仅从仓库内显式导入可信插件。纯浏览器应用只需标识。 */
export const PLUGINS: readonly Plugin[] = [
  { id: 'snake01' }, { id: 'bill' },
  POKER, MAHJONG, DEDUCTION, INTERACTION,
  AI_USERS, MODEL_ADMIN_PLUGIN, LLM_CHAT, AGENT_LAB,
];
