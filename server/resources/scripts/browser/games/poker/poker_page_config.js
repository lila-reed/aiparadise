import {
  HeartsGame, HeartsGameBotContainer, HeartsGameBotExample, HeartsGameOutput,
} from "../../../common/games/poker/hearts/index.js";
import {
  LandloadGame, LandloadGameBotContainer, LandloadGameBotExample, LandloadGameOutput,
} from "../../../common/games/poker/landload/index.js";
import {
  HuolongGame, HuolongGameBotContainer, HuolongGameBotExample, HuolongGameOutput,
} from "../../../common/games/poker/huolong/index.js";
import { MODE, POKER_POSITIONS, SEAT_TYPE } from "../../../common/games/poker/poker_online_protocol.js";

export { MODE, SEAT_TYPE as PLAYER_TYPE };
/** 牌桌操作按钮使用的命令。 */
export const COMMAND = Object.freeze({
  Confirm: "confirm", Pass: "pass", Hint: "hint", Clear: "clear", NextRound: "next-round", Redeal: "redeal",
  DeclareTrump: "declare-trump", SkipDeclaration: "skip-declaration", SkipPlanting: "skip-planting",
});
/** 允许当前登录用户控制的座位。 */
export const LOCAL_POSITION = "south";
/** 面向玩家显示的座位名称。 */
export const SEAT_NAMES = Object.freeze({ south: "南位", west: "西位", north: "北位", east: "东位" });

/** 玩法的展示信息、座位顺序和游戏接口。 */
export const MODES = Object.freeze({
  [MODE.Hearts]: {
    title: "红心大战",
    suit: "♥",
    positions: POKER_POSITIONS[MODE.Hearts],
    note: "左传 → 右传 → 对传 → 不传。总分最低者获胜。",
    Game: HeartsGame,
    Output: HeartsGameOutput,
    Container: HeartsGameBotContainer,
    Bot: HeartsGameBotExample,
  },
  [MODE.Landload]: {
    title: "斗地主",
    suit: "♠",
    positions: POKER_POSITIONS[MODE.Landload],
    note: "叫 1–3 分争当地主。三家不叫则重发。",
    Game: LandloadGame,
    Output: LandloadGameOutput,
    Container: LandloadGameBotContainer,
    Bot: LandloadGameBotExample,
  },
  [MODE.Huolong]: {
    title: "攉龙",
    suit: "♦",
    positions: POKER_POSITIONS[MODE.Huolong],
    note: "对家组队，逆时针行动。先争分，再争抠底升级，率先打到 2 获胜。",
    Game: HuolongGame,
    Output: HuolongGameOutput,
    Container: HuolongGameBotContainer,
    Bot: HuolongGameBotExample,
  },
});

/**
 * @typedef {object} PokerPageSeat
 * @property {string} id 游戏中的玩家标识。
 * @property {string} name 界面显示名。
 * @property {string} position 牌桌位置。
 * @property {string|null} type 控制方式，回放未记录时为 null。
 * @property {string|null} avatarPath 当前登录用户的头像地址。
 */

/**
 * 将游戏座位映射到牌桌位置。
 * @param {string} mode 当前玩法。
 * @param {(string|null)[]} types 按行牌顺序排列的控制方式。
 * @param {readonly string[]} [playerIds] 玩法引擎的玩家标识。
 * @param {{username?: string, nickname?: string, avatarPath?: string}|null} [localUser] 真人座位的登录账号。
 * @returns {PokerPageSeat[]} 牌桌座位。
 */
export function createSeats(mode, types, playerIds = MODES[mode].positions, localUser = null) {
  return playerIds.map((id, index) => {
    const position = MODES[mode].positions[index];
    const type = types[index] ?? null;
    const account = position === LOCAL_POSITION && type === SEAT_TYPE.Human ? localUser : null;
    const name = account?.nickname || account?.username || (id === position ? SEAT_NAMES[position] : id);
    return { id, name, position, type, avatarPath: account?.avatarPath || null };
  });
}
