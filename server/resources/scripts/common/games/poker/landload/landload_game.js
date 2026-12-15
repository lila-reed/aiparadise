import { dealPokerHands, getPokerRandomIndex } from "../poker_cards.js";
import { PokerGameRuntime, requirePokerPhase } from "../poker_game_runtime.js";
import { LandloadGameInput } from "./landload_game_input.js";
import { LandloadGameOutput } from "./landload_game_output.js";
import {
  beatsLandloadCombination,
  classifyLandloadCards,
  getLandloadLegalMoves,
  LANDLOAD_HAND_SIZE,
  LANDLOAD_MAX_BID,
  LANDLOAD_PASS_BID,
  LANDLOAD_PLAYER_COUNT,
  LandloadCombinationType,
  LandloadPhase,
  LandloadRole,
  LandloadSpring,
} from "./landload_rules.js";

const DEFAULT_PLAYER_IDS = Object.freeze(["player1", "player2", "player3"]);
const SINGLE_ROUND_REPLAY_VERSION = 1;
const MULTI_ROUND_REPLAY_VERSION = 2;
const DOUBLE_MULTIPLIER = 2;
const BID_OPTIONS = Object.freeze(Array.from({ length: LANDLOAD_MAX_BID + 1 }, (_, score) => score));
const ACTION = Object.freeze({ Deal: "deal", NextRound: "nextRound", Bid: "bid", Play: "play" });

/** @typedef {import("../../shared/subscription.js").Subscription} Subscription */
/** @typedef {import("./landload_rules.js").LandloadCombination} LandloadCombination */
/** @typedef {import("./landload_rules.js").LandloadMove} LandloadMove */
/** @typedef {(typeof LandloadPhase)[keyof typeof LandloadPhase]} LandloadPhaseValue */
/** @typedef {(typeof LandloadRole)[keyof typeof LandloadRole]} LandloadRoleValue */
/** @typedef {(typeof LandloadSpring)[keyof typeof LandloadSpring]} LandloadSpringValue */

/**
 * @typedef {object} LandloadBid
 * @property {string} playerId 叫分者。
 * @property {number} score 叫分，0 表示不叫。
 */

/**
 * @typedef {object} LandloadPlay
 * @property {string} playerId 操作玩家。
 * @property {string[]} cardIds 打出的牌，过牌时为空。
 * @property {LandloadCombination|null} combination 出牌的牌型，过牌时为 null。
 */

/**
 * @typedef {object} LandloadPlayerState
 * @property {string} playerId 玩家标识。
 * @property {LandloadRoleValue|null} role 确定地主后的阵营。
 * @property {number} handSize 剩余手牌张数。
 * @property {number} score 已结算的累计积分。
 */

/**
 * @typedef {object} LandloadPrivateState
 * @property {string} playerId 当前视角的玩家标识。
 * @property {string[]} hand 当前玩家的手牌。
 * @property {number[]} legalBids 当前可以提交的叫分。
 * @property {LandloadMove[]} legalPlays 当前可出的点数组合。
 * @property {boolean} canPass 是否可以过牌。
 */

/**
 * @typedef {object} LandloadScore
 * @property {string} playerId 此项得分对应的玩家。
 * @property {number} delta 本局积分增减。
 */

/**
 * @typedef {object} LandloadResult
 * @property {LandloadRoleValue} winningRole 获胜阵营。
 * @property {string[]} winnerIds 获胜阵营的玩家标识。
 * @property {string} finisherId 最先出完牌的玩家。
 * @property {LandloadSpringValue|null} spring 春天或反春天。
 * @property {LandloadScore[]} scores 各座位的积分结算。
 */

/**
 * @typedef {object} LandloadState
 * @property {LandloadPhaseValue} phase 当前阶段。
 * @property {boolean} isReplay 是否正在回放。
 * @property {boolean} isReplayFinished 是否已读完回放记录。
 * @property {number} roundNumber 当前局数，重发时保持不变。
 * @property {number} dealNumber 已经发牌的次数。
 * @property {number} actionCount 已应用的操作数。
 * @property {string|null} currentPlayerId 当前叫分或出牌的玩家。
 * @property {string|null} landlordId 地主玩家标识。
 * @property {string[]} bottomCards 确定地主后公开的底牌。
 * @property {LandloadBid[]} bids 当前这次发牌的叫分记录。
 * @property {number} highestBid 当前最高叫分，确定地主后即为底分。
 * @property {number} multiplier 炸弹、王炸和春天造成的累计倍数。
 * @property {LandloadPlayerState[]} players 按行牌顺序排列的公开玩家信息。
 * @property {LandloadPrivateState|null} self 当前座位的私有信息，旁观时为 null。
 * @property {LandloadPlay|null} currentPlay 当前跟牌需要压过的一手牌，自由首引时为 null。
 * @property {LandloadPlay[]} playHistory 本次发牌以来已经接受的出牌和过牌。
 * @property {LandloadResult|null} result 当前一局结束时的结算。
 */

/** @typedef {{type: typeof ACTION.Deal, deck: string[]}} LandloadDealAction 首次发牌或重发。 */
/** @typedef {{type: typeof ACTION.NextRound, deck: string[]}} LandloadNextRoundAction 下一局的发牌。 */
/** @typedef {{type: typeof ACTION.Bid} & LandloadBid} LandloadBidAction 叫分操作。 */
/** @typedef {{type: typeof ACTION.Play, playerId: string, cardIds: string[]}} LandloadPlayAction 出牌或过牌。 */
/** @typedef {LandloadDealAction|LandloadNextRoundAction|LandloadBidAction|LandloadPlayAction} LandloadAction */

/**
 * @typedef {object} LandloadReplayDataset
 * @property {number} version 格式版本。
 * @property {string[]} playerIds 按行牌顺序排列的玩家。
 * @property {number} firstBidderIndex 第一次发牌后的先叫座位索引。
 * @property {LandloadAction[]} actions 已接受的操作。
 */

/**
 * 复制并检查回放操作的字段类型，操作是否合法由对局规则判断。
 * @param {LandloadAction} action 回放操作。
 * @returns {LandloadAction} 独立操作副本。
 */
function copyAction(action) {
  if ((action?.type === ACTION.Deal || action?.type === ACTION.NextRound) && Array.isArray(action.deck)) {
    return { type: action.type, deck: [...action.deck] };
  }
  if (action?.type === ACTION.Bid && typeof action.playerId === "string" && Number.isInteger(action.score)) {
    return { type: action.type, playerId: action.playerId, score: action.score };
  }
  if (action?.type === ACTION.Play && typeof action.playerId === "string" && Array.isArray(action.cardIds)) {
    return { type: action.type, playerId: action.playerId, cardIds: [...action.cardIds] };
  }
  throw new TypeError("无效的斗地主回放操作。");
}

/** @param {LandloadPlay} play 要复制给界面的牌桌操作。 */
function copyPlay(play) {
  return {
    ...play,
    cardIds: [...play.cardIds],
    combination: play.combination === null ? null : { ...play.combination },
  };
}

/** 三人斗地主的纯逻辑入口。 */
export class LandloadGame {
  /** @type {PokerGameRuntime<LandloadAction>} 共用的座位、洗牌和回放管理。 */
  #runtime;
  /** 首次发牌后第一个叫分的座位。 */
  #firstBidderIndex;
  /** @type {LandloadPhaseValue} 游戏当前阶段。 */
  #phase = LandloadPhase.Ready;
  /** 发牌次数，用于重发时顺延先叫座位。 */
  #dealNumber = 0;
  /** 当前局数，重发底牌时不变。 */
  #roundNumber = 0;
  /** @type {number[]} 按座位排列的累计积分。 */
  #scores;
  /** @type {string[][]} 各座位的剩余手牌。 */
  #hands;
  /** @type {string[]} 地主确认后才公开的底牌。 */
  #bottomCards = [];
  /** @type {LandloadBid[]} 当前发牌的叫分历史。 */
  #bids = [];
  /** @type {LandloadBid|null} 当前最高叫分记录。 */
  #highestBid = null;
  /** @type {number|null} 当前叫分或出牌座位。 */
  #currentPlayerIndex = null;
  /** @type {number|null} 地主座位。 */
  #landlordIndex = null;
  /** @type {LandloadPlay|null} 当前跟牌的目标。 */
  #currentPlay = null;
  /** @type {LandloadPlay[]} 本轮出牌和过牌历史。 */
  #playHistory = [];
  /** 当前牌权下连续过牌的人数。 */
  #consecutivePasses = 0;
  /** 炸弹、王炸及春天的累计倍数。 */
  #multiplier = 1;
  /** @type {LandloadResult|null} 本局积分结算。 */
  #result = null;

  /**
   * @param {object} [options] 对局配置。
   * @param {readonly string[]} [options.playerIds] 按叫分和行牌顺序排列的三个不同玩家标识。
   * @param {string|number} [options.firstBidder] 首叫玩家或座位索引，省略时随机选座。
   * @param {() => number} [options.random] 洗牌随机源，返回 [0, 1) 内数值。
   */
  constructor({ playerIds = DEFAULT_PLAYER_IDS, firstBidder, random = Math.random } = {}) {
    this.#runtime = new PokerGameRuntime(playerIds, LANDLOAD_PLAYER_COUNT, random, (action) => {
      this.#applyAction(action);
    });
    this.#firstBidderIndex = firstBidder === undefined
      ? getPokerRandomIndex(LANDLOAD_PLAYER_COUNT, random)
      : this.#runtime.resolvePlayerIndex(firstBidder);
    this.#hands = this.#runtime.playerIds.map(() => []);
    this.#scores = this.#runtime.playerIds.map(() => 0);
  }

  /** @returns {boolean} 当前实例是否由回放数据驱动。 */
  get isReplay() {
    return this.#runtime.isReplay;
  }

  /** @returns {boolean} 当前实例是否已经读完回放记录。 */
  get isReplayFinished() {
    return this.#runtime.isReplayFinished;
  }

  /**
   * @param {LandloadGameInput} input 玩家或旁观者的读取接口。
   * @param {string|number|null} [targetPlayer] 玩家标识或座位索引，省略时为旁观。
   * @returns {Subscription} 解除绑定的句柄。
   */
  registerInput(input, targetPlayer = null) {
    if (!(input instanceof LandloadGameInput)) {
      throw new TypeError("必须提供 LandloadGameInput。");
    }
    const playerIndex = this.#runtime.resolveViewIndex(targetPlayer);
    return input._attach(() => this.getState(playerIndex));
  }

  /**
   * @param {LandloadGameOutput} output 决策提交接口。
   * @param {string|number} targetPlayer 玩家标识或座位索引。
   * @returns {Subscription} 解除绑定的句柄。
   */
  registerOutput(output, targetPlayer) {
    this.#runtime.requireLive();
    if (!(output instanceof LandloadGameOutput)) {
      throw new TypeError("必须提供 LandloadGameOutput。");
    }
    const playerId = this.#runtime.playerIds[this.#runtime.resolvePlayerIndex(targetPlayer)];
    return output._attach({
      submitBid: (score) => this.submitBid(playerId, score),
      playCards: (cardIds) => this.playCards(playerId, cardIds),
    });
  }

  /**
   * @param {string|number|null} [targetPlayer] 玩家标识或座位索引，省略时为旁观。
   * @returns {LandloadState} 独立的状态快照。
   */
  getState(targetPlayer = null) {
    const networkState = this.#runtime.getNetworkState(targetPlayer);
    return networkState ? /** @type {LandloadState} */ (networkState)
      : this.#createState(this.#runtime.resolveViewIndex(targetPlayer));
  }

  /** @param {LandloadState} state 服务器发送的座位快照。 */
  applyNetworkState(state) {
    this.#runtime.applyNetworkState(state);
  }

  /** 洗牌并开始第一次叫分。 */
  start() {
    this.#runtime.requireLive();
    requirePokerPhase(this.#phase, LandloadPhase.Ready);
    this.#runtime.deal(true, (deck) => ({ type: ACTION.Deal, deck }));
  }

  /** 在三个玩家都不叫分后重新发牌。 */
  redeal() {
    this.#runtime.requireLive();
    requirePokerPhase(this.#phase, LandloadPhase.Redeal);
    this.#runtime.deal(true, (deck) => ({ type: ACTION.Deal, deck }));
  }

  /** 在一局结算后继续下一局，并保留各座位累计积分。 */
  startNextRound() {
    this.#runtime.requireLive();
    requirePokerPhase(this.#phase, LandloadPhase.GameOver);
    this.#runtime.deal(true, (deck) => ({ type: ACTION.NextRound, deck }));
  }

  /**
   * @param {string|number} targetPlayer 叫分玩家或座位索引。
   * @param {number} score 叫 1 至 3 分，0 表示不叫。
   */
  submitBid(targetPlayer, score) {
    this.#runtime.requireLive();
    const playerId = this.#runtime.playerIds[this.#runtime.resolvePlayerIndex(targetPlayer)];
    this.#runtime.commit({ type: ACTION.Bid, playerId, score });
  }

  /**
   * @param {string|number} targetPlayer 出牌玩家或座位索引。
   * @param {string[]} cardIds 本次出牌的牌标识，空数组表示过牌。
   */
  playCards(targetPlayer, cardIds) {
    this.#runtime.requireLive();
    if (!Array.isArray(cardIds)) {
      throw new TypeError("出牌必须是牌标识数组。");
    }
    const playerId = this.#runtime.playerIds[this.#runtime.resolvePlayerIndex(targetPlayer)];
    this.#runtime.commit({ type: ACTION.Play, playerId, cardIds: [...cardIds] });
  }

  /** @returns {LandloadReplayDataset} 可序列化的完整或部分对局记录，含私有发牌数据。 */
  exportReplayDataset() {
    const actions = this.#runtime.exportActions(copyAction);
    return {
      version: actions.some((action) => action.type === ACTION.NextRound)
        ? MULTI_ROUND_REPLAY_VERSION : SINGLE_ROUND_REPLAY_VERSION,
      playerIds: [...this.#runtime.playerIds],
      firstBidderIndex: this.#firstBidderIndex,
      actions,
    };
  }

  /**
   * @param {LandloadReplayDataset} dataset 已导出的回放文件内容。
   * @returns {LandloadGame} 可按操作推进的回放实例。
   */
  static createReplay(dataset) {
    const version = dataset?.version;
    if ((version !== SINGLE_ROUND_REPLAY_VERSION && version !== MULTI_ROUND_REPLAY_VERSION)
      || !Array.isArray(dataset.actions)
      || !Array.isArray(dataset.playerIds) || !Number.isInteger(dataset.firstBidderIndex)) {
      throw new TypeError("无效的斗地主回放数据或版本。");
    }
    const game = new LandloadGame({ playerIds: dataset.playerIds, firstBidder: dataset.firstBidderIndex });
    game.#runtime.loadReplay(dataset.actions, (action) => {
      if (version === SINGLE_ROUND_REPLAY_VERSION && action?.type === ACTION.NextRound) {
        throw new TypeError("单局斗地主回放不能追加下一局。");
      }
      return copyAction(action);
    });
    return game;
  }

  /** @returns {boolean} 是否应用了一条回放操作。 */
  advanceReplay() {
    return this.#runtime.advanceReplay();
  }

  /** @param {LandloadAction} action 实时和回放共用的操作。 */
  #applyAction(action) {
    if (action.type === ACTION.Deal) {
      if (this.#phase !== LandloadPhase.Ready && this.#phase !== LandloadPhase.Redeal) {
        throw new Error("只能在开局或无人叫分后发牌。");
      }
      this.#applyDeal(action.deck);
      return;
    }
    if (action.type === ACTION.NextRound) {
      requirePokerPhase(this.#phase, LandloadPhase.GameOver);
      this.#applyDeal(action.deck);
      return;
    }
    const playerIndex = this.#runtime.resolvePlayerIndex(action.playerId);
    if (playerIndex !== this.#currentPlayerIndex) {
      throw new Error("尚未轮到该玩家操作。");
    }
    if (action.type === ACTION.Bid) {
      this.#applyBid(playerIndex, action);
    } else {
      this.#applyPlay(playerIndex, action.cardIds);
    }
  }

  /** @param {string[]} deck 要按序发放的洗牌结果。 */
  #applyDeal(deck) {
    const { hands, remainingCards } = dealPokerHands(deck, LANDLOAD_PLAYER_COUNT, LANDLOAD_HAND_SIZE, true);
    if (this.#phase !== LandloadPhase.Redeal) {
      this.#roundNumber += 1;
    }
    this.#hands = hands;
    this.#bottomCards = remainingCards;
    this.#bids = [];
    this.#highestBid = null;
    this.#landlordIndex = null;
    this.#currentPlay = null;
    this.#playHistory = [];
    this.#consecutivePasses = 0;
    this.#multiplier = 1;
    this.#result = null;
    this.#currentPlayerIndex = (this.#firstBidderIndex + this.#dealNumber) % LANDLOAD_PLAYER_COUNT;
    this.#dealNumber += 1;
    this.#phase = LandloadPhase.Bidding;
  }

  /** @returns {number[]} 能够提高当前叫分的分数，以及不叫。 */
  #getLegalBids() {
    const highestScore = this.#highestBid?.score ?? LANDLOAD_PASS_BID;
    return BID_OPTIONS.filter((score) => score === LANDLOAD_PASS_BID || score > highestScore);
  }

  /**
   * @param {number} playerIndex 叫分座位。
   * @param {LandloadBid} bid 当前叫分记录。
   */
  #applyBid(playerIndex, { playerId, score }) {
    requirePokerPhase(this.#phase, LandloadPhase.Bidding);
    if (!this.#getLegalBids().includes(score)) {
      throw new RangeError("叫分必须为 0，或高于当前叫分且不超过 3。");
    }
    const bid = { playerId, score };
    this.#bids.push(bid);
    if (score !== LANDLOAD_PASS_BID) {
      this.#highestBid = bid;
    }
    if (score < LANDLOAD_MAX_BID && this.#bids.length < LANDLOAD_PLAYER_COUNT) {
      this.#currentPlayerIndex = (playerIndex + 1) % LANDLOAD_PLAYER_COUNT;
      return;
    }
    if (this.#highestBid === null) {
      this.#phase = LandloadPhase.Redeal;
      this.#currentPlayerIndex = null;
      return;
    }
    const landlordIndex = this.#runtime.resolvePlayerIndex(this.#highestBid.playerId);
    this.#landlordIndex = landlordIndex;
    this.#hands[landlordIndex].push(...this.#bottomCards);
    this.#currentPlayerIndex = landlordIndex;
    this.#phase = LandloadPhase.Playing;
  }

  /**
   * @param {number} playerIndex 出牌座位。
   * @param {string[]} cardIds 本次打出的牌，过牌时为空。
   */
  #applyPlay(playerIndex, cardIds) {
    requirePokerPhase(this.#phase, LandloadPhase.Playing);
    const playerId = this.#runtime.playerIds[playerIndex];
    const nextPlayerIndex = (playerIndex + 1) % LANDLOAD_PLAYER_COUNT;
    if (cardIds.length === 0) {
      if (this.#currentPlay === null) {
        throw new Error("自由首引时必须出牌。");
      }
      this.#playHistory.push({ playerId, cardIds, combination: null });
      this.#consecutivePasses += 1;
      if (this.#consecutivePasses === LANDLOAD_PLAYER_COUNT - 1) {
        this.#currentPlay = null;
        this.#consecutivePasses = 0;
      }
      this.#currentPlayerIndex = nextPlayerIndex;
      return;
    }

    const hand = this.#hands[playerIndex];
    const combination = classifyLandloadCards(cardIds);
    if (combination === null || cardIds.some((cardId) => !hand.includes(cardId))) {
      throw new RangeError("必须打出由当前手牌组成的合法牌型。");
    }
    const incumbent = this.#currentPlay?.combination;
    if (incumbent && !beatsLandloadCombination(combination, incumbent)) {
      throw new RangeError("所选牌型无法压过前一手。");
    }

    this.#currentPlay = { playerId, cardIds, combination };
    this.#playHistory.push(this.#currentPlay);
    this.#consecutivePasses = 0;
    const playedCards = new Set(cardIds);
    this.#hands[playerIndex] = hand.filter((cardId) => !playedCards.has(cardId));
    if (combination.type === LandloadCombinationType.Bomb || combination.type === LandloadCombinationType.Rocket) {
      this.#multiplier *= DOUBLE_MULTIPLIER;
    }
    if (this.#hands[playerIndex].length === 0) {
      this.#finishGame(playerIndex);
    } else {
      this.#currentPlayerIndex = nextPlayerIndex;
    }
  }

  /** @param {number} finisherIndex 最先出完牌的座位。 */
  #finishGame(finisherIndex) {
    const players = this.#runtime.playerIds;
    const landlordId = players[/** @type {number} */ (this.#landlordIndex)];
    const finisherId = players[finisherIndex];
    const landlordWon = finisherId === landlordId;
    const plays = this.#playHistory.filter((play) => play.combination !== null);
    const landlordPlays = plays.filter((play) => play.playerId === landlordId).length;
    /** @type {LandloadSpringValue|null} */
    let spring = null;
    if (landlordWon && landlordPlays === plays.length) {
      spring = LandloadSpring.Spring;
    } else if (!landlordWon && landlordPlays === 1) {
      spring = LandloadSpring.ReverseSpring;
    }
    if (spring !== null) {
      this.#multiplier *= DOUBLE_MULTIPLIER;
    }
    const baseScore = /** @type {LandloadBid} */ (this.#highestBid).score;
    const farmerDelta = baseScore * this.#multiplier * (landlordWon ? -1 : 1);
    const scores = players.map((playerId) => ({
      playerId,
      delta: playerId === landlordId ? -farmerDelta * (LANDLOAD_PLAYER_COUNT - 1) : farmerDelta,
    }));
    this.#scores = this.#scores.map((score, index) => score + scores[index].delta);
    this.#result = {
      winningRole: landlordWon ? LandloadRole.Landlord : LandloadRole.Farmer,
      winnerIds: landlordWon ? [landlordId] : players.filter((playerId) => playerId !== landlordId),
      finisherId,
      spring,
      scores,
    };
    this.#phase = LandloadPhase.GameOver;
    this.#currentPlayerIndex = null;
  }

  /**
   * @param {number|null} playerIndex 当前读取座位，null 表示旁观。
   * @returns {LandloadState} 与对局隔离的快照。
   */
  #createState(playerIndex) {
    const players = this.#runtime.playerIds;
    const currentIndex = this.#currentPlayerIndex;
    const landlordIndex = this.#landlordIndex;
    const result = this.#result;
    return {
      phase: this.#phase,
      isReplay: this.isReplay,
      isReplayFinished: this.isReplayFinished,
      roundNumber: this.#roundNumber,
      dealNumber: this.#dealNumber,
      actionCount: this.#runtime.actionCount,
      currentPlayerId: currentIndex === null ? null : players[currentIndex],
      landlordId: landlordIndex === null ? null : players[landlordIndex],
      bottomCards: landlordIndex === null ? [] : [...this.#bottomCards],
      bids: this.#bids.map((bid) => ({ ...bid })),
      highestBid: this.#highestBid?.score ?? LANDLOAD_PASS_BID,
      multiplier: this.#multiplier,
      players: players.map((playerId, index) => ({
        playerId,
        role: landlordIndex === null ? null : index === landlordIndex ? LandloadRole.Landlord : LandloadRole.Farmer,
        handSize: this.#hands[index].length,
        score: this.#scores[index],
      })),
      self: playerIndex === null ? null : this.#createPrivateState(playerIndex),
      currentPlay: this.#currentPlay === null ? null : copyPlay(this.#currentPlay),
      playHistory: this.#playHistory.map(copyPlay),
      result: result === null ? null : {
        ...result,
        winnerIds: [...result.winnerIds],
        scores: result.scores.map((score) => ({ ...score })),
      },
    };
  }

  /**
   * @param {number} playerIndex 当前读取座位。
   * @returns {LandloadPrivateState} 独立的玩家手牌和可用操作。
   */
  #createPrivateState(playerIndex) {
    const isMyTurn = this.#currentPlayerIndex === playerIndex;
    const isPlaying = isMyTurn && this.#phase === LandloadPhase.Playing;
    const hand = [...this.#hands[playerIndex]];
    return {
      playerId: this.#runtime.playerIds[playerIndex],
      hand,
      legalBids: isMyTurn && this.#phase === LandloadPhase.Bidding ? this.#getLegalBids() : [],
      legalPlays: isPlaying ? getLandloadLegalMoves(hand, this.#currentPlay?.combination ?? null) : [],
      canPass: isPlaying && this.#currentPlay !== null,
    };
  }
}
