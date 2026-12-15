import { PokerGameInput } from "../poker_game_ports.js";

/**
 * 读取攉龙的玩家或旁观者视角。
 * @extends {PokerGameInput<import("./huolong_types.js").HuolongState>}
 */
export class HuolongGameInput extends PokerGameInput {}
