import { MahjongGame } from "../../../common/games/mahjong/mahjong_game.js";
import { MahjongGameBotContainer } from "../../../common/games/mahjong/mahjong_game_bot_container.js";
import { MahjongGameBotExample } from "../../../common/games/mahjong/mahjong_game_bot_example.js";
import { MahjongGameInput } from "../../../common/games/mahjong/mahjong_game_input.js";
import { MahjongGameOutput } from "../../../common/games/mahjong/mahjong_game_output.js";
import { createMahjongRules } from "../../../common/games/mahjong/mahjong_rules.js";
import {
  getMahjongAutomaticDiscard, MAHJONG_AUTOMATIC_DISCARD_DELAY_MS,
} from "../../../common/games/mahjong/mahjong_turn.js";

const SEAT_COUNT = 4;
const DEFAULT_BOT_DELAY = 1000;
const PLAYER_IDS = Object.freeze(["player", "bot-1", "bot-2", "bot-3"]);

/**
 * Holds one local Mahjong game or replay and coordinates its ports and timers.
 */
export class MahjongSession {
  /** @type {(state: object|null) => void} */
  #onChange;
  /** @type {(error: Error) => void} */
  #onError;
  /** @type {MahjongGame|null} */
  #game = null;
  /** @type {MahjongGameInput|null} */
  #input = null;
  /** @type {MahjongGameOutput|null} */
  #output = null;
  /** @type {MahjongGameBotContainer[]} */
  #bots = [];
  /** @type {import("../../../common/games/shared/subscription.js").Subscription[]} */
  #subscriptions = [];
  /** @type {object|null} */
  #replayDataset = null;
  #view = 0;
  #botDelay = DEFAULT_BOT_DELAY;
  #botTimer = null;
  #replayTimer = null;
  #playing = false;
  #generation = 0;
  #lastDecision = null;
  #autoDiscardTimer = null;

  /** @param {(state: object|null) => void} onChange State-change callback. @param {(error: Error) => void} onError Error callback. */
  constructor(onChange = () => {}, onError = () => {}) {
    this.#onChange = typeof onChange === "function" ? onChange : () => {};
    this.#onError = typeof onError === "function" ? onError : () => {};
  }

  /** @returns {object|null} A snapshot for the active seat, or null without a game. */
  get state() { return this.#game ? this.#game.getState(this.#view) : null; }

  /** @returns {object|null} Full exported live data or the loaded replay dataset. */
  get dataset() {
    if (!this.#game) return null;
    return this.#replayDataset ? structuredClone(this.#replayDataset) : this.#game.exportReplayDataset();
  }

  /** @returns {object|null} A copy of the loaded replay dataset, or null for a live game. */
  get replayDataset() { return this.#replayDataset ? structuredClone(this.#replayDataset) : null; }

  /** @returns {boolean} Whether replay playback is advancing automatically. */
  get playing() { return this.#playing; }

  /** @returns {{seat:number, decision:object}|null} 最后一条常规麻将决策，发牌或测试换牌时为 null。 */
  get lastDecision() { return this.#lastDecision ? structuredClone(this.#lastDecision) : null; }

  /** @returns {{tile:number, count:number}[]} 单机玩家本回合可换入的牌及其在牌堆中的张数。 */
  get testingSwapOptions() {
    if (this.automaticDiscardPending || this.#automaticDiscard()) return [];
    return this.#game?.getTestingSwapOptions(0) ?? [];
  }

  /** @returns {boolean} 报听摸切延迟期间是否锁定操作。 */
  get automaticDiscardPending() { return this.#autoDiscardTimer !== null; }

  /**
   * @param {number} handTile 要换出的手牌牌面。
   * @param {number} wallTile 要从牌堆换入的牌面。
   * @returns {boolean} 是否成功交换。
   */
  swapTileForTesting(handTile, wallTile) {
    if (!this.#game || this.#replayDataset || this.automaticDiscardPending || this.#automaticDiscard()) return false;
    try {
      this.#game.swapTileForTesting(0, handTile, wallTile);
      this.#syncLastDecision();
      this.#notifyChange();
      return true;
    } catch (error) {
      this.#notifyError(error);
      return false;
    }
  }

  /**
   * 启动单机对局，由玩家操作东位，其余座位由示例 Bot 操作。
   * @param {string} variant 玩法标识。
   * @param {import("../../../common/games/mahjong/mahjong_rules.config.js").MahjongRuleOverrides} rules 局部规则。
   * @param {number} [botDelay] Bot 操作的延迟毫秒数。
   * @param {number[]} [wall] 可选的完整固定牌墙。
   */
  start(variant, rules, botDelay = DEFAULT_BOT_DELAY, wall) {
    this.#resetActive();
    this.#replayDataset = null;
    this.#view = 0;
    this.setBotDelay(botDelay);
    const generation = this.#generation;
    try {
      const game = new MahjongGame({ variant, rules, playerIds: PLAYER_IDS, allowTestingTileSwap: true });
      this.#game = game;
      this.#input = new MahjongGameInput();
      this.#subscriptions.push(game.registerInput(this.#input, 0));
      this.#subscriptions.push(this.#input.onStateChanged(() => {
        if (generation !== this.#generation || game !== this.#game) return;
        this.#syncLastDecision();
        this.#notifyChange();
        this.#scheduleBotTurn(generation, game);
      }));
      this.#output = new MahjongGameOutput();
      this.#subscriptions.push(game.registerOutput(this.#output, 0));
      const botRules = createMahjongRules(variant, rules);
      for (let seat = 1; seat < SEAT_COUNT; seat++) {
        const bot = new MahjongGameBotContainer(new MahjongGameBotExample(botRules));
        this.#bots.push(bot);
        bot.registerToGame(game, seat);
      }
      game.start(wall);
      this.#notifyChange();
      this.#scheduleBotTurn(generation, game);
      return this.state;
    } catch (error) {
      this.#resetActive();
      this.#notifyError(error);
      throw error;
    }
  }

  /** Start the next hand after the current one has settled. */
  nextRound() {
    if (!this.#game || this.#replayDataset) return false;
    try {
      this.#game.startNextRound();
      this.#lastDecision = null;
      this.#notifyChange();
      this.#scheduleBotTurn(this.#generation, this.#game);
      return true;
    } catch (error) {
      this.#notifyError(error);
      return false;
    }
  }

  /** Submit the user's selected legal decision through the registered output port. */
  move(decision) {
    if (!this.#game || this.#replayDataset || !this.#output
      || this.automaticDiscardPending || this.#automaticDiscard()) return false;
    try {
      this.#output.submitAction(decision);
      this.#syncLastDecision();
      this.#notifyChange();
      this.#scheduleBotTurn(this.#generation, this.#game);
      return true;
    } catch (error) {
      this.#notifyError(error);
      return false;
    }
  }

  /** Load a replay dataset and leave it paused at its initial state. */
  loadReplay(dataset) {
    const copied = structuredClone(dataset);
    const game = MahjongGame.createReplay(copied);
    this.#resetActive();
    try {
      this.#game = game;
      this.#replayDataset = copied;
      this.#view = 0;
      this.#input = new MahjongGameInput();
      this.#subscriptions.push(game.registerInput(this.#input, this.#view));
      this.#subscriptions.push(this.#input.onStateChanged(() => {
        this.#syncLastDecision();
        this.#notifyChange();
      }));
      this.#lastDecision = null;
      this.#notifyChange();
      return this.state;
    } catch (error) {
      this.#resetActive();
      this.#notifyError(error);
      throw error;
    }
  }

  /** Select the private replay view for seat 0 through 3. */
  setView(seat) {
    if (!this.#replayDataset) return false;
    if (!Number.isInteger(seat) || seat < 0 || seat >= SEAT_COUNT) {
      this.#notifyError(new RangeError("麻将回放视角必须是 0 到 3 的座位号。"));
      return false;
    }
    if (seat === this.#view) return true;
    this.#view = seat;
    this.#releaseInput();
    this.#input = new MahjongGameInput();
    this.#subscriptions.push(this.#game.registerInput(this.#input, seat));
    this.#subscriptions.push(this.#input.onStateChanged(() => {
      this.#syncLastDecision();
      this.#notifyChange();
    }));
    this.#notifyChange();
    return true;
  }

  /** Recreate the loaded replay from its first record and pause playback. */
  rewindReplay() {
    if (!this.#replayDataset) return false;
    this.#stopReplayPlayback();
    const dataset = structuredClone(this.#replayDataset);
    const seat = this.#view;
    this.#resetActive();
    try {
      this.#game = MahjongGame.createReplay(dataset);
      this.#replayDataset = dataset;
      this.#view = seat;
      this.#input = new MahjongGameInput();
      this.#subscriptions.push(this.#game.registerInput(this.#input, seat));
      this.#subscriptions.push(this.#input.onStateChanged(() => {
        this.#syncLastDecision();
        this.#notifyChange();
      }));
      this.#lastDecision = null;
      this.#notifyChange();
      return true;
    } catch (error) {
      this.#resetActive();
      this.#notifyError(error);
      return false;
    }
  }

  /** Advance exactly one replay record. */
  stepReplay() {
    if (!this.#replayDataset || !this.#game) return false;
    this.#stopReplayPlayback();
    return this.#advanceReplayOnce();
  }

  /** Toggle timed replay playback. */
  toggleReplay() {
    if (!this.#replayDataset || !this.#game) return false;
    if (this.#playing) {
      this.#stopReplayPlayback();
      this.#notifyChange();
      return false;
    }
    if (this.#game.isReplayFinished) return false;
    this.#playing = true;
    this.#notifyChange();
    this.#scheduleReplayStep(this.#generation);
    return true;
  }

  /** Set bot and replay playback delay in milliseconds. */
  setBotDelay(ms) {
    if (!Number.isFinite(ms)) {
      this.#notifyError(new TypeError("延迟必须是有限数字。"));
      return false;
    }
    this.#botDelay = Math.max(0, ms);
    if (this.#replayTimer !== null && this.#playing) {
      clearTimeout(this.#replayTimer);
      this.#scheduleReplayStep(this.#generation);
    }
    return true;
  }

  /** Stop timers, unregister ports, discard the game, and notify with null state. */
  close() {
    this.#resetActive();
    this.#notifyChange();
  }

  #resetActive() {
    this.#generation++;
    this.#stopReplayPlayback();
    if (this.#botTimer !== null) clearTimeout(this.#botTimer);
    this.#botTimer = null;
    if (this.#autoDiscardTimer !== null) clearTimeout(this.#autoDiscardTimer);
    this.#autoDiscardTimer = null;
    for (const bot of this.#bots) bot.unregister();
    this.#bots = [];
    for (const subscription of this.#subscriptions.splice(0).reverse()) subscription.cancel();
    this.#input = null;
    this.#output = null;
    this.#game = null;
    this.#replayDataset = null;
    this.#lastDecision = null;
  }

  /** 返回当前自动摸切决策，在计时期间拒绝所有手动提交。 */
  #automaticDiscard() {
    const seat = this.#game?.getState().currentSeat;
    return seat === null || seat === undefined ? null : getMahjongAutomaticDiscard(this.#game.getState(seat));
  }

  #releaseInput() {
    for (const subscription of this.#subscriptions.splice(0).reverse()) subscription.cancel();
    this.#input = null;
  }

  #syncLastDecision() {
    if (!this.#game) return;
    const action = this.#game.exportReplayDataset().actions.at(-1);
    this.#lastDecision = action?.decision ? { seat: action.seat, decision: action.decision } : null;
  }

  /** 用每个 Bot 的私有合法选项调度。应答阶段的 currentSeat 仍是刚供牌的座位。 */
  #scheduleBotTurn(generation, game) {
    if (generation !== this.#generation || game !== this.#game || this.#replayDataset
      || this.automaticDiscardPending) return;
    const seat = game.getState().currentSeat;
    const decision = seat === null ? null : getMahjongAutomaticDiscard(game.getState(seat));
    if (decision) {
      clearTimeout(this.#botTimer);
      this.#botTimer = null;
      const actionCount = game.getState().actionCount;
      this.#autoDiscardTimer = setTimeout(() => {
        this.#autoDiscardTimer = null;
        if (generation !== this.#generation || game !== this.#game || this.#replayDataset
          || game.getState().actionCount !== actionCount) return;
        const currentSeat = game.getState().currentSeat;
        const currentDecision = currentSeat === null ? null : getMahjongAutomaticDiscard(game.getState(currentSeat));
        if (!currentDecision) return;
        try {
          game.submitAction(currentSeat, currentDecision);
          this.#syncLastDecision();
          this.#notifyChange();
          this.#scheduleBotTurn(generation, game);
        } catch (error) {
          this.#notifyError(error);
        }
      }, MAHJONG_AUTOMATIC_DISCARD_DELAY_MS);
      return;
    }
    if (this.#botTimer !== null) return;
    const activeBot = () => this.#bots.find(bot => bot.getState().self?.legalActions.length);
    if (!activeBot()) return;
    this.#botTimer = setTimeout(async () => {
      this.#botTimer = null;
      if (generation !== this.#generation || game !== this.#game) return;
      // 定时期间可能有人先作答，取当前仍可行动的 Bot。
      const bot = activeBot();
      if (!bot) return;
      try {
        await bot.takeTurn();
        this.#scheduleBotTurn(generation, game);
      } catch (error) {
        if (generation === this.#generation && game === this.#game) this.#notifyError(error);
      }
    }, this.#botDelay);
  }

  #scheduleReplayStep(generation) {
    this.#replayTimer = setTimeout(() => {
      this.#replayTimer = null;
      if (generation !== this.#generation || !this.#playing || !this.#game) return;
      if (!this.#advanceReplayOnce()) return;
      if (this.#playing) this.#scheduleReplayStep(generation);
    }, this.#botDelay);
  }

  #advanceReplayOnce() {
    try {
      const advanced = this.#game.advanceReplay();
      if (!advanced) {
        this.#stopReplayPlayback();
        return false;
      }
      this.#syncLastDecision();
      this.#notifyChange();
      if (this.#game.isReplayFinished) this.#stopReplayPlayback();
      return true;
    } catch (error) {
      this.#stopReplayPlayback();
      this.#notifyError(error);
      return false;
    }
  }

  #stopReplayPlayback() {
    this.#playing = false;
    if (this.#replayTimer !== null) clearTimeout(this.#replayTimer);
    this.#replayTimer = null;
  }

  #notifyChange() {
    try { this.#onChange(this.state); }
    catch (error) { this.#notifyError(error); }
  }

  #notifyError(error) {
    const normalized = error instanceof Error ? error : new Error(String(error));
    try { this.#onError(normalized); } catch { /* Callbacks are isolated from game flow. */ }
  }
}
