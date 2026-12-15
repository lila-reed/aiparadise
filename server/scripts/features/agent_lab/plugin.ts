import type { Plugin } from '../../platform/plugin_host.js';
import { AGENT_LAB_API } from '../../../resources/scripts/common/agent_lab_protocol.js';

/** 实验台和编程比赛共用任务与回放。 */
export const AGENT_LAB: Plugin = {
  id: 'agent_lab',
  needs: 'gameAgents',
  http: {
    root: AGENT_LAB_API.root,
    create() {
      const { AgentLab }: typeof import('./agent_lab.js') = require('./agent_lab.ts');
      return new AgentLab();
    },
  },
};
