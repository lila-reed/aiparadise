import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { MAX_MATCH_SEED, MAX_REPLAY_PLAYERS } from '../../../resources/scripts/common/match_protocol.js';
import { SNAKE01_MATCH } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { TANK_MAX_SEATS } from '../../../resources/scripts/common/games/tank/tank_protocol.js';
import toolFeedback from '../../../lilanode/server/config/agents/tool_feedback.json' with { type: 'json' };
import { TANK_SIMULATION_SCHEMA } from './tank_configuration.js';
import { readSnakeSimulation } from './snake_configuration.js';

const WORKER_EXEC_ARGS = ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON'];
const MAX_CONTROLLERS_PER_OWNER = 2;
const MAX_CONTROLLERS = 12;
const CONTROLLER_IDLE_MS = 90_000;
export const SNAPSHOT_MAX_BYTES = 256 * 1024;
const DECISION_MARGIN_MS = 1_000;
const SNAKE_GAME_URL = new URL('../../../resources/scripts/common/games/snake01/', import.meta.url);
const SNAKE_INTERFACE_URL = new URL(SNAKE01_MATCH.interfaceFile, SNAKE_GAME_URL);
const WORKER_URLS = {
  snake01: new URL('./snake_bot_worker.mjs', import.meta.url),
  tank: new URL('./tank_bot_worker.mjs', import.meta.url),
} as const;
type ArenaGame = keyof typeof WORKER_URLS;
type ArenaCommand = number | { turn: number; throttle: number; fire: boolean; use: boolean };
export class UnknownArenaController extends RangeError {}
interface PendingDecision { resolve(command: ArenaCommand): void; reject(error: Error): void; timer: NodeJS.Timeout }
interface Controller {
  id: string;
  owner: number;
  game: ArenaGame;
  settings: { turnTimeoutMs: number; workerTimeoutMs: number };
  worker: Worker;
  ready: boolean;
  closing: boolean;
  requestId: number;
  pending?: PendingDecision;
  idleTimer?: NodeJS.Timeout;
  destroying?: Promise<void>;
  readyResolve(): void;
  readyReject(error: Error): void;
}

/** 管理真人游戏页面使用的持久 Bot Worker，并隔离每名用户的控制器。 */
export class ArenaControllers {
  private readonly controllers = new Map<string, Controller>();
  private readonly opening = new Map<string, number>();
  private stopping = false;

  /** 加载已由调用方验证过的参赛源码，成功后保留其独立 QuickJS 堆。 */
  public async open(owner: number, game: ArenaGame, settings: object, source: string, seat: number, seed: number): Promise<{ id: string }> {
    if (this.stopping || !Number.isSafeInteger(owner) || owner < 1 || !Object.hasOwn(WORKER_URLS, game)
      || !Number.isSafeInteger(seat) || seat < 0 || seat >= (game === 'tank' ? TANK_MAX_SEATS : MAX_REPLAY_PLAYERS)
      || !Number.isSafeInteger(seed) || seed < 0 || seed > MAX_MATCH_SEED
      || typeof source !== 'string' || source.length === 0) throw new TypeError('参赛 Bot 配置无效');
    const ownerCount = [...this.controllers.values()].filter(controller => controller.owner === owner).length
      + [...this.opening.values()].filter(candidate => candidate === owner).length;
    if (this.controllers.size + this.opening.size >= MAX_CONTROLLERS || ownerCount >= MAX_CONTROLLERS_PER_OWNER) {
      throw new RangeError('当前 Bot 控制器数量已达上限');
    }
    const id = randomUUID();
    this.opening.set(id, owner);
    try {
      return await this.start(id, owner, game, settings, source, seat, seed);
    } finally {
      this.opening.delete(id);
    }
  }

  /** 预留资源后创建专用 Worker，准备完成前不向页面分发控制器编号。 */
  private async start(id: string, owner: number, game: ArenaGame, settings: object, source: string, seat: number, seed: number) {
    const parsed = game === 'snake01' ? readSnakeSimulation(settings) : TANK_SIMULATION_SCHEMA.parse(settings);
    const interfaceSource = game === 'snake01' ? await readFile(SNAKE_INTERFACE_URL, 'utf8') : undefined;
    if (this.stopping) throw new Error('控制器服务已关闭');
    const feedback = game === 'snake01' ? {
      invalidExport: toolFeedback.snake.invalidExport,
      nonNumericDirection: toolFeedback.snake.nonNumericDirection,
      invalidDirection: toolFeedback.snake.invalidDirection,
    } : undefined;
    const worker = new Worker(WORKER_URLS[game], {
      workerData: { operation: 'controller', game, settings: parsed, source, seat, seed, interfaceSource, feedback },
      env: {}, execArgv: WORKER_EXEC_ARGS,
      resourceLimits: { maxOldGenerationSizeMb: parsed.workerHeapLimitMb, maxYoungGenerationSizeMb: parsed.workerYoungGenerationLimitMb },
    });
    let readyResolve!: () => void;
    let readyReject!: (error: Error) => void;
    const readyPromise = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    const controller: Controller = {
      id, owner, game, settings: parsed, worker, ready: false, closing: false, requestId: 0,
      readyResolve, readyReject,
    };
    this.controllers.set(id, controller);
    this.opening.delete(id);
    worker.on('message', (message: { ready?: boolean; requestId?: number; ok?: boolean; command?: ArenaCommand }) => {
      if (controller.closing) return;
      if (message.ready === true) {
        controller.ready = true;
        controller.readyResolve();
        this.refreshIdle(controller);
        return;
      }
      if (message.ready === false) {
        controller.readyReject(new Error('参赛 Bot 初始化失败'));
        void this.destroy(controller);
        return;
      }
      const pending = controller.pending;
      if (!pending || message.requestId !== controller.requestId) return;
      clearTimeout(pending.timer);
      controller.pending = undefined;
      if (message.ok && (typeof message.command === 'number' || (message.command && typeof message.command === 'object'))) {
        pending.resolve(message.command);
        this.refreshIdle(controller);
      } else {
        pending.reject(new Error('参赛 Bot 决策失败'));
        void this.destroy(controller);
      }
    });
    worker.on('error', () => {
      controller.readyReject(new Error('参赛 Bot Worker 异常终止'));
      this.rejectPending(controller);
      void this.destroy(controller);
    });
    worker.on('exit', () => {
      if (controller.closing) return;
      controller.readyReject(new Error('参赛 Bot Worker 未返回结果'));
      this.rejectPending(controller);
      void this.destroy(controller);
    });
    const readyTimer = setTimeout(() => controller.readyReject(new Error('参赛 Bot 初始化超时')),
      Math.min(parsed.loadTimeoutMs + DECISION_MARGIN_MS, parsed.workerTimeoutMs));
    readyTimer.unref();
    try {
      await readyPromise;
      return { id };
    } catch {
      await this.destroy(controller);
      throw new Error('参赛 Bot 初始化失败');
    } finally {
      clearTimeout(readyTimer);
    }
  }

  /** 对一个控制器串行执行决策，且只在主线程与 Worker 间传递 JSON 状态和操作。 */
  public async decide(owner: number, game: ArenaGame, id: string, snapshot: unknown): Promise<{ command: ArenaCommand }> {
    const controller = this.requireController(owner, game, id);
    if (!controller.ready || controller.pending) throw new RangeError('Bot 控制器当前不可用');
    let serialized: string;
    try { serialized = JSON.stringify(snapshot); }
    catch { throw new TypeError('游戏状态无法序列化'); }
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > SNAPSHOT_MAX_BYTES) {
      throw new RangeError('游戏状态超出大小限制');
    }
    controller.requestId += 1;
    const requestId = controller.requestId;
    const timeout = Math.min(controller.settings.workerTimeoutMs, controller.settings.turnTimeoutMs + DECISION_MARGIN_MS);
    clearTimeout(controller.idleTimer);
    controller.idleTimer = undefined;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!controller.pending || controller.pending.timer !== timer) return;
        controller.pending = undefined;
        reject(new Error('参赛 Bot 决策超时'));
        void this.destroy(controller);
      }, timeout);
      timer.unref();
      controller.pending = { resolve: command => resolve({ command }), reject, timer };
      try { controller.worker.postMessage({ requestId, snapshot: serialized }); }
      catch {
        clearTimeout(timer);
        controller.pending = undefined;
        reject(new Error('参赛 Bot 决策失败'));
        void this.destroy(controller);
      }
    });
  }

  /** 关闭本人持有的指定游戏控制器。 */
  public async close(owner: number, game: ArenaGame, id: string): Promise<void> {
    await this.destroy(this.requireController(owner, game, id));
  }

  /** 服务停机时释放全部 QuickJS 实例。 */
  public async stop(): Promise<void> {
    this.stopping = true;
    await Promise.all([...this.controllers.values()].map(controller => this.destroy(controller)));
  }

  private requireController(owner: number, game: ArenaGame, id: string): Controller {
    const controller = this.controllers.get(id);
    if (!controller || controller.owner !== owner || controller.game !== game) throw new UnknownArenaController('未知 Bot 控制器');
    return controller;
  }

  private refreshIdle(controller: Controller): void {
    clearTimeout(controller.idleTimer);
    controller.idleTimer = setTimeout(() => { void this.destroy(controller); }, CONTROLLER_IDLE_MS);
    controller.idleTimer.unref();
  }

  private rejectPending(controller: Controller): void {
    const pending = controller.pending;
    if (!pending) return;
    clearTimeout(pending.timer);
    controller.pending = undefined;
    pending.reject(new Error('参赛 Bot Worker 已关闭'));
  }

  private destroy(controller: Controller): Promise<void> {
    if (controller.destroying) return controller.destroying;
    controller.closing = true;
    if (!controller.ready) controller.readyReject(new Error('参赛 Bot 尚未就绪，控制器已关闭'));
    this.controllers.delete(controller.id);
    clearTimeout(controller.idleTimer);
    this.rejectPending(controller);
    controller.destroying = controller.worker.terminate().then(() => undefined);
    return controller.destroying;
  }
}

export type { ArenaCommand, ArenaGame };
