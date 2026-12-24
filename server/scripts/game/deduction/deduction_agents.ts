import { GameAgents, type GameAgentManager } from '../game_agents.js';
import { DEDUCTION_MODE } from '../../../resources/scripts/common/games/deduction/deduction_online_protocol.js';
import { buildDeductionPrompt, parseDeductionDecision, type DeductionView } from './deduction_prompt.js';
import type { RoomSettings } from './deduction_match.js';

/** 推理 AI 仅依据本座位的私有快照和同局公开资料决策。 */
export class DeductionAgents extends GameAgents<RoomSettings['mode'], DeductionView> {
  constructor(manager: GameAgentManager) {
    super(manager, { modes: Object.values(DEDUCTION_MODE), build: buildDeductionPrompt, parse: parseDeductionDecision });
  }
}
