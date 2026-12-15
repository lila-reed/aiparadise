import { createInteractionBotContainer } from "../interaction_game_ports.js";
import { HedbanzGameInput } from "./hedbanz_game_input.js";
import { HedbanzGameOutput } from "./hedbanz_game_output.js";

/** 为额头猜词 Bot 绑定同一座位的状态与决策接口。 */
export class HedbanzGameBotContainer extends createInteractionBotContainer(HedbanzGameInput, HedbanzGameOutput) {}
