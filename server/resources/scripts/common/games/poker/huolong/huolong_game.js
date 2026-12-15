import { PokerJoker, PokerRank } from "../poker_cards.js";
import { PokerGameRuntime, requirePokerPhase } from "../poker_game_runtime.js";
import { HuolongGameInput } from "./huolong_game_input.js";
import { HuolongGameOutput } from "./huolong_game_output.js";
import {
  countHuolongPoints, createHuolongDeck, getHuolongCard,
  getHuolongPlayConstraint, getHuolongSuit, isHuolongJoker,
  planHuolongBottomExchange, requireHuolongJokerPlanting, requireHuolongPlay, requireHuolongSelection,
  resolveHuolongTrick, settleHuolongRound, HUOLONG_BOTTOM_PER_DECK, HUOLONG_DEFAULT_DECK_COUNT, HUOLONG_FINAL_LEVEL,
  HUOLONG_PLAYER_COUNT, HUOLONG_TARGET_PER_DECK, HUOLONG_TEAM_COUNT,
  HUOLONG_TRUMP_SUIT, HuolongPhase, HuolongTrumpMode,
} from "./huolong_rules.js";

const DEFAULT_PLAYER_IDS = Object.freeze(["player1", "player2", "player3", "player4"]);
const REPLAY_VERSION = 1;
const ACTION = Object.freeze({
  Deal: "deal", NextRound: "nextRound", Draw: "draw", Declare: "declareTrump",
  ReturnBottom: "returnBottomCards", Plant: "plantJokers", TakeBottom: "takeBottomCards", Play: "playCards",
});

/** @typedef {import("./huolong_types.js").HuolongRules} HuolongRules */
/** @typedef {import("./huolong_types.js").HuolongState} HuolongState */
/** @typedef {import("./huolong_types.js").HuolongPhaseValue} HuolongPhaseValue */
/** @typedef {import("./huolong_types.js").HuolongDeclaration} HuolongDeclaration */
/** @typedef {import("./huolong_types.js").HuolongResult} HuolongResult */
/** @typedef {import("./huolong_types.js").HuolongPlayerView} HuolongPlayerView */
/** @typedef {import("./huolong_rules.js").HuolongTrump} HuolongTrump */
/** @typedef {import("./huolong_rules.js").HuolongPlay} HuolongPlay */
/** @typedef {import("./huolong_rules.js").HuolongTrick} HuolongTrick */
/** @typedef {import("./huolong_rules.js").HuolongBottomExchange} HuolongBottomExchange */
/** @typedef {import("../../shared/subscription.js").Subscription} Subscription */
/** @typedef {{type: typeof ACTION.Deal|typeof ACTION.NextRound, deck: string[]}} HuolongDealAction 发牌和洗完的牌序。 */
/** @typedef {{type: typeof ACTION.Draw|typeof ACTION.Declare, playerId: string}} HuolongDrawAction 摸牌或亮王。 */
/** @typedef {typeof ACTION.ReturnBottom|typeof ACTION.Plant|typeof ACTION.TakeBottom|typeof ACTION.Play} HuolongCardCommand 选择牌的操作名。 */
/** @typedef {{type: HuolongCardCommand, playerId: string, cardIds: string[]}} HuolongCardAction 玩家提交的选牌。 */
/** @typedef {HuolongDealAction|HuolongDrawAction|HuolongCardAction} HuolongAction */

/**
 * @typedef {object} HuolongReplayDataset
 * @property {number} version 格式版本。
 * @property {string[]} playerIds 逆时针座位顺序。
 * @property {HuolongRules} rules 本场规则。
 * @property {HuolongAction[]} actions 按顺序接受的操作。
 */

/**
 * @typedef {object} HuolongRound
 * @property {string[][]} hands 各座位手牌。
 * @property {number[]|null} initialTrumpCounts 扣底和栽王完成后各座位的主牌数。
 * @property {string[]} stock 供各座位逐张摸取的牌。
 * @property {number} drawnCount 已摸起的牌数。
 * @property {string[]} reservedBottom 尚未公示的预留底牌。
 * @property {string[]} dealtBottom 摸牌后公示并交给庄家的原始底牌。
 * @property {string[]} bottom 庄家扣回并经栽王调整的底牌。
 * @property {string[]} originalBottom 庄家原扣底牌中尚未被换走的实体牌。
 * @property {boolean} bottomVisible 扣回的牌是否公开。
 * @property {number|null} dealerIndex 庄家座位。
 * @property {string|null} trumpSuit 当前选定的主花色。
 * @property {number} trumpRank 本局主点数。
 * @property {boolean} needsDeclaration 这一局是否需要定主。
 * @property {HuolongDeclaration|null} declaration 最近一次已经定色的亮王。
 * @property {HuolongDeclaration|null} pendingDeclaration 尚未定色的亮王。
 * @property {number|null} currentIndex 当前摸牌或行动座位。
 * @property {number|null} leaderIndex 当前墩首引座位。
 * @property {number|null} bottomCollectorIndex 最后一墩的赢家。
 * @property {string[]} pendingJokers 已亮出但尚未结算换牌的王。
 * @property {HuolongBottomExchange|null} exchange 正等待的底牌选择。
 * @property {number[]} scores 各座位得分。
 * @property {HuolongPlay[]} trick 当前墩。
 * @property {HuolongTrick[]} completedTricks 已完成的墩。
 */

/** @param {HuolongAction} action 回放中的待验证操作。 */
function copyAction(action) {
  if ((action?.type === ACTION.Deal || action?.type === ACTION.NextRound) && Array.isArray(action.deck)) {
    return { type: action.type, deck: [...action.deck] };
  }
  if ((action?.type === ACTION.Draw || action?.type === ACTION.Declare) && typeof action.playerId === "string") {
    return { type: action.type, playerId: action.playerId };
  }
  if ((action?.type === ACTION.ReturnBottom || action?.type === ACTION.Plant
    || action?.type === ACTION.TakeBottom || action?.type === ACTION.Play)
    && typeof action.playerId === "string" && Array.isArray(action.cardIds)) {
    return { type: action.type, playerId: action.playerId, cardIds: [...action.cardIds] };
  }
  throw new TypeError("无效的攉龙回放操作。");
}

/** @param {number} index 座位索引。 */
function nextSeat(index) {
  return (index + 1) % HUOLONG_PLAYER_COUNT;
}

/** @param {number} index 座位索引。 */
function teamOf(index) {
  return index % HUOLONG_TEAM_COUNT;
}

/** @param {HuolongRules} rules 本场设置。 */
function requireRules(rules) {
  if (rules.trumpMode !== HuolongTrumpMode.Fixed && rules.trumpMode !== HuolongTrumpMode.Changeable) {
    throw new RangeError("攉龙主花色规则必须为死主或活主。");
  }
  if ([rules.constantTrumpTwo, rules.allowJokerPlanting, rules.allowDowngrade].some((value) => typeof value !== "boolean")) {
    throw new TypeError("攉龙可选规则必须使用布尔值。");
  }
}

/** 提供本地行牌、分座位快照和逐操作回放的四人攉龙游戏。 */
export class HuolongGame {
  /** @type {PokerGameRuntime<HuolongAction>} 座位、洗牌和回放管理。 */
  #runtime;
  /** @type {HuolongRules} 本场设置。 */
  #rules;
  /** @type {readonly string[]} 当前副数下完整的实体牌。 */
  #deck;
  /** @type {HuolongPhaseValue} 游戏阶段。 */
  #phase = HuolongPhase.Ready;
  /** @type {HuolongRound|null} 本局数据。 */
  #round = null;
  /** @type {number[]} 两队当前等级。 */
  #levels = Array.from({ length: HUOLONG_TEAM_COUNT }, () => PokerRank.Three);
  /** @type {(number|null)[]} 每队最近一次实际坐庄的座位。 */
  #lastDealers = Array.from({ length: HUOLONG_TEAM_COUNT }, () => null);
  /** @type {number|null} 下一局的庄家。 */
  #nextDealer = null;
  /** @type {string|null} 首局确定的花色，供死主使用。 */
  #fixedTrumpSuit = null;
  /** @type {HuolongResult|null} 最近一次结算。 */
  #lastRound = null;
  /** @type {number|null} 率先打到 2 的获胜队伍。 */
  #winningTeam = null;
  /** 开始新局时增加，重发时保留。 */
  #roundNumber = 0;
  /** 每次发牌都增加，含重新发牌。 */
  #dealNumber = 0;

  /**
   * @param {Partial<HuolongRules>&{playerIds?: readonly string[], random?: () => number}} [options]
   * 玩法选项。座位按逆时针排列，第一张牌由首座摸取。
   */
  constructor({
    playerIds = DEFAULT_PLAYER_IDS, random = Math.random, deckCount = HUOLONG_DEFAULT_DECK_COUNT,
    trumpMode = HuolongTrumpMode.Fixed, constantTrumpTwo = true, allowJokerPlanting = true, allowDowngrade = true,
  } = {}) {
    this.#rules = { deckCount, trumpMode, constantTrumpTwo, allowJokerPlanting, allowDowngrade };
    requireRules(this.#rules);
    this.#deck = createHuolongDeck(deckCount);
    this.#runtime = new PokerGameRuntime(playerIds, HUOLONG_PLAYER_COUNT, random, (action) => this.#applyAction(action));
  }

  /** @returns {boolean} 是否处于回放模式。 */
  get isReplay() {
    return this.#runtime.isReplay;
  }

  /** @returns {boolean} 回放是否已经播完。 */
  get isReplayFinished() {
    return this.#runtime.isReplayFinished;
  }

  /**
   * @param {HuolongGameInput} input 只读视角。
   * @param {string|number|null} [targetPlayer] 玩家标识或座位索引，null 表示旁观。
   * @returns {Subscription} 可撤销的绑定。
   */
  registerInput(input, targetPlayer = null) {
    if (!(input instanceof HuolongGameInput)) throw new TypeError("必须提供 HuolongGameInput。");
    const index = this.#runtime.resolveViewIndex(targetPlayer);
    return input._attach(() => this.getState(index));
  }

  /**
   * @param {HuolongGameOutput} output 提交操作的接口。
   * @param {string|number} targetPlayer 玩家标识或座位索引。
   * @returns {Subscription} 可撤销的绑定。
   */
  registerOutput(output, targetPlayer) {
    this.#runtime.requireLive();
    if (!(output instanceof HuolongGameOutput)) throw new TypeError("必须提供 HuolongGameOutput。");
    const playerId = this.#runtime.playerIds[this.#runtime.resolvePlayerIndex(targetPlayer)];
    return output._attach({
      drawCard: () => this.drawCard(playerId),
      declareTrump: () => this.declareTrump(playerId),
      returnBottomCards: (cards) => this.returnBottomCards(playerId, cards),
      plantJokers: (cards) => this.plantJokers(playerId, cards),
      takeBottomCards: (cards) => this.takeBottomCards(playerId, cards),
      playCards: (cards) => this.playCards(playerId, cards),
    });
  }

  /**
   * @param {string|number|null} [targetPlayer] 玩家标识或座位索引，null 表示旁观。
   * @returns {HuolongState} 与游戏内部状态隔离的快照。
   */
  getState(targetPlayer = null) {
    const networkState = this.#runtime.getNetworkState(targetPlayer);
    return networkState ? /** @type {HuolongState} */ (networkState)
      : this.#createState(this.#runtime.resolveViewIndex(targetPlayer));
  }

  /** @param {HuolongState} state 服务器发送的座位快照。 */
  applyNetworkState(state) {
    this.#runtime.applyNetworkState(state);
  }

  /** 洗牌开始第一局，摸牌仍由座位逐张执行。 */
  start() {
    this.#runtime.requireLive();
    requirePokerPhase(this.#phase, HuolongPhase.Ready);
    this.#runtime.dealDeck(this.#deck, (deck) => ({ type: ACTION.Deal, deck }));
  }

  /** 本次没有定出主花色时，重新洗牌并保留局数。 */
  redeal() {
    this.#runtime.requireLive();
    requirePokerPhase(this.#phase, HuolongPhase.Redeal);
    this.#runtime.dealDeck(this.#deck, (deck) => ({ type: ACTION.Deal, deck }));
  }

  /** 本局结算后，按已经算出的下一名庄家继续。 */
  startNextRound() {
    this.#runtime.requireLive();
    requirePokerPhase(this.#phase, HuolongPhase.RoundEnded);
    this.#runtime.dealDeck(this.#deck, (deck) => ({ type: ACTION.NextRound, deck }));
  }

  /** @param {string|number} targetPlayer 当前摸牌座位。 */
  drawCard(targetPlayer) {
    this.#runtime.requireLive();
    const playerId = this.#runtime.playerIds[this.#runtime.resolvePlayerIndex(targetPlayer)];
    this.#runtime.commit({ type: ACTION.Draw, playerId });
  }

  /** @param {string|number} targetPlayer 已经摸到足够大王的定主玩家。 */
  declareTrump(targetPlayer) {
    this.#runtime.requireLive();
    const playerId = this.#runtime.playerIds[this.#runtime.resolvePlayerIndex(targetPlayer)];
    this.#runtime.commit({ type: ACTION.Declare, playerId });
  }

  /**
   * @param {string|number} targetPlayer 庄家。
   * @param {string[]} cardIds 扣回的实体牌。
   */
  returnBottomCards(targetPlayer, cardIds) {
    this.#submitCards(ACTION.ReturnBottom, targetPlayer, cardIds);
  }

  /**
   * @param {string|number} targetPlayer 当前可以栽王的玩家。
   * @param {string[]} cardIds 要栽的王，空数组表示跳过。
   */
  plantJokers(targetPlayer, cardIds) {
    this.#submitCards(ACTION.Plant, targetPlayer, cardIds);
  }

  /**
   * @param {string|number} targetPlayer 欲栽王的座位。
   * @param {string[]} cardIds 选中的王。
   * @returns {boolean} 能否栽入所选的王。查询不公开暗底或改变对局。
   */
  canPlantJokers(targetPlayer, cardIds) {
    const networkState = /** @type {HuolongState|null} */ (this.#runtime.getNetworkState(targetPlayer));
    if (networkState) {
      const self = networkState.self;
      if (!self || new Set(cardIds).size !== cardIds.length
        || !cardIds.every((id) => self.hand.includes(id) && isHuolongJoker(id))) return false;
      const red = cardIds.filter((id) => getHuolongCard(id)?.faceId === PokerJoker.Red).length;
      return self.plantingOptions?.some(([r, b]) => r === red && b === cardIds.length - red) ?? false;
    }
    const index = this.#runtime.resolvePlayerIndex(targetPlayer);
    const round = this.#round;
    if (this.isReplay || this.#phase !== HuolongPhase.PlantingJokers || !round || round.currentIndex !== index
      || !Array.isArray(cardIds) || !cardIds.length) return false;
    try {
      this.#planPlant(round, index, cardIds);
      return true;
    } catch (error) {
      if (error instanceof RangeError) return false;
      throw error;
    }
  }

  /** @param {string} playerId 当前座位。@returns {number[][]} 可栽入底牌的大小王数量组合。 */
  getPlantingOptions(playerId) {
    if (this.#phase !== HuolongPhase.PlantingJokers || this.#playerId(this.#round?.currentIndex) !== playerId) return [];
    const hand = this.getState(playerId).self?.hand ?? [];
    const red = hand.filter((id) => getHuolongCard(id)?.faceId === PokerJoker.Red);
    const black = hand.filter((id) => getHuolongCard(id)?.faceId === PokerJoker.Black);
    const options = [];
    for (let r = 0; r <= red.length; r += 1) {
      for (let b = 0; b <= black.length; b += 1) {
        if (this.canPlantJokers(playerId, [...red.slice(0, r), ...black.slice(0, b)])) options.push([r, b]);
      }
    }
    return options;
  }

  /**
   * @param {string|number} targetPlayer 等待从同级副牌中选牌的玩家。
   * @param {string[]} cardIds 只提交可选范围中的牌。
   */
  takeBottomCards(targetPlayer, cardIds) {
    this.#submitCards(ACTION.TakeBottom, targetPlayer, cardIds);
  }

  /**
   * @param {string|number} targetPlayer 当前出牌玩家。
   * @param {string[]} cardIds 出牌实体标识。
   */
  playCards(targetPlayer, cardIds) {
    this.#submitCards(ACTION.Play, targetPlayer, cardIds);
  }

  /** @returns {HuolongReplayDataset} 可序列化的回放，包括完整牌序，应由主持方保管。 */
  exportReplayDataset() {
    return {
      version: REPLAY_VERSION, playerIds: [...this.#runtime.playerIds],
      rules: { ...this.#rules }, actions: this.#runtime.exportActions(copyAction),
    };
  }

  /**
   * @param {HuolongReplayDataset} dataset 导出的回放数据。
   * @returns {HuolongGame} 处于回放模式的游戏。
   */
  static createReplay(dataset) {
    if (dataset?.version !== REPLAY_VERSION || !Array.isArray(dataset.playerIds) || !Array.isArray(dataset.actions)
      || !dataset.rules || !Number.isInteger(dataset.rules.deckCount)) {
      throw new TypeError("无效的攉龙回放数据或版本。");
    }
    requireRules(dataset.rules);
    const game = new HuolongGame({ ...dataset.rules, playerIds: dataset.playerIds, random: Math.random });
    game.#runtime.loadReplay(dataset.actions, copyAction);
    return game;
  }

  /** @returns {boolean} 是否成功播放了一项回放操作。 */
  advanceReplay() {
    return this.#runtime.advanceReplay();
  }

  /**
   * @param {HuolongCardCommand} type 选择牌的操作。
   * @param {string|number} targetPlayer 行动座位。
   * @param {string[]} cardIds 所选实体牌。
   */
  #submitCards(type, targetPlayer, cardIds) {
    this.#runtime.requireLive();
    if (!Array.isArray(cardIds)) throw new TypeError("选牌必须是实体牌标识数组。");
    const playerId = this.#runtime.playerIds[this.#runtime.resolvePlayerIndex(targetPlayer)];
    this.#runtime.commit({ type, playerId, cardIds: [...cardIds] });
  }

  /** @param {HuolongAction} action 实时与回放共用的操作。 */
  #applyAction(action) {
    if ("deck" in action) {
      this.#applyDeal(action.type, action.deck);
      return;
    }
    const index = this.#runtime.resolvePlayerIndex(action.playerId);
    if (action.type === ACTION.Declare) {
      requirePokerPhase(this.#phase, HuolongPhase.Drawing);
      this.#applyDeclaration(index);
      return;
    }
    const round = this.#round;
    if (!round || round.currentIndex !== index) throw new Error("尚未轮到该玩家操作。");
    switch (action.type) {
      case ACTION.Draw:
        requirePokerPhase(this.#phase, HuolongPhase.Drawing);
        this.#applyDraw(round, index);
        break;
      case ACTION.ReturnBottom:
        requirePokerPhase(this.#phase, HuolongPhase.ReturningBottom);
        this.#applyReturnBottom(round, index, action.cardIds);
        break;
      case ACTION.Plant:
        requirePokerPhase(this.#phase, HuolongPhase.PlantingJokers);
        this.#applyPlant(round, index, action.cardIds);
        break;
      case ACTION.TakeBottom:
        requirePokerPhase(this.#phase, HuolongPhase.TakingBottom);
        this.#applyTakeBottom(round, index, action.cardIds);
        break;
      case ACTION.Play:
        requirePokerPhase(this.#phase, HuolongPhase.Playing);
        this.#applyPlay(round, index, action.cardIds);
        break;
    }
  }

  /**
   * @param {HuolongDealAction["type"]} type 发牌操作类型。
   * @param {string[]} deck 洗牌结果。
   */
  #applyDeal(type, deck) {
    if (type === ACTION.NextRound) {
      requirePokerPhase(this.#phase, HuolongPhase.RoundEnded);
    } else if (this.#phase !== HuolongPhase.Ready && this.#phase !== HuolongPhase.Redeal) {
      throw new Error("只能在开局或定主失败后重新发牌。");
    }
    const actualCards = new Set(deck);
    if (deck.length !== this.#deck.length || this.#deck.some((cardId) => !actualCards.has(cardId))) {
      throw new RangeError("发牌必须使用规则指定的完整实体牌组。");
    }
    const initialDealer = this.#nextDealer;
    const trumpSuit = this.#rules.trumpMode === HuolongTrumpMode.Fixed ? this.#fixedTrumpSuit : null;
    const bottomSize = this.#rules.deckCount * HUOLONG_BOTTOM_PER_DECK;
    this.#round = {
      hands: this.#runtime.playerIds.map(() => []),
      initialTrumpCounts: null,
      stock: deck.slice(0, -bottomSize), drawnCount: 0, reservedBottom: deck.slice(-bottomSize),
      dealtBottom: [], bottom: [], originalBottom: [], bottomVisible: false,
      dealerIndex: initialDealer, trumpSuit, trumpRank: this.#levels[teamOf(initialDealer ?? 0)],
      needsDeclaration: trumpSuit === null, declaration: null, pendingDeclaration: null,
      currentIndex: initialDealer ?? 0, leaderIndex: null, bottomCollectorIndex: null,
      pendingJokers: [], exchange: null, scores: this.#runtime.playerIds.map(() => 0),
      trick: [], completedTricks: [],
    };
    if (this.#phase !== HuolongPhase.Redeal) this.#roundNumber += 1;
    this.#dealNumber += 1;
    this.#phase = HuolongPhase.Drawing;
  }

  /**
   * @param {HuolongRound} round 本局状态。
   * @param {number} index 欲定主的座位。
   * @returns {number} 可亮出的大王张数，0 表示不满足。
   */
  #getDeclarationCount(round, index) {
    if (this.#phase !== HuolongPhase.Drawing || !round.needsDeclaration || round.currentIndex === null) return 0;
    const offset = (index - round.currentIndex + HUOLONG_PLAYER_COUNT) % HUOLONG_PLAYER_COUNT;
    if (round.stock.length - round.drawnCount <= offset) return 0;
    const needed = (round.pendingDeclaration?.jokerCount ?? round.declaration?.jokerCount ?? 0) + 1;
    const held = round.hands[index].filter((cardId) => getHuolongCard(cardId)?.faceId === PokerJoker.Red).length;
    return held >= needed ? needed : 0;
  }

  /** @param {number} index 定主座位。 */
  #applyDeclaration(index) {
    const round = /** @type {HuolongRound} */ (this.#round);
    const jokerCount = this.#getDeclarationCount(round, index);
    if (!jokerCount) throw new Error("该玩家不能定主，需要更多大王且还须能摸牌。");
    round.pendingDeclaration = { playerId: this.#runtime.playerIds[index], jokerCount, cardId: null };
  }

  /**
   * @param {HuolongRound} round 本局状态。
   * @param {number} index 摸牌座位。
   */
  #applyDraw(round, index) {
    const cardId = round.stock[round.drawnCount];
    round.hands[index].push(cardId);
    round.drawnCount += 1;
    const pending = round.pendingDeclaration;
    const suit = getHuolongCard(cardId)?.suit;
    if (pending?.playerId === this.#runtime.playerIds[index] && suit) {
      round.declaration = { ...pending, cardId };
      round.pendingDeclaration = null;
      round.trumpSuit = suit;
    }
    if (round.drawnCount < round.stock.length) {
      round.currentIndex = nextSeat(index);
    } else {
      this.#finishDrawing(round);
    }
  }

  /** @param {HuolongRound} round 摸牌结束的本局。 */
  #finishDrawing(round) {
    round.pendingDeclaration = null;
    if (round.trumpSuit === null) {
      round.currentIndex = null;
      this.#phase = HuolongPhase.Redeal;
      return;
    }
    if (round.dealerIndex === null) {
      const declaration = /** @type {HuolongDeclaration} */ (round.declaration);
      round.dealerIndex = this.#runtime.resolvePlayerIndex(declaration.playerId);
      this.#fixedTrumpSuit = round.trumpSuit;
    }
    this.#lastDealers[teamOf(round.dealerIndex)] = round.dealerIndex;
    round.dealtBottom = round.reservedBottom;
    round.reservedBottom = [];
    round.hands[round.dealerIndex].push(...round.dealtBottom);
    round.currentIndex = round.dealerIndex;
    this.#phase = HuolongPhase.ReturningBottom;
  }

  /**
   * @param {HuolongRound} round 已经定主的本局。
   * @returns {HuolongTrump} 行牌使用的主牌配置。
   */
  #trump(round) {
    return {
      suit: round.trumpSuit ?? HUOLONG_TRUMP_SUIT, rank: round.trumpRank, constantTrumpTwo: this.#rules.constantTrumpTwo,
    };
  }

  /**
   * @param {HuolongRound} round 本局状态。
   * @param {number} index 庄家座位。
   * @param {string[]} cards 扣底牌。
   */
  #applyReturnBottom(round, index, cards) {
    requireHuolongSelection(round.hands[index], cards, this.#rules.deckCount * HUOLONG_BOTTOM_PER_DECK);
    const hasJokers = cards.some(isHuolongJoker);
    if (hasJokers && !this.#rules.allowJokerPlanting) throw new Error("本场禁止栽王。");
    requireHuolongJokerPlanting(cards);
    const selected = new Set(cards);
    round.hands[index] = round.hands[index].filter((cardId) => !selected.has(cardId));
    round.bottom = [...cards];
    round.originalBottom = [...cards];
    round.bottomVisible = hasJokers;
    if (this.#rules.allowJokerPlanting) this.#advancePlanting(round, index);
    else this.#startPlaying(round);
  }

  /**
   * @param {HuolongRound} round 本局状态。
   * @param {number} index 当前栽王玩家。
   * @param {string[]} jokers 要栽的王。
   */
  #applyPlant(round, index, jokers) {
    if (!jokers.length) {
      this.#advancePlanting(round, index);
      return;
    }
    const exchange = this.#planPlant(round, index, jokers);
    round.bottomVisible = true;
    if (exchange.choiceCount) {
      round.pendingJokers = jokers;
      round.exchange = exchange;
      this.#phase = HuolongPhase.TakingBottom;
    } else {
      this.#finishExchange(round, index, jokers, exchange.required);
    }
  }

  /**
   * @param {HuolongRound} round 本局状态。
   * @param {number} index 当前栽王玩家。
   * @param {string[]} jokers 要栽的王。
   * @returns {HuolongBottomExchange} 合法时收回原底牌的方案。
   */
  #planPlant(round, index, jokers) {
    requireHuolongSelection(round.hands[index], jokers, jokers.length);
    if (!jokers.every(isHuolongJoker)) throw new RangeError("非庄家只能栽王。");
    const exchange = planHuolongBottomExchange(round.originalBottom, jokers.length, this.#trump(round));
    const required = new Set(exchange.required);
    requireHuolongJokerPlanting([...round.bottom.filter((cardId) => !required.has(cardId)), ...jokers]);
    return exchange;
  }

  /**
   * @param {HuolongRound} round 本局状态。
   * @param {number} index 领取副牌的玩家。
   * @param {string[]} cards 从候选中选出的牌。
   */
  #applyTakeBottom(round, index, cards) {
    const exchange = /** @type {HuolongBottomExchange} */ (round.exchange);
    requireHuolongSelection(exchange.choices, cards, exchange.choiceCount);
    this.#finishExchange(round, index, round.pendingJokers, [...exchange.required, ...cards]);
  }

  /**
   * @param {HuolongRound} round 本局状态。
   * @param {number} index 栽王座位。
   * @param {string[]} jokers 栽进底牌的王。
   * @param {string[]} taken 取走的庄家原扣底牌。
   */
  #finishExchange(round, index, jokers, taken) {
    const takenIds = new Set(taken);
    const planted = new Set(jokers);
    round.bottom = [...round.bottom.filter((cardId) => !takenIds.has(cardId)), ...jokers];
    round.originalBottom = round.originalBottom.filter((cardId) => !takenIds.has(cardId));
    round.hands[index] = [...round.hands[index].filter((cardId) => !planted.has(cardId)), ...taken];
    round.exchange = null;
    round.pendingJokers = [];
    this.#advancePlanting(round, index);
  }

  /**
   * @param {HuolongRound} round 本局状态。
   * @param {number} index 刚完成扣底或栽王的座位。
   */
  #advancePlanting(round, index) {
    const next = nextSeat(index);
    if (next === round.dealerIndex) {
      this.#startPlaying(round);
    } else {
      round.currentIndex = next;
      this.#phase = HuolongPhase.PlantingJokers;
    }
  }

  /** @param {HuolongRound} round 本局状态。 */
  #startPlaying(round) {
    const trump = this.#trump(round);
    round.initialTrumpCounts = round.hands.map((hand) =>
      hand.filter((cardId) => getHuolongSuit(cardId, trump) === HUOLONG_TRUMP_SUIT).length);
    round.currentIndex = round.dealerIndex;
    round.leaderIndex = round.dealerIndex;
    this.#phase = HuolongPhase.Playing;
  }

  /**
   * @param {HuolongRound} round 本局状态。
   * @param {number} index 出牌座位。
   * @param {string[]} cards 出牌。
   */
  #applyPlay(round, index, cards) {
    const trump = this.#trump(round);
    requireHuolongPlay(round.hands[index], cards, round.trick, trump);
    const selected = new Set(cards);
    round.hands[index] = round.hands[index].filter((cardId) => !selected.has(cardId));
    round.trick.push({ playerId: this.#runtime.playerIds[index], cardIds: cards });
    if (round.trick.length < HUOLONG_PLAYER_COUNT) {
      round.currentIndex = nextSeat(index);
      return;
    }
    const trick = resolveHuolongTrick(round.trick, trump);
    const winnerIndex = this.#runtime.resolvePlayerIndex(trick.winnerId);
    round.scores[winnerIndex] += trick.points;
    round.completedTricks.push(trick);
    round.trick = [];
    round.leaderIndex = winnerIndex;
    round.currentIndex = winnerIndex;
    if (!round.hands[winnerIndex].length) this.#finishRound(round, winnerIndex, trick);
  }

  /**
   * @param {HuolongRound} round 本局状态。
   * @param {number} collectorIndex 收走底牌的玩家。
   * @param {HuolongTrick} finalTrick 最后一墩。
   */
  #finishRound(round, collectorIndex, finalTrick) {
    const dealerIndex = /** @type {number} */ (round.dealerIndex);
    const dealerTeam = teamOf(dealerIndex);
    const bottomPoints = countHuolongPoints(round.bottom);
    round.scores[collectorIndex] += bottomPoints;
    round.bottomCollectorIndex = collectorIndex;
    const teams = this.#teamScores(round);
    const before = [...this.#levels];
    const winningPlay = /** @type {HuolongPlay} */ (finalTrick.plays.find((play) => play.playerId === finalTrick.winnerId));
    const { winningTeamIndex: winningTeam, levelsAfter, levelsGained, downgraded } = settleHuolongRound({
      levels: before, teamScores: teams, dealerTeamIndex: dealerTeam, collectorTeamIndex: teamOf(collectorIndex),
      targetScore: this.#rules.deckCount * HUOLONG_TARGET_PER_DECK, trumpRank: round.trumpRank,
      winningCardId: winningPlay.cardIds[0], bottom: round.bottom, allowDowngrade: this.#rules.allowDowngrade,
    });
    this.#levels = levelsAfter;
    const gameOver = levelsAfter[winningTeam] === HUOLONG_FINAL_LEVEL;
    const nextDealerTeam = downgraded ? dealerTeam : winningTeam;
    const previousDealer = this.#lastDealers[nextDealerTeam];
    this.#nextDealer = gameOver ? null : previousDealer === null
      ? nextSeat(dealerIndex)
      : (previousDealer + HUOLONG_TEAM_COUNT) % HUOLONG_PLAYER_COUNT;
    this.#winningTeam = gameOver ? winningTeam : null;
    this.#lastRound = {
      roundNumber: this.#roundNumber, winningTeamIndex: winningTeam, winnerIds: this.#teamPlayers(winningTeam),
      dealerTeamIndex: dealerTeam, bottomCollectorId: this.#runtime.playerIds[collectorIndex], bottomPoints,
      teamScores: teams, levelsBefore: before, levelsAfter: [...this.#levels],
      levelsGained, downgraded, nextDealerId: this.#playerId(this.#nextDealer),
    };
    round.currentIndex = null;
    round.leaderIndex = null;
    this.#phase = gameOver ? HuolongPhase.GameOver : HuolongPhase.RoundEnded;
  }

  /** @param {number|null|undefined} index 座位索引，缺席时返回 null。 */
  #playerId(index) {
    return index == null ? null : this.#runtime.playerIds[index];
  }

  /** @param {number} teamIndex 队伍索引。 */
  #teamPlayers(teamIndex) {
    return this.#runtime.playerIds.filter((_, index) => teamOf(index) === teamIndex);
  }

  /** @param {HuolongRound|null} round 本局状态，未开局时没有得分。 */
  #teamScores(round) {
    return this.#levels.map((_, team) =>
      (round?.scores[team] ?? 0) + (round?.scores[team + HUOLONG_TEAM_COUNT] ?? 0)
    );
  }

  /**
   * @param {HuolongRound|null} round 本局状态。
   * @param {number} index 玩家视角。
   * @returns {HuolongPlayerView} 隔离手牌和操作候选。
   */
  #createPrivateView(round, index) {
    const hand = [...(round?.hands[index] ?? [])];
    const trump = round ? this.#trump(round) : null;
    const exchange = round?.currentIndex === index ? round.exchange : null;
    const bottom = round && (round.bottomVisible || round.dealerIndex === index || round.bottomCollectorIndex === index)
      ? [...round.bottom] : [];
    return {
      playerId: this.#runtime.playerIds[index], hand,
      trumpCount: trump ? hand.filter((cardId) => getHuolongSuit(cardId, trump) === HUOLONG_TRUMP_SUIT).length : 0,
      initialTrumpCount: round?.initialTrumpCounts?.[index] ?? null,
      canDeclareTrump: round !== null && this.#getDeclarationCount(round, index) > 0,
      bottomCards: bottom,
      playConstraint: round && trump && this.#phase === HuolongPhase.Playing && round.currentIndex === index
        ? getHuolongPlayConstraint(hand, round.trick, trump) : null,
      bottomExchange: exchange ? {
        required: [...exchange.required], choices: [...exchange.choices], choiceCount: exchange.choiceCount,
      } : null,
    };
  }

  /**
   * @param {number|null} index 读取座位，null 表示旁观。
   * @returns {HuolongState} 公开和私有看牌信息。
   */
  #createState(index) {
    const round = this.#round;
    const teamScores = this.#teamScores(round);
    const result = this.#lastRound;
    /** @param {HuolongPlay} play 要复制的公开出牌。 */
    const copyPlay = (play) => ({ ...play, cardIds: [...play.cardIds] });
    return {
      phase: this.#phase, rules: { ...this.#rules }, isReplay: this.isReplay, isReplayFinished: this.isReplayFinished,
      actionCount: this.#runtime.actionCount, roundNumber: this.#roundNumber, dealNumber: this.#dealNumber,
      drawRemaining: round ? round.stock.length - round.drawnCount : 0,
      bottomSize: this.#rules.deckCount * HUOLONG_BOTTOM_PER_DECK,
      targetScore: this.#rules.deckCount * HUOLONG_TARGET_PER_DECK,
      dealerId: this.#playerId(round?.dealerIndex), trumpSuit: round?.trumpSuit ?? null, trumpRank: round?.trumpRank ?? null,
      declaration: round?.declaration ? { ...round.declaration } : null,
      pendingDeclaration: round?.pendingDeclaration ? { ...round.pendingDeclaration } : null,
      leaderId: this.#playerId(round?.leaderIndex), currentPlayerId: this.#playerId(round?.currentIndex),
      dealtBottomCards: [...(round?.dealtBottom ?? [])],
      bottomCards: round?.bottomVisible ? [...round.bottom] : [], bottomVisible: round?.bottomVisible ?? false,
      pendingJokers: [...(round?.pendingJokers ?? [])],
      teams: this.#levels.map((level, teamIndex) => ({
        teamIndex, level, score: teamScores[teamIndex], playerIds: this.#teamPlayers(teamIndex),
      })),
      players: this.#runtime.playerIds.map((playerId, seat) => ({
        playerId, teamIndex: teamOf(seat), handSize: round?.hands[seat].length ?? 0, score: round?.scores[seat] ?? 0,
      })),
      self: index === null ? null : this.#createPrivateView(round, index),
      currentTrick: round?.trick.map(copyPlay) ?? [],
      completedTricks: round?.completedTricks.map((trick) => ({ ...trick, plays: trick.plays.map(copyPlay) })) ?? [],
      lastRound: result ? {
        ...result, winnerIds: [...result.winnerIds], teamScores: [...result.teamScores],
        levelsBefore: [...result.levelsBefore], levelsAfter: [...result.levelsAfter],
      } : null,
      winningTeamIndex: this.#winningTeam,
    };
  }
}
