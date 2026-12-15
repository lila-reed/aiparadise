import { PokerGameInput } from "../poker_game_ports.js";

/**
 * 为界面或机器人读取红心大战快照。
 * @extends {PokerGameInput<import("./hearts_game.js").HeartsState>}
 */
export class HeartsGameInput extends PokerGameInput {}
