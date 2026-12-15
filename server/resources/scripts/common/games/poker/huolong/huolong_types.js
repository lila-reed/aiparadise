import { HuolongPhase, HuolongTrumpMode } from "./huolong_rules.js";

/** @typedef {(typeof HuolongPhase)[keyof typeof HuolongPhase]} HuolongPhaseValue */
/** @typedef {(typeof HuolongTrumpMode)[keyof typeof HuolongTrumpMode]} HuolongTrumpModeValue */
/** @typedef {import("./huolong_rules.js").HuolongPlay} HuolongPlay */
/** @typedef {import("./huolong_rules.js").HuolongTrick} HuolongTrick */
/** @typedef {import("./huolong_rules.js").HuolongBottomExchange} HuolongBottomExchange */

/**
 * @typedef {object} HuolongRules
 * @property {number} deckCount 牌组的完整副数。
 * @property {HuolongTrumpModeValue} trumpMode 死主或活主。
 * @property {boolean} constantTrumpTwo 是否启用常主 2。
 * @property {boolean} allowJokerPlanting 是否允许栽王。
 * @property {boolean} allowDowngrade 是否启用降级规则。
 */

/**
 * @typedef {object} HuolongDeclaration
 * @property {string} playerId 定主玩家。
 * @property {number} jokerCount 亮出的大王张数。
 * @property {string|null} cardId 确认花色所翻的牌，尚未确定时为 null。
 */

/**
 * @typedef {object} HuolongPlayerSnapshot
 * @property {string} playerId 玩家标识。
 * @property {number} teamIndex 从 0 开始的队伍编号。
 * @property {number} handSize 该座位的手牌数。
 * @property {number} score 本局已收取的分数。
 */

/**
 * @typedef {object} HuolongTeamSnapshot
 * @property {number} teamIndex 从 0 开始的队伍编号。
 * @property {number} level 当前等级。
 * @property {number} score 本局队伍总得分。
 * @property {string[]} playerIds 两名队员。
 */

/**
 * @typedef {object} HuolongResult
 * @property {number} roundNumber 结算的局数。
 * @property {number} winningTeamIndex 本局获胜队伍。
 * @property {string[]} winnerIds 本局获胜队员。
 * @property {number} dealerTeamIndex 本局庄家所在队伍。
 * @property {string} bottomCollectorId 最后一墩获胜的抠底玩家。
 * @property {number} bottomPoints 计给抠底玩家的底牌分。
 * @property {number[]} teamScores 结算时各队得分。
 * @property {number[]} levelsBefore 开局时两队等级。
 * @property {number[]} levelsAfter 本局结算后两队等级。
 * @property {number} levelsGained 获胜队实际升过的级数。
 * @property {boolean} downgraded 是否触发庄家降级。
 * @property {string|null} nextDealerId 下一局庄家，整场结束时为 null。
 */

/** @typedef {import("./huolong_rules.js").HuolongPlayConstraint} HuolongPlayConstraint */

/**
 * @typedef {object} HuolongPlayerView
 * @property {string} playerId 视角玩家。
 * @property {string[]} hand 仅该座位可见的手牌。
 * @property {number} trumpCount 手牌中的主牌数量，定主前仅包含已确定的主牌。
 * @property {number|null} initialTrumpCount 扣底和栽王完成后的主牌数量，出牌前尚未确定时为 null。
 * @property {boolean} canDeclareTrump 该玩家现在可否亮王定主。
 * @property {string[]} bottomCards 可见的底牌，包含庄家或抠底者所知的暗底。
 * @property {HuolongPlayConstraint|null} playConstraint 当前出牌的选牌约束。
 * @property {HuolongBottomExchange|null} bottomExchange 同点副牌的取回选择。
 * @property {number[][]} [plantingOptions] 联机时由服务器计算的合法大小王数量组合。
 */

/**
 * @typedef {object} HuolongState
 * @property {HuolongPhaseValue} phase 当前运行阶段。
 * @property {HuolongRules} rules 本场规则。
 * @property {boolean} isReplay 是否为回放。
 * @property {boolean} isReplayFinished 是否已经播完记录。
 * @property {number} actionCount 已执行操作数。
 * @property {number} roundNumber 当前局数。
 * @property {number} dealNumber 本场发牌次数，包含重发。
 * @property {number} drawRemaining 还未摸起的牌数。
 * @property {number} bottomSize 需要预留和扣回的底牌数。
 * @property {number} targetScore 闲家胜利所需分数。
 * @property {string|null} dealerId 当前庄家。
 * @property {string|null} trumpSuit 当前主花色。
 * @property {number|null} trumpRank 当前主点数。
 * @property {HuolongDeclaration|null} declaration 最近一次有效定主。
 * @property {HuolongDeclaration|null} pendingDeclaration 已亮王、待摸到花色的定主。
 * @property {string|null} leaderId 当前墩首引玩家。
 * @property {string|null} currentPlayerId 当前需要摸牌或行动的玩家。
 * @property {string[]} dealtBottomCards 摸牌结束时公示的原始底牌。
 * @property {string[]} bottomCards 栽王后已经公示的扣底牌。
 * @property {boolean} bottomVisible 扣底牌是否已经公示。
 * @property {string[]} pendingJokers 当前亮出并等待换牌的王。
 * @property {HuolongTeamSnapshot[]} teams 两队等级和分数。
 * @property {HuolongPlayerSnapshot[]} players 玩家公开状态。
 * @property {HuolongPlayerView|null} self 所选座位的私有状态。
 * @property {HuolongPlay[]} currentTrick 当前墩已出的牌。
 * @property {HuolongTrick[]} completedTricks 该局已经结算的墩。
 * @property {HuolongResult|null} lastRound 最近一次结算。
 * @property {number|null} winningTeamIndex 整场获胜队伍。
 */

export {};
