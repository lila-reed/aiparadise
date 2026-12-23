import type { Plugin } from '../../platform/plugin_host.js';
import type { GameSpeech } from './interaction_voice.js';
import { INTERACTION_SOCKET_PATH } from '../../../resources/scripts/common/games/interaction/interaction_online_protocol.js';

/** 关闭 AI 用户时仍保留真人和普通 Bot 房间，无需初始化 Agent 运行时。 */
export function interactionPlugin(withAI: boolean, speech?: () => GameSpeech): Plugin {
  return {
    id: 'interaction',
    needs: withAI ? 'agents' : undefined,
    room: {
      path: INTERACTION_SOCKET_PATH,
      create(server) {
        const { InteractionRooms }: typeof import('./interaction_rooms.js') = require('./interaction_rooms.ts');
        if (!withAI) return new InteractionRooms(server, { attachUpgrade: false });
        const { InteractionAgents }: typeof import('./interaction_agents.js') = require('./interaction_agents.ts');
        const { getAgentManager }: typeof import('../../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js')
          = require('../../../lilanode/server/scripts/agent_tools/mastra/agent_manager.ts');
        return new InteractionRooms(server, {
          attachUpgrade: false, agents: new InteractionAgents(getAgentManager()), speech: speech?.(),
        });
      },
    },
  };
}
