import { dealPokerHands } from "../poker_cards.js";
import { PokerGameRuntime, requirePokerPhase } from "../poker_game_runtime.js";
import { HeartsGameInput } from "./hearts_game_input.js";
import { HeartsGameOutput } from "./hearts_game_output.js";
import {
  getLegalCards,
  getOpeningPlayerIndex,
  HEARTS_DEFAULT_SCORE_LIMIT,
  HEARTS_PASS_COUNT,
  HEARTS_PLAYER_COUNT,
  HEARTS_TRICKS_PER_ROUND,
  HeartsPassDirection,
  HeartsPhase,
  isHeart,
  resolveTrick,
  scoreRound,
} from "./hearts_rules.js";

const DEFAULT_PLAYER_IDS = Object.freeze(["player1", "player2", "player3", "player4"]);
const PASS_DIRECTIONS = Object.values(HeartsPassDirection);
const PASS_OFFSETS = Object.freeze({
  [HeartsPassDirection.Left]: 1,
  [HeartsPassDirection.Right]: -1,
  [HeartsPassDirection.Across]: HEARTS_PLAYER_COUNT / 2,
});
const REPLAY_VERSION = 1;

const ACTION = Object.freeze({ Deal: "deal", Pass: "pass", Play: "play" });

/** @typedef {import("./hearts_rules.js").HeartsPlay} HeartsPlay */
/** @typedef {import("./hearts_rules.js").HeartsTrick} HeartsTrick */
/** @typedef {(typeof HeartsPhase)[keyof typeof HeartsPhase]} HeartsPhaseValue */
/** @typedef {(typeof HeartsPassDirection)[keyof typeof HeartsPassDirection]} HeartsPassDirectionValue */

/**
 * @typedef {object} HeartsPlayerState
 * @property {string} playerId 玩家标识。
 * @property {number} score 已结算的总分。
 * @property {number} handSize 余下的手牌张数。
 * @property {number} capturedPoints 本轮已吃到的原始罚分。
 * @property {boolean} hasPassed 本轮是否已提交换牌。
 */

/**
 * @typedef {object} HeartsPrivateState
 * @property {string} playerId 当前视角的玩家标识。
 * @property {string[]} hand 这名玩家当前的手牌。
 * @property {boolean} canPass 这名玩家现在是否可以提交换牌。
 * @property {string[]} passedCards 这名玩家本轮选中的换牌。
 * @property {string[]} receivedCards 交换完成后收到的牌。
 * @property {string[]} legalCards 这名玩家现在可以打出的牌。
 */

/**
 * @typedef {object} HeartsRoundScore
 * @property {string} playerId 玩家标识。
 * @property {number} capturedPoints 本轮实际吃到的罚分。
 * @property {number} addedPoints 考虑射月后本轮应加分数。
 * @property {number} totalScore 加分后的总分。
 */

/**
 * @typedef {object} HeartsRoundResult
 * @property {number} roundNumber 从 1 开始的轮次。
 * @property {string|null} moonPlayerId 射月的玩家标识。
 * @property {HeartsRoundScore[]} scores 按座位顺序的结算结果。
 */

/**
 * @typedef {object} HeartsState
 * @property {HeartsPhaseValue} phase 当前阶段。
 * @property {boolean} isReplay 是否处于回放模式。
 * @property {boolean} isReplayFinished 是否已读完回放记录。
 * @property {number} scoreLimit 终局分数。
 * @property {number} actionCount 已应用的操作数。
 * @property {number} roundNumber 当前轮次，开局前为 0。
 * @property {HeartsPassDirectionValue|null} passDirection 当前轮次对应的换牌方向。
 * @property {string|null} currentPlayerId 当前轮到出牌的玩家。
 * @property {boolean} heartsBroken 当前轮次是否已打出红桃。
 * @property {HeartsPlayerState[]} players 按座位顺序的公开玩家信息。
 * @property {HeartsPrivateState|null} self 当前视角的私有信息，旁观时为 null。
 * @property {HeartsPlay[]} currentTrick 尚未结束的当前墩。
 * @property {HeartsTrick[]} completedTricks 本轮已结束的墩。
 * @property {HeartsRoundResult|null} lastRound 最近一次完成的轮次结算。
 * @property {string[]} winnerIds 终局时最低分的玩家标识。
 */

/**
 * @typedef {object} HeartsRound
 * @property {number} number 当前轮次。
 * @property {HeartsPassDirectionValue} passDirection 本轮换牌方向。
 * @property {string[][]} hands 按座位存放的余牌。
 * @property {(string[]|null)[]} passes 各座位提交的待交换牌，null 表示尚未提交。
 * @property {number[]} capturedPoints 各座位实际吃到的罚分。
 * @property {number|null} currentPlayerIndex 当前出牌者的座位索引。
 * @property {boolean} heartsBroken 本轮是否已打出红桃。
 * @property {HeartsPlay[]} currentTrick 尚未完成的一墩。
 * @property {HeartsTrick[]} completedTricks 本轮已完成的墩。
 */

/**
 * @typedef {object} HeartsReplayDeal
 * @property {typeof ACTION.Deal} type 发牌操作。
 * @property {string[]} deck 当轮洗完后的牌组。
 */

/**
 * @typedef {object} HeartsReplayPass
 * @property {typeof ACTION.Pass} type 换牌操作。
 * @property {string} playerId 提交换牌的玩家。
 * @property {string[]} cardIds 该玩家交出的三张牌。
 */

/**
 * @typedef {object} HeartsReplayPlay
 * @property {typeof ACTION.Play} type 出牌操作。
 * @property {string} playerId 出牌玩家。
 * @property {string} cardId 打出的牌。
 */

/** @typedef {HeartsReplayDeal|HeartsReplayPass|HeartsReplayPlay} HeartsAction */

/**
 * @typedef {object} HeartsReplayDataset
 * @property {number} version 回放数据格式版本。
 * @property {string[]} playerIds 按顺时针顺序排列的座位。
 * @property {number} scoreLimit 当局的终局分数。
 * @property {HeartsAction[]} actions 按接受顺序记录的发牌、换牌和出牌。
 */

/**
 * 复制一条回放记录并检查序列化字段类型。
 * @param {HeartsAction} action 待复制的操作。
 * @returns {HeartsAction} 与源数据隔离的操作。
 */
function copyAction(action) {
  switch (action?.type) {
    case ACTION.Deal:
      if (Array.isArray(action.deck)) {
        return { type: action.type, deck: [...action.deck] };
      }
      break;
    case ACTION.Pass:
      if (typeof action.playerId === "string" && Array.isArray(action.cardIds)) {
        return { type: action.type, playerId: action.playerId, cardIds: [...action.cardIds] };
      }
      break;
    case ACTION.Play:
      if (typeof action.playerId === "string" && typeof action.cardId === "string") {
        return { type: action.type, playerId: action.playerId, cardId: action.cardId };
      }
      break;
  }
  throw new TypeError("无效的红心大战回放操作。");
}

/** 四人红心大战的纯逻辑入口。每次调用最多提交一个操作。 */
export class HeartsGame {
  /** @type {PokerGameRuntime<HeartsAction>} 共用的座位、洗牌与回放管理。 */
  #runtime;
  /** @type {number[]} 各座位的累计分数。 */
  #scores;
  /** @type {number} 终局分数。 */
  #scoreLimit;
  /** @type {HeartsPhaseValue} 对局阶段。 */
  #phase = HeartsPhase.Ready;
  /** @type {HeartsRound|null} 当前轮次的内部状态。 */
  #round = null;
  /** @type {HeartsRoundResult|null} 最近一次轮次结算。 */
  #lastRound = null;

  /**
   * @param {object} [options] 对局配置。
   * @param {readonly string[]} [options.playerIds] 按顺时针排列的四个不重复的玩家标识。
   * @param {number} [options.scoreLimit] 有人达到此总分时结束对局。
   * @param {() => number} [options.random] 洗牌随机源，返回 [0, 1) 内数值。
   */
  constructor({ playerIds = DEFAULT_PLAYER_IDS, scoreLimit = HEARTS_DEFAULT_SCORE_LIMIT, random = Math.random } = {}) {
    this.#runtime = new PokerGameRuntime(playerIds, HEARTS_PLAYER_COUNT, random, (action) => this.#applyAction(action));
    if (!Number.isSafeInteger(scoreLimit) || scoreLimit <= 0) {
      throw new RangeError("终局分数必须是正整数。");
    }
    this.#scoreLimit = scoreLimit;
    this.#scores = this.#playerIds.map(() => 0);
  }

  /** @returns {readonly string[]} 按顺时针顺序排列的座位。 */
  get #playerIds() {
    return this.#runtime.playerIds;
  }

  /** @returns {boolean} 当前实例是否从回放数据驱动。 */
  get isReplay() {
    return this.#runtime.isReplay;
  }

  /** @returns {boolean} 回放模式是否已经读完记录。 */
  get isReplayFinished() {
    return this.#runtime.isReplayFinished;
  }

  /**
   * 为玩家或旁观者注册一个状态读取对象。
   * @param {HeartsGameInput} input 状态读取对象。
   * @param {string|number|null} [targetPlayer] 玩家标识或从 0 开始的座位索引。省略时为旁观。
   * @returns {import("../../shared/subscription.js").Subscription} 解除绑定的句柄。
   */
  registerInput(input, targetPlayer = null) {
    if (!(input instanceof HeartsGameInput)) {
      throw new TypeError("必须提供 HeartsGameInput。");
    }
    const playerIndex = this.#runtime.resolveViewIndex(targetPlayer);
    return input._attach(() => this.getState(playerIndex));
  }

  /**
   * 为指定座位注册一个决策提交对象。
   * @param {HeartsGameOutput} output 决策提交对象。
   * @param {string|number} targetPlayer 玩家标识或从 0 开始的座位索引。
   * @returns {import("../../shared/subscription.js").Subscription} 解除绑定的句柄。
   */
  registerOutput(output, targetPlayer) {
    this.#runtime.requireLive();
    if (!(output instanceof HeartsGameOutput)) {
      throw new TypeError("必须提供 HeartsGameOutput。");
    }
    const playerId = this.#playerIds[this.#runtime.resolvePlayerIndex(targetPlayer)];
    return output._attach({
      submitPass: (cardIds) => this.submitPass(playerId, cardIds),
      playCard: (cardId) => this.playCard(playerId, cardId),
    });
  }

  /**
   * 读取公开状态或指定座位的视角，供对局管理方使用。
   * @param {string|number|null} [targetPlayer] 玩家标识或座位索引，省略时为旁观。
   * @returns {HeartsState} 与游戏运行状态隔离的快照。
   */
  getState(targetPlayer = null) {
    const networkState = this.#runtime.getNetworkState(targetPlayer);
    return networkState ? /** @type {HeartsState} */ (networkState)
      : this.#createState(this.#runtime.resolveViewIndex(targetPlayer));
  }

  /** @param {HeartsState} state 服务器发送的座位快照。 */
  applyNetworkState(state) {
    this.#runtime.applyNetworkState(state);
  }

  /** 开始实时对局并发第一轮牌。 */
  start() {
    this.#runtime.requireLive();
    requirePokerPhase(this.#phase, HeartsPhase.Ready);
    this.#runtime.deal(false, (deck) => ({ type: ACTION.Deal, deck }));
  }

  /** 在上一轮完成且对局继续时发下一轮牌。 */
  startNextRound() {
    this.#runtime.requireLive();
    requirePokerPhase(this.#phase, HeartsPhase.RoundEnded);
    this.#runtime.deal(false, (deck) => ({ type: ACTION.Deal, deck }));
  }

  /**
   * 为指定玩家提交换牌。四个座位都提交后同时交换。
   * @param {string|number} targetPlayer 玩家标识或座位索引。
   * @param {string[]} cardIds 选出的三张手牌。
   */
  submitPass(targetPlayer, cardIds) {
    this.#runtime.requireLive();
    if (!Array.isArray(cardIds) || cardIds.length !== HEARTS_PASS_COUNT) {
      throw new RangeError("必须提交三张换牌。");
    }
    const playerId = this.#playerIds[this.#runtime.resolvePlayerIndex(targetPlayer)];
    this.#runtime.commit({ type: ACTION.Pass, playerId, cardIds: [...cardIds] });
  }

  /**
   * 为轮到的玩家打出一张手牌。
   * @param {string|number} targetPlayer 玩家标识或座位索引。
   * @param {string} cardId 打出的手牌。
   */
  playCard(targetPlayer, cardId) {
    this.#runtime.requireLive();
    const playerId = this.#playerIds[this.#runtime.resolvePlayerIndex(targetPlayer)];
    this.#runtime.commit({ type: ACTION.Play, playerId, cardId });
  }

  /**
   * 导出截至当前的操作记录。牌组和换牌数据应由对局管理方保管。
   * @returns {HeartsReplayDataset} 可直接进行 JSON 序列化的独立数据。
   */
  exportReplayDataset() {
    return {
      version: REPLAY_VERSION,
      playerIds: [...this.#playerIds],
      scoreLimit: this.#scoreLimit,
      actions: this.#runtime.exportActions(copyAction),
    };
  }

  /**
   * 创建逐操作播放的对局，从首个发牌操作之前开始。
   * @param {HeartsReplayDataset} dataset 已导出的回放记录。
   * @returns {HeartsGame} 可通过 advanceReplay 推进的游戏。
   */
  static createReplay(dataset) {
    if (dataset?.version !== REPLAY_VERSION || !Array.isArray(dataset.actions)) {
      throw new TypeError("无效的红心大战回放数据或版本。");
    }
    if (!Array.isArray(dataset.playerIds) || !Number.isSafeInteger(dataset.scoreLimit)) {
      throw new TypeError("回放数据缺少有效的对局配置。");
    }
    const game = new HeartsGame({ playerIds: dataset.playerIds, scoreLimit: dataset.scoreLimit });
    game.#runtime.loadReplay(dataset.actions, copyAction);
    return game;
  }

  /**
   * 应用下一条回放记录，由对局规则验证操作。
   * @returns {boolean} 是否播放了一条记录。
   */
  advanceReplay() {
    return this.#runtime.advanceReplay();
  }

  /** @param {HeartsAction} action 实时与回放共用的操作记录。 */
  #applyAction(action) {
    switch (action.type) {
      case ACTION.Deal:
        this.#applyDeal(action.deck);
        break;
      case ACTION.Pass:
        this.#applyPass(this.#runtime.resolvePlayerIndex(action.playerId), action.cardIds);
        break;
      case ACTION.Play:
        this.#applyPlay(this.#runtime.resolvePlayerIndex(action.playerId), action.cardId);
        break;
    }
  }

  /**
   * 按顺时针顺序发牌，并根据轮次进入换牌或出牌阶段。
   * @param {string[]} deck 洗牌后的标准牌组。
   */
  #applyDeal(deck) {
    if (this.#phase !== HeartsPhase.Ready && this.#phase !== HeartsPhase.RoundEnded) {
      throw new Error("只能在开局或一轮结算后发牌。");
    }
    const number = (this.#round?.number ?? 0) + 1;
    const passDirection = PASS_DIRECTIONS[(number - 1) % PASS_DIRECTIONS.length];
    const { hands } = dealPokerHands(deck, HEARTS_PLAYER_COUNT, HEARTS_TRICKS_PER_ROUND);
    this.#round = {
      number,
      passDirection,
      hands,
      passes: this.#playerIds.map(() => null),
      capturedPoints: this.#playerIds.map(() => 0),
      currentPlayerIndex: null,
      heartsBroken: false,
      currentTrick: [],
      completedTricks: [],
    };
    if (passDirection === HeartsPassDirection.Hold) {
      this.#beginPlay(this.#round);
    } else {
      this.#phase = HeartsPhase.Passing;
    }
  }

  /**
   * 校验并收集换牌，齐备时批量更新手牌。
   * @param {number} playerIndex 提交换牌的座位索引。
   * @param {string[]} cardIds 该玩家选出的换牌。
   */
  #applyPass(playerIndex, cardIds) {
    requirePokerPhase(this.#phase, HeartsPhase.Passing);
    const round = /** @type {HeartsRound} */ (this.#round);
    const { passes } = round;
    if (passes[playerIndex] !== null) {
      throw new Error("该玩家已提交本轮换牌。");
    }
    const hand = round.hands[playerIndex];
    if (cardIds.length !== HEARTS_PASS_COUNT || new Set(cardIds).size !== HEARTS_PASS_COUNT
      || cardIds.some((cardId) => !hand.includes(cardId))) {
      throw new RangeError("换牌必须选择三张不同的现有手牌。");
    }
    passes[playerIndex] = cardIds;
    if (passes.every((pass) => pass !== null)) {
      round.hands = round.hands.map((cards, index) => [
        ...cards.filter((cardId) => !passes[index].includes(cardId)),
        ...this.#getReceivedCards(round, index),
      ]);
      this.#beginPlay(round);
    }
  }

  /**
   * 查找向该座位交牌的玩家提交的牌。
   * @param {HeartsRound} round 当前轮次。
   * @param {number} playerIndex 收牌的座位索引。
   */
  #getReceivedCards(round, playerIndex) {
    if (round.passDirection === HeartsPassDirection.Hold) {
      return [];
    }
    const offset = PASS_OFFSETS[round.passDirection];
    const sourceIndex = (playerIndex - offset + HEARTS_PLAYER_COUNT) % HEARTS_PLAYER_COUNT;
    return round.passes[sourceIndex] ?? [];
  }

  /**
   * 由换牌后持有梅花 2 的座位开局。
   * @param {HeartsRound} round 当前轮次。
   */
  #beginPlay(round) {
    round.currentPlayerIndex = getOpeningPlayerIndex(round.hands);
    this.#phase = HeartsPhase.Playing;
  }

  /**
   * 获取指定座位当前可提交的出牌。
   * @param {HeartsRound} round 当前轮次。
   * @param {number} playerIndex 要获取合法出牌的座位索引。
   */
  #getLegalCards(round, playerIndex) {
    if (this.#phase !== HeartsPhase.Playing || round.currentPlayerIndex !== playerIndex) {
      return [];
    }
    return getLegalCards(
      round.hands[playerIndex], round.currentTrick, round.completedTricks.length === 0, round.heartsBroken
    );
  }

  /**
   * 校验出牌后推动座位轮转、墩结算或轮结算。
   * @param {number} playerIndex 出牌的座位索引。
   * @param {string} cardId 要打出的牌。
   */
  #applyPlay(playerIndex, cardId) {
    requirePokerPhase(this.#phase, HeartsPhase.Playing);
    const round = /** @type {HeartsRound} */ (this.#round);
    if (round.currentPlayerIndex !== playerIndex) {
      throw new Error("尚未轮到该玩家出牌。");
    }
    if (!this.#getLegalCards(round, playerIndex).includes(cardId)) {
      throw new RangeError("当前不能打出这张牌。");
    }
    const hand = round.hands[playerIndex];
    hand.splice(hand.indexOf(cardId), 1);
    round.currentTrick.push({ playerId: this.#playerIds[playerIndex], cardId });
    round.heartsBroken ||= isHeart(cardId);

    if (round.currentTrick.length < HEARTS_PLAYER_COUNT) {
      round.currentPlayerIndex = (playerIndex + 1) % HEARTS_PLAYER_COUNT;
      return;
    }

    const trick = resolveTrick(round.currentTrick);
    const winnerIndex = this.#playerIds.indexOf(trick.winnerId);
    round.capturedPoints[winnerIndex] += trick.points;
    round.completedTricks.push(trick);
    round.currentTrick = [];
    round.currentPlayerIndex = winnerIndex;
    if (round.completedTricks.length === HEARTS_TRICKS_PER_ROUND) {
      this.#finishRound(round);
    }
  }

  /**
   * 写入轮次结算，判断是否到达终局。
   * @param {HeartsRound} round 刚打完最后一墩的轮次。
   */
  #finishRound(round) {
    const { moonPlayerIndex, addedPoints } = scoreRound(round.capturedPoints);
    this.#scores = this.#scores.map((score, index) => score + addedPoints[index]);
    this.#lastRound = {
      roundNumber: round.number,
      moonPlayerId: this.#playerIds[moonPlayerIndex] ?? null,
      scores: this.#playerIds.map((playerId, index) => ({
        playerId,
        capturedPoints: round.capturedPoints[index],
        addedPoints: addedPoints[index],
        totalScore: this.#scores[index],
      })),
    };
    round.currentPlayerIndex = null;
    this.#phase = this.#scores.some((score) => score >= this.#scoreLimit)
      ? HeartsPhase.GameOver
      : HeartsPhase.RoundEnded;
  }

  /**
   * 创建公开信息与单一座位的私有信息快照。
   * @param {number|null} playerIndex 当前视角，null 表示旁观。
   * @returns {HeartsState} 与内部状态隔离的快照。
   */
  #createState(playerIndex) {
    const round = this.#round;
    const currentPlayerIndex = round?.currentPlayerIndex ?? null;
    const lastRound = this.#lastRound;
    const lowestScore = Math.min(...this.#scores);
    return {
      phase: this.#phase,
      isReplay: this.isReplay,
      isReplayFinished: this.isReplayFinished,
      scoreLimit: this.#scoreLimit,
      actionCount: this.#runtime.actionCount,
      roundNumber: round?.number ?? 0,
      passDirection: round?.passDirection ?? null,
      currentPlayerId: currentPlayerIndex === null ? null : this.#playerIds[currentPlayerIndex],
      heartsBroken: round?.heartsBroken ?? false,
      players: this.#playerIds.map((playerId, index) => ({
        playerId,
        score: this.#scores[index],
        handSize: round?.hands[index].length ?? 0,
        capturedPoints: round?.capturedPoints[index] ?? 0,
        hasPassed: round?.passes[index] != null,
      })),
      self: playerIndex === null ? null : this.#createPrivateState(round, playerIndex),
      currentTrick: round?.currentTrick.map((play) => ({ ...play })) ?? [],
      completedTricks: round?.completedTricks.map((trick) => ({
        ...trick,
        plays: trick.plays.map((play) => ({ ...play })),
      })) ?? [],
      lastRound: lastRound === null ? null : {
        ...lastRound,
        scores: lastRound.scores.map((score) => ({ ...score })),
      },
      winnerIds: this.#phase === HeartsPhase.GameOver
        ? this.#playerIds.filter((_, index) => this.#scores[index] === lowestScore)
        : [],
    };
  }

  /**
   * @param {HeartsRound|null} round 当前轮次，开局前为 null。
   * @param {number} playerIndex 当前视角的座位索引。
   * @returns {HeartsPrivateState} 当前玩家可见的手牌与操作信息。
   */
  #createPrivateState(round, playerIndex) {
    const isPassing = this.#phase === HeartsPhase.Passing;
    return {
      playerId: this.#playerIds[playerIndex],
      hand: [...(round?.hands[playerIndex] ?? [])],
      canPass: isPassing && round?.passes[playerIndex] === null,
      passedCards: [...(round?.passes[playerIndex] ?? [])],
      receivedCards: round === null || isPassing ? [] : [...this.#getReceivedCards(round, playerIndex)],
      legalCards: round === null ? [] : this.#getLegalCards(round, playerIndex),
    };
  }
}
