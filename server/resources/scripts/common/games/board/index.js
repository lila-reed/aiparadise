/** 棋馆公开接口。策略可由专用工作线程直接导入 board_bot.js。 */
export { BoardGame, BOARD_ACTION, BOARD_REPLAY_TYPE } from "./board_game.js";
export { BoardGameInput, BoardGameOutput, BoardGameBotContainer } from "./board_game_ports.js";
export { BoardBot, chooseBoardMove } from "./board_bot.js";
export {
  BOARD_SEATS, BOARD_VARIANTS, BOARD_LEVELS, DEFAULT_VARIANT, DEFAULT_LEVEL,
  getBoardRules, getBoardVariant, getBoardLevel, getBoardOptions, boardSides,
} from "./board_rules.js";
export { squareName, pieceName } from "./board_notation.js";
