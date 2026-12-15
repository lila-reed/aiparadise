import { createInteractionBotContainer } from "../interaction_game_ports.js";
import { UndercoverGameInput } from "./undercover_game_input.js";
import { UndercoverGameOutput } from "./undercover_game_output.js";

/** 为谁是卧底 Bot 绑定同一座位的状态、发言与投票接口。 */
export class UndercoverGameBotContainer extends createInteractionBotContainer(UndercoverGameInput, UndercoverGameOutput) {}
