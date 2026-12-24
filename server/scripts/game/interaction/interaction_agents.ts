import { GameAgents, type GameAgentManager } from '../game_agents.js';
import { INTERACTION_MODE } from '../../../resources/scripts/common/games/interaction/interaction_online_protocol.js';
import type { InteractionMode } from './interaction_match.js';
import { buildInteractionPrompt, parseInteractionDecision, type InteractionView } from './interaction_prompt.js';

/** 使用互动派对规则和各自的玩法人格。 */
export class InteractionAgents extends GameAgents<InteractionMode, InteractionView> {
  constructor(manager: GameAgentManager) {
    super(manager, { modes: Object.values(INTERACTION_MODE), build: buildInteractionPrompt, parse: parseInteractionDecision });
  }
}
