import { DEFAULT_LEVEL, getBoardLevel, getBoardRules } from "./board_rules.js";
import { chooseMove as gomoku } from "./gomoku_bot.js";
import { chooseMove as reversi } from "./reversi_bot.js";
import { chooseMove as jungle } from "./jungle_bot.js";
import { chooseMove as halma } from "./halma_bot.js";
import { chooseMove as chess } from "./chess_bot.js";
import { chooseMove as xiangqi } from "./xiangqi_bot.js";
import { chooseMove as junqi } from "./junqi_bot.js";

const STRATEGIES = Object.freeze({ gomoku, reversi, jungle, halma, chess, xiangqi, junqi });

/** 浏览器与联机工作线程使用相同的 Bot 入口，暗棋只把公开视角传给策略。 */
export function chooseBoardMove(variant, position, level = DEFAULT_LEVEL, options = {}) {
  const rules = getBoardRules(variant);
  const { timeMs } = getBoardLevel(level);
  if (position.result) return null;
  const view = rules.publicPosition?.(position) ?? position;
  return STRATEGIES[variant](view, { timeMs, ...options, level });
}

/** 便于离线回归或其他宿主通过标准读写端口调用。 */
export class BoardBot {
  constructor(level = DEFAULT_LEVEL, options = {}) {
    this.level = getBoardLevel(level).id;
    this.options = options;
  }

  /** 仅在获得行动权时提出一次决策。 */
  chooseAction(state) {
    if (!state.self?.legalActions.length) return null;
    return chooseBoardMove(state.variant, state.position, this.level, this.options);
  }
}
