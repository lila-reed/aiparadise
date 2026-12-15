import { createDeductionBotContainer } from "../deduction_game_ports.js";
import { AvalonGameInput } from "./avalon_game_input.js";
import { AvalonGameOutput } from "./avalon_game_output.js";

/** 为阿瓦隆 Bot 绑定同一座位的状态、发言与决策。 */
export class AvalonGameBotContainer extends createDeductionBotContainer(AvalonGameInput, AvalonGameOutput) {}
