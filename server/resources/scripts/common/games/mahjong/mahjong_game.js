import { TableRuntime } from "../shared/table_runtime.js";
import { Subscription } from "../shared/subscription.js";
import { randomIndex } from "../shared/shuffle.js";
import {
  MAHJONG_DEFAULT_PLAYER_IDS, MAHJONG_DEFAULT_VARIANT, MAHJONG_REPLAY_DEAL, MahjongAction, MahjongPhase, MahjongScoreMode,
} from "./mahjong_constants.js";
import { createMahjongRules } from "./mahjong_rules.js";
import { WIND_TILES, createWall } from "./mahjong_tiles.js";
import { MahjongRound } from "./mahjong_round.js";
import { isOpeningPhase } from "./mahjong_opening.js";
import { SEAT_COUNT, SET_SIZE } from "./mahjong_turn.js";
import { MahjongGameInput } from "./mahjong_game_input.js";
import { MahjongGameOutput } from "./mahjong_game_output.js";

const REPLAY_VERSION = 3;
/** Replay-only action used by opt-in local test sessions. */
export const MAHJONG_REPLAY_TESTING_TILE_SWAP = "TESTING_TILE_SWAP";
const ACTION_TYPES = new Set(Object.values(MahjongAction));
const INVALID_ACTION = "无效的麻将操作记录。";
const INVALID_WALL = "发牌需要与本场配置相符的完整牌墙。";
const ALREADY_STARTED = "麻将比赛已开始。";
const NEXT_ROUND_UNAVAILABLE = "当前不能开始下一局。";
const INVALID_WALL_TYPE = "牌墙必须为数组。";
const CANNOT_DEAL = "本阶段不能发牌。";
const NO_ACTIVE_ROUND = "当前没有进行中的麻将小局。";
const INVALID_INPUT = "需要 MahjongGameInput。";
const INVALID_OUTPUT = "需要 MahjongGameOutput。";
const INVALID_REPLAY = "无效的麻将回放。";

/**
 * @typedef {object} MahjongDecision
 * @property {string} type MahjongAction 中的操作类型。
 * @property {number} [tile] 打牌、报听、单张杠、暗杠或补杠的牌面。
 * @property {number} [start] 叫吃时顺子的起点。
 * @property {number[]} [tiles] 换出的同门三张，或可选亮字杠的牌面预览。
 * @property {string} [suit] 选定的缺门花色。
 * @property {number} [fan] 合法胡牌选项预览的总番数。
 * @property {{id:string, fan:number}[]} [patterns] 合法胡牌选项预览的番型和计价类别。
 * @property {number} [fu] 立直规则的符数。
 * @property {number} [basePoints] 立直规则的基本点，预览不含里宝。
 * @property {number} [yakuman] 役满倍数。
 * @property {number} [bigCount] 开口翻的大胡项数。
 */

/**
 * @typedef {object} MahjongSeatView
 * @property {string} playerId 玩家标识。
 * @property {number} seat 东南西北座位索引。
 * @property {number} score 起分与已结算小局累计分，立直时即时扣除供托。
 * @property {number} [seatWind] 日麻自风牌面。
 * @property {number|null} [readyDiscard] 立直宣言牌在本家完整牌河中的序号。
 * @property {number} kongScore 当前小局的额外杠分。
 * @property {number} winScore 当前小局已发生的胡分净额。
 * @property {boolean} won 是否已胡牌离场。
 * @property {string|null} missingSuit 四家同时确认后公开的定缺花色。
 * @property {number} handSize 手牌张数。
 * @property {boolean} declaredReady 是否已经报听。
 * @property {object[]} melds 本视角可见的固定组合；隐藏的暗杠以四个 null 占位。
 * @property {number[]} discards 未被吃、碰、杠取走的弃牌。
 * @property {number[]} discardHistory 本局所有打过的牌，按打出顺序排列。
 * @property {number[]} [hand] 结算后公开的最终手牌。
 * @property {number} [finalTile] 分张过牌后在结算时公开的牌。
 */

/**
 * @typedef {object} MahjongPrivateView
 * @property {string} playerId 绑定座位的玩家标识。
 * @property {number} seat 绑定的座位。
 * @property {number[]} hand 该座位的手牌，顺序保留摸入先后。
 * @property {number[]|null} waits 报听时锁定的所有胡口。
 * @property {number|null} drawnTile 当前摸入的牌；吃碰后的打牌机会没有摸牌。
 * @property {MahjongDecision|null} openingChoice 开局暗选时仅本人可见的已提交选择。
 * @property {{sent:number[], received:number[]}|null} exchange 本家实际换出与收到的牌。
 * @property {number|null} passedFan 过胡后须超过的番数，摸牌解除。
 * @property {boolean} [furiten] 本人是否因振听而不能荣和。
 * @property {object} waitContext 本家已发生的报听计番上下文、首打标记及公开宝牌指示牌。
 * @property {MahjongDecision[]} legalActions 当前可提交的动作。
 */

/**
 * @typedef {object} MahjongState
 * @property {string} variant 规则预设标识。
 * @property {string} phase 当前 MahjongPhase。
 * @property {number} roundNumber 小局号，从 1 开始。
 * @property {number} dealer 当前庄位。
 * @property {number} repeat 已连续坐庄次数，立直规则下为本场数。
 * @property {number} dealerChanges 到目前为止，庄位移交的次数。
 * @property {number[]} openingSeats 开局当前阶段已提交选择的座位。
 * @property {number|null} exchangeOffset 交换完成后公开的收牌座位偏移量。
 * @property {{seat:number, fromSeat:number|null, robKong:boolean, fan:number, gain:number}[]} wins 按发生顺序公开的胡牌摘要，不含手牌与拆解。
 * @property {number|null} currentSeat 当前打牌者或正在等待应答的出牌者。
 * @property {string|null} turnSource 本次打牌机会来自吃、碰、杠或普通摸牌。
 * @property {string|null} turnMeld 本次打牌前已完成的吃、碰或具体杠类型。
 * @property {number|null} wildTile 宝牌牌面。
 * @property {number|null} indicatorTile 公开的万能牌指示牌。
 * @property {number[]} [doraIndicators] 表宝牌及杠宝牌指示牌。
 * @property {number[]} [doraTiles] 本局实际加番牌面，不含里宝牌。
 * @property {number} [roundWind] 日麻场风牌面。
 * @property {number} [riichiPool] 尚未领取的立直供托点数。
 * @property {boolean} selfDrawOnly 是否处于最后只可自摸或过的分张阶段。
 * @property {number} remainingDraws 尚可从墙头摸取的牌数。
 * @property {{type:string, seat:number, tile:number}|null} offer 大家正在响应的打牌或补杠。
 * @property {{seat:number, index:number}|null} lastDiscard 上一张打出的牌在本局出牌记录中的位置。
 * @property {number} actionCount 已接受的操作数。
 * @property {boolean} isReplay 是否为文件回放。
 * @property {boolean} isReplayFinished 是否已播放最后一条记录。
 * @property {MahjongSeatView[]} players 按座位顺序排列的桌面信息。
 * @property {MahjongPrivateView|null} self 指定座位的私有信息，旁观者为 null。
 * @property {import("./mahjong_round.js").MahjongRoundResult|null} result 当前小局结算。
 */

/** 校验并复制回放操作。实时提交和文件播放均须通过裁判的座位、阶段及牌权校验。 */
function copyAction(action) {
  if (action?.type === MAHJONG_REPLAY_DEAL && Array.isArray(action.wall)) {
    const deal = { type: MAHJONG_REPLAY_DEAL, wall: [...action.wall] };
    if (action.exchangeOffset !== undefined) deal.exchangeOffset = action.exchangeOffset;
    return deal;
  }
  if (action?.type === MAHJONG_REPLAY_TESTING_TILE_SWAP) {
    if (!Number.isInteger(action.seat) || !Number.isInteger(action.handTile) || !Number.isInteger(action.wallTile)) {
      throw new TypeError(INVALID_ACTION);
    }
    return { type: MAHJONG_REPLAY_TESTING_TILE_SWAP, seat: action.seat, handTile: action.handTile, wallTile: action.wallTile };
  }
  if (!Number.isInteger(action?.seat) || !ACTION_TYPES.has(action.decision?.type)) {
    throw new TypeError(INVALID_ACTION);
  }
  const { type, tile, start, tiles, suit } = action.decision;
  const decision = { type };
  if (tile !== undefined) decision.tile = tile;
  if (start !== undefined) decision.start = start;
  if (suit !== undefined) decision.suit = suit;
  if (type === MahjongAction.Exchange) {
    if (!Array.isArray(tiles) || tiles.length !== SET_SIZE || !tiles.every(Number.isInteger)) {
      throw new TypeError(INVALID_ACTION);
    }
    decision.tiles = [...tiles].sort((a, b) => a - b);
  }
  return { seat: action.seat, decision };
}

/** 验证整副牌的种类和份数，含宝牌指示牌；不改动原牌序。 */
function validateWall(wall, rules) {
  const expected = createWall(rules);
  const actual = [...wall].sort((a, b) => a - b);
  if (actual.length !== expected.length || expected.some((tile, i) => tile !== actual[i])) {
    throw new RangeError(INVALID_WALL);
  }
}

/** 所有配置玩法共用的四人麻将比赛入口。 */
export class MahjongGame {
  /** @type {TableRuntime} 管理座位、洗牌和逐操作回放。 */
  #runtime;
  /** 玩法标识及整场已校验的规则。 */
  #variant;
  #rules;
  /** 开局交换和洗牌共用的随机源，回放只使用记录值。 */
  #random;
  /** @type {Set<MahjongGameInput>} 当前绑定的座位或旁观视角。 */
  #inputs = new Set();
  /** 当前小局与累计结算。 */
  #round = null;
  #roundNumber = 0;
  #scores = Array(SEAT_COUNT).fill(0);
  /** 每次换庄才递增，用于判断整场结束。 */
  #dealerChanges = 0;
  #finished = false;
  #allowTestingTileSwap;

  /**
   * @param {object} [options] 牌桌设置。
   * @param {string} [options.variant] 规则配置中 variants 下的玩法标识。
   * @param {import("./mahjong_rules.config.js").MahjongRuleOverrides} [options.rules] 嵌套的局部规则覆盖。
   * @param {readonly string[]} [options.playerIds] 按东南西北排列的四个玩家标识。
   * @param {() => number} [options.random] 实时洗牌随机源。
   */
  constructor({ variant = MAHJONG_DEFAULT_VARIANT, rules = {}, playerIds = MAHJONG_DEFAULT_PLAYER_IDS,
    random = Math.random, allowTestingTileSwap = false } = {}) {
    this.#variant = variant;
    this.#rules = createMahjongRules(variant, rules);
    this.#scores.fill(this.#rules.initialPoints);
    this.#random = random;
    this.#allowTestingTileSwap = allowTestingTileSwap === true;
    this.#runtime = new TableRuntime(playerIds, SEAT_COUNT, random, action => this.#apply(action));
  }

  /** 本场实时或回放阶段。 */
  get phase() {
    return this.#finished ? MahjongPhase.GameOver : (this.#round?.phase ?? MahjongPhase.Ready);
  }

  /** 当前是否由回放驱动。 */
  get isReplay() { return this.#runtime.isReplay; }

  /** 回放记录是否已读完。 */
  get isReplayFinished() { return this.#runtime.isReplayFinished; }

  /** @param {number[]} [wall] 开始第一局；可传入预先排好的完整牌墙，用于固定牌例。 */
  start(wall) {
    if (this.phase !== MahjongPhase.Ready) throw new Error(ALREADY_STARTED);
    this.#deal(wall);
  }

  /** @param {number[]} [wall] 下局可选的固定牌墙。坐庄按本局规则与结算决定。 */
  startNextRound(wall) {
    if (this.phase !== MahjongPhase.RoundEnded) throw new Error(NEXT_ROUND_UNAVAILABLE);
    this.#deal(wall);
  }

  /** 记录实际使用的整墙牌序，使回放独立于随机源。 */
  #deal(wall) {
    this.#runtime.requireLive();
    const deal = tiles => ({
      type: MAHJONG_REPLAY_DEAL, wall: tiles,
      ...(this.#rules.exchangeThree ? { exchangeOffset: 1 + randomIndex(SEAT_COUNT - 1, this.#random) } : {}),
    });
    if (wall === undefined) {
      this.#runtime.dealDeck(createWall(this.#rules), deal);
    } else {
      if (!Array.isArray(wall)) throw new TypeError(INVALID_WALL_TYPE);
      this.#runtime.commit(deal([...wall]));
    }
    this.#notifyInputs();
  }

  /**
   * @param {string|number} targetPlayer 玩家标识或座位号。
   * @param {MahjongDecision} decision 从该座位 legalActions 选定的操作。
   */
  submitAction(targetPlayer, decision) {
    this.#runtime.requireLive();
    const seat = this.#runtime.resolvePlayerIndex(targetPlayer);
    this.#runtime.commit(copyAction({ seat, decision }));
    this.#notifyInputs();
  }

  /** 按当前单机测试回合的有效摸牌顺序列出剩余牌面计数。 */
  getTestingSwapOptions(targetPlayer) {
    if (!this.#allowTestingTileSwap || this.isReplay || this.#round === null) return [];
    let seat;
    try {
      seat = this.#runtime.resolvePlayerIndex(targetPlayer);
      if (this.#runtime.getNetworkState(seat) !== null) return [];
    } catch { return []; }
    return this.#round.getTestingSwapOptions(seat).map(option => ({ ...option }));
  }

  /** 将当前行牌座位的一张手牌与牌墙有效顺序中的首张同面牌互换。 */
  swapTileForTesting(targetPlayer, handTile, wallTile) {
    if (!this.#allowTestingTileSwap) throw new Error("测试换牌未启用。");
    this.#runtime.requireLive();
    const seat = this.#runtime.resolvePlayerIndex(targetPlayer);
    this.#runtime.commit({ type: MAHJONG_REPLAY_TESTING_TILE_SWAP, seat, handTile, wallTile });
    this.#notifyInputs();
  }

  /** 操作和回放记录一致后，向各个绑定视角发送状态已变更的通知。 */
  #notifyInputs() {
    for (const input of this.#inputs) input._notifyStateChanged();
  }

  /** 生成回放与实局一致的状态转移，完成小局时只计分一次。 */
  #apply(action) {
    if (action.type === MAHJONG_REPLAY_DEAL) {
      if (this.phase !== MahjongPhase.Ready && this.phase !== MahjongPhase.RoundEnded) {
        throw new Error(CANNOT_DEAL);
      }
      validateWall(action.wall, this.#rules);
      if (this.#rules.exchangeThree) {
        if (!Number.isInteger(action.exchangeOffset) || action.exchangeOffset < 1 || action.exchangeOffset >= SEAT_COUNT) {
          throw new TypeError(INVALID_ACTION);
        }
      } else if (action.exchangeOffset !== undefined) throw new TypeError(INVALID_ACTION);
      const previous = this.#round;
      const dealer = previous?.settlement.nextDealer ?? 0;
      const drawCounter = previous?.result.exhausted && this.#rules.scoreMode === MahjongScoreMode.Riichi;
      const repeat = previous?.dealer === dealer || drawCounter ? previous.repeat + 1 : 0;
      this.#round = new MahjongRound(action.wall, this.#rules, dealer, repeat, action.exchangeOffset, {
        roundWind: WIND_TILES[Math.floor(this.#dealerChanges / SEAT_COUNT) % WIND_TILES.length],
        riichiPool: previous?.settlement.riichiPool,
      });
      this.#roundNumber++;
    } else if (action.type === MAHJONG_REPLAY_TESTING_TILE_SWAP) {
      if (!this.#round || !this.#round.swapTileForTesting(action.seat, action.handTile, action.wallTile)) {
        throw new Error("当前回合无法执行该测试换牌。");
      }
    } else {
      if (!this.#round || this.#round.result) throw new Error(NO_ACTIVE_ROUND);
      this.#round.submit(this.#runtime.resolvePlayerIndex(action.seat), action.decision);
    }
    if (this.#round.result) {
      this.#round.result.scores.forEach((delta, seat) => { this.#scores[seat] += delta; });
      if (this.#round.settlement.nextDealer !== this.#round.dealer) this.#dealerChanges++;
      this.#finished = this.#dealerChanges >= this.#rules.dealerRounds * SEAT_COUNT;
    }
  }

  /**
   * @param {MahjongGameInput} input 状态和通知的读取端口。
   * @param {string|number|null} [targetPlayer] 指定座位，省略时绑定公开旁观。
   * @returns {Subscription} 解除本次输入绑定。
   */
  registerInput(input, targetPlayer = null) {
    if (!(input instanceof MahjongGameInput)) throw new TypeError(INVALID_INPUT);
    const seat = this.#runtime.resolveViewIndex(targetPlayer);
    const binding = input._attach(() => this.getState(seat));
    this.#inputs.add(input);
    return new Subscription(() => {
      this.#inputs.delete(input);
      binding.cancel();
    });
  }

  /**
   * @param {MahjongGameOutput} output 代表玩家提交操作的输出端口。
   * @param {string|number} targetPlayer 要绑定的玩家或座位。
   * @returns {Subscription} 解除本次输出绑定。
   */
  registerOutput(output, targetPlayer) {
    this.#runtime.requireLive();
    if (!(output instanceof MahjongGameOutput)) throw new TypeError(INVALID_OUTPUT);
    const seat = this.#runtime.resolvePlayerIndex(targetPlayer);
    return output._bindDecision(decision => this.submitAction(seat, decision));
  }

  /**
   * @param {string|number|null} [targetPlayer] 玩家标识或座位号，留空时为公开旁观。
   * @returns {MahjongState} 独立的座位快照，包含公开桌面和本座位的合法选项。
   */
  getState(targetPlayer = null) {
    const view = this.#runtime.resolveViewIndex(targetPlayer);
    const round = this.#round;
    const revealHands = round?.result != null;
    const opening = isOpeningPhase(this.phase);
    const wins = (round?.settlement.wins ?? []).map(({ seat, fromSeat, robKong, fan, gain }) =>
      ({ seat, fromSeat, robKong, fan, gain }));
    const players = this.#runtime.playerIds.map((playerId, seat) => {
      const player = round?.players[seat];
      const melds = (player?.melds ?? []).map(meld =>
        meld.type === MahjongAction.ConcealedKong && !revealHands && seat !== view && !this.#rules.showConcealedKong
          ? { type: meld.type, tiles: meld.tiles.map(() => null) } : meld);
      return {
        playerId, seat, score: this.#scores[seat] + (round && !revealHands ? round.settlement.readyScores[seat] : 0),
        kongScore: round?.settlement.kongScores[seat] ?? 0,
        ...(round?.riichi ? { seatWind: round.riichi.seatWind(seat), readyDiscard: player.readyDiscard } : {}),
        winScore: round?.settlement.winScores[seat] ?? 0, won: wins.some(win => win.seat === seat),
        missingSuit: player?.missingSuit ?? null,
        handSize: player?.hand.length ?? 0, declaredReady: player?.waits != null,
        melds, discards: player?.discards ?? [], discardHistory: player?.discardHistory ?? [],
        ...(revealHands ? { hand: player.hand } : {}),
        ...(revealHands && player.finalTile != null ? { finalTile: player.finalTile } : {}),
      };
    });
    let self = null;
    if (view !== null && round) {
      const player = round.players[view];
      self = {
        playerId: players[view].playerId, seat: view, hand: player.hand, waits: player.waits,
        openingChoice: opening ? round.answers.get(view) ?? null : null,
        exchange: player.exchange, passedFan: player.passedFan,
        ...(round.riichi ? { furiten: round.riichi.isFuriten(view) } : {}),
        drawnTile: round.phase === MahjongPhase.Discard && round.turn.seat === view ? round.turn.drawnTile : null,
        waitContext: round.getWaitScoringContext(view),
        legalActions: round.legalActions(view),
      };
    }
    return structuredClone({
      variant: this.#variant, phase: this.phase, roundNumber: this.#roundNumber, dealer: round?.dealer ?? 0,
      wins, openingSeats: opening ? [...round.answers.keys()] : [],
      exchangeOffset: round?.phase === MahjongPhase.Exchange ? null : round?.exchangeOffset ?? null,
      repeat: round?.repeat ?? 0, dealerChanges: this.#dealerChanges, currentSeat: round?.turn?.seat ?? null,
      turnSource: round?.turn?.source ?? null, turnMeld: round?.turn?.meld ?? null,
      wildTile: round?.wildTile ?? null, remainingDraws: round?.wall.liveCount ?? 0, offer: round?.offer ?? null,
      indicatorTile: round?.wall.indicatorTile ?? null, selfDrawOnly: round?.selfDrawOnly ?? false,
      ...(round?.riichi ? {
        doraIndicators: round.wall.indicators(), doraTiles: round.riichi.doraTiles,
        roundWind: round.roundWind, riichiPool: round.settlement.riichiPool,
      } : {}),
      lastDiscard: round?.lastDiscard ?? null,
      actionCount: this.#runtime.actionCount, isReplay: this.isReplay, isReplayFinished: this.isReplayFinished,
      players, self, result: round?.result ?? null,
    });
  }

  /** 导出从整墙原始牌序开始的裁判记录，包含所有座位的私有信息。 */
  exportReplayDataset() {
    return {
      version: REPLAY_VERSION,
      variant: this.#variant, rules: structuredClone(this.#rules),
      playerIds: [...this.#runtime.playerIds], actions: this.#runtime.exportActions(copyAction),
    };
  }

  /** 创建从发牌前开始的回放实例；每次 advanceReplay 重做一条真实已接受的操作。 */
  static createReplay(dataset) {
    if (dataset?.version !== REPLAY_VERSION
      || !Array.isArray(dataset.actions) || !Array.isArray(dataset.playerIds)
      || !dataset.rules || typeof dataset.variant !== "string" || !dataset.variant.trim()) {
      throw new TypeError(INVALID_REPLAY);
    }
    const { variant, rules, playerIds } = dataset;
    // 回放保存的是完整规则。即使后来删除或更改玩法预设，回放也继续使用保存时的规则。
    const game = new MahjongGame({ rules, playerIds });
    game.#variant = variant;
    game.#runtime.loadReplay(dataset.actions, copyAction);
    return game;
  }

  /** @returns {boolean} 本次是否播放了一条操作。 */
  advanceReplay() {
    if (!this.#runtime.advanceReplay()) return false;
    this.#notifyInputs();
    return true;
  }
}
