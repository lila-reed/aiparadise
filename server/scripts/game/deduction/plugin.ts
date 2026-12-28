import type { Plugin } from '../../platform/plugin_host.js';
import type { GameSpeech } from '../game_voice.js';
import { DEDUCTION_SOCKET_PATH } from '../../../resources/scripts/common/games/deduction/deduction_online_protocol.js';

/** 真人房间不依赖模型服务，启用 AI 用户时才加载 Agent 运行时。 */
export function deductionPlugin(withAI: boolean, speech?: () => GameSpeech): Plugin {
  return {
    id: 'deduction',
    needs: withAI ? 'agents' : undefined,
    room: {
      path: DEDUCTION_SOCKET_PATH,
      create(server) {
        const { DeductionRooms }: typeof import('./deduction_rooms.js') = require('./deduction_rooms.ts');
        if (!withAI) return new DeductionRooms(server, { attachUpgrade: false });
        const { DeductionAgents }: typeof import('./deduction_agents.js') = require('./deduction_agents.ts');
        const { getAgentManager }: typeof import('../../../lilanode/server/scripts/agent_tools/mastra/agent_manager.js')
          = require('../../../lilanode/server/scripts/agent_tools/mastra/agent_manager.ts');
        return new DeductionRooms(server, {
          attachUpgrade: false, agents: new DeductionAgents(getAgentManager()), speech: speech?.(),
        });
      },
    },
  };
}
