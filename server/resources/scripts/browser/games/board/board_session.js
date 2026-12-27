import { BoardGame } from "../../../common/games/board/board_game.js";
import { BoardGameBotContainer } from "../../../common/games/board/board_game_ports.js";
import { DEFAULT_LEVEL, MIN_BOT_MOVE_MS, getBoardLevel } from "../../../common/games/board/board_rules.js";

const MAX_THINK_MS = 9_000;

/** 只有一个待决问题。中途退出时直接中止计算，旧结果不会进入另一局。 */
class LocalSearch {
  #worker;
  #cancel;

  cancel() { this.#cancel?.(); }

  /** 上一手正常结束时复用 Worker，避免反复编译规则。 */
  run(state, level) {
    this.cancel();
    return new Promise((resolve, reject) => {
      const thread = this.#worker ??= new Worker(new URL("./board_worker.js", import.meta.url), { type: "module" });
      const timer = setTimeout(() => finish(null, new Error("搜索超时，请重试。")), MAX_THINK_MS);
      const finish = (move, error) => {
        clearTimeout(timer);
        thread.onmessage = thread.onerror = this.#cancel = null;
        if (!move) { thread.terminate(); this.#worker = null; }
        if (error) reject(error);
        else resolve(move);
      };
      this.#cancel = () => finish(null);
      thread.onmessage = ({ data }) => finish(data.move, data.error && new Error(data.error));
      thread.onerror = () => finish(null, new Error("无法载入棋局搜索，请刷新页面。"));
      thread.postMessage({ variant: state.variant, position: state.position, level });
    });
  }
}

/** 每种棋分别暂存本页内的对局和视角。联机、回看或离开页面时暂停单机策略。 */
export class BoardSession {
  #saved = new Map();
  #current;
  #search = new LocalSearch();
  #bot;
  #callbacks;
  #generation = 0;
  #paused = true;
  busy = false;
  thinkingHint = false;

  constructor(callbacks) { this.#callbacks = callbacks; }

  get game() { return this.#current.game; }
  get seat() { return this.#current.seat; }
  get mode() { return this.#current.mode; }
  get level() { return this.#current.level; }
  get rotated() { return this.#current.rotated; }
  set rotated(value) { this.#current.rotated = value; }
  get state() {
    const seat = this.mode === "watch" ? null : this.mode === "bot" ? this.seat : this.game.turn;
    return this.game.getState(seat);
  }
  get watchPaused() { return !!this.#current.watchPaused; }
  get identity() { return "local-" + this.#generation + "-" + this.game.revision; }

  /** 其他对局保持原来的设置，首次切换继承当前的对手与档位。 */
  select(variant) {
    this.pause();
    if (!this.#saved.has(variant)) {
      const { mode = "bot", level = DEFAULT_LEVEL } = this.#current ?? {};
      const seat = this.#current?.seat === 1 ? 1 : 0;
      this.#saved.set(variant, { game: new BoardGame({ variant }), mode, level, seat, rotated: mode === "bot" && seat === 1 });
    }
    this.#current = this.#saved.get(variant);
    this.resume();
  }

  /** 本地模式更换不清空棋谱，明确重开才替换裁判。 */
  configure({ mode = this.mode, level = this.level, seat = this.seat, restart = false,
    options = this.game.options, watchPaused = false } = {}) {
    this.pause();
    getBoardLevel(level);
    if (restart) this.#current.game = new BoardGame({ variant: this.game.variant, ...options });
    else if (this.game.variant === "gomoku" && options !== this.game.options) {
      this.game.setWarnings(options.warnThree, options.warnFour);
    }
    if (seat >= options.playerCount) seat = 0;
    if (mode !== this.mode || seat !== this.seat || restart) this.rotated = mode === "bot" ? seat : 0;
    Object.assign(this.#current, { mode, level, seat, watchPaused });
    this.resume();
  }

  pause() {
    this.#paused = true;
    this.#generation++;
    this.#bot?.unregister();
    this.#search.cancel();
    this.busy = this.thinkingHint = false;
  }

  resume() {
    if (!this.#paused) return;
    this.#paused = false;
    this.#advance();
  }

  /** 走子时自动丢弃之前申请的提示。 */
  move(move) {
    if (this.#paused || this.busy) return;
    this.#search.cancel();
    this.game.submitAction(this.mode === "bot" ? this.seat : this.game.turn, move);
    this.#advance(true);
  }

  resign() {
    if (this.#paused) return;
    this.pause();
    this.game.resign(this.mode === "bot" ? this.seat : this.game.turn);
    this.resume();
  }

  undo() {
    this.pause();
    this.game.undo(this.mode === "bot" ? this.seat : null);
    this.resume();
  }

  /** 提示不能与 Bot 抢占同一工作线程。 */
  async hint() {
    if (this.busy || this.#paused || this.thinkingHint || !this.state.self.legalActions.length) return;
    const token = this.identity;
    this.thinkingHint = true;
    this.#callbacks.render();
    try {
      const move = await this.#search.run(this.state, "expert");
      if (move && token === this.identity) this.#callbacks.hint(move);
    } catch (error) { this.#callbacks.error(error); }
    finally {
      if (token === this.identity) {
        this.thinkingHint = false;
        this.#callbacks.render();
      }
    }
  }

  /** 共用读写端口保护异步决策，黑白棋自动停着时可以连续调度下一手。 */
  #advance(playSound = false) {
    this.thinkingHint = false;
    if (this.game.variant === "halma" && this.mode === "local") this.rotated = this.game.turn;
    this.busy = !this.game.finished && (this.mode === "watch" ? !this.watchPaused
      : this.mode === "bot" && this.game.turn !== this.seat);
    this.#callbacks.render(playSound);
    if (!this.busy) return;
    const generation = this.#generation;
    const bot = this.#bot = new BoardGameBotContainer({
      chooseAction: async state => {
        const started = performance.now();
        const move = await this.#search.run(state, this.level);
        const delay = MIN_BOT_MOVE_MS - (performance.now() - started);
        if (move && delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
        return move;
      },
    });
    bot.registerToGame(this.game, this.game.turn);
    void bot.takeTurn().then(moved => {
      bot.unregister();
      if (generation !== this.#generation || this.#paused) return;
      if (!moved) throw new Error("Bot 未能提交棋步。");
      this.#advance(true);
    }).catch(error => {
      bot.unregister();
      if (generation !== this.#generation) return;
      this.busy = false;
      this.#callbacks.render();
      this.#callbacks.error(error);
    });
  }
}
