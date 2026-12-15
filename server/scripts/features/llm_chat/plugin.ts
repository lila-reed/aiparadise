import type { Plugin } from '../../platform/plugin_host.js';
import { LLM_CHAT_API } from '../../../resources/scripts/common/llm_chat_protocol.js';
import { getSqliteManager } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';

/** 聊天只需模型目录和消息存储。 */
export const LLM_CHAT: Plugin = {
  id: 'llm_chat',
  needs: 'models',
  http: {
    root: LLM_CHAT_API.root,
    create({ models }) {
      const { LLMChatService }: typeof import('./llm_chat.js') = require('./llm_chat.ts');
      return new LLMChatService(models(), getSqliteManager().llmChat);
    },
  },
};
