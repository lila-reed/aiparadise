import { createDeductionBotContainer } from "../deduction_game_ports.js";
import { WerewolfGameInput } from "./werewolf_game_input.js";
import { WerewolfGameOutput } from "./werewolf_game_output.js";

/** 为狼人杀 Bot 绑定同一座位的状态、发言与决策。 */
export class WerewolfGameBotContainer extends createDeductionBotContainer(WerewolfGameInput, WerewolfGameOutput) {}
