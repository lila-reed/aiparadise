import { Worker } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import type { AgentWorkspace } from './agent_workspace.js';
import type { DecisionTime } from './decision_time.mjs';

const WORKER_EXEC_ARGS = ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON'];

/** 每个游戏的模拟进程都受这几项宿主限制。 */
interface WorkerLimits {
  workerTimeoutMs: number;
  workerHeapLimitMb: number;
  workerYoungGenerationLimitMb: number;
  /** 联机客户端可在强制终止之前，短暂处理退出房间和断开连接。 */
  cleanupTimeoutMs?: number;
  /** 仅在宿主端接收单调递增的帧号，不向订阅端转发任何席位的视图。 */
  onProgress?: (tick: number) => void;
  /** 可选扩展仅接收宿主逐项许可的部署变量。 */
  workerEnv?: Record<string, string>;
  /** 游戏适配器自行核对当前正式房间的描述。 */
  onLive?: (room: unknown) => void;
  /** 仅供比赛发起者查看的本席经济和战斗统计。 */
  onStats?: (stats: unknown) => void;
  /** 完成一局即交给宿主落盘。整批失败时仍保留已经接收的局。 */
  onBenchmark?: (game: BenchmarkGame) => Promise<void>;
}

/** 由服务器查证的 Bot 账户信息。旧任务可能只保存了昵称。 */
interface MatchPlayerIdentity {
  username?: string;
  nickname: string;
}
/** 对局概要与可下载回放。 */
interface MatchResult {
  summary: Record<string, unknown>;
  replay: Record<string, unknown>;
}
/** 由比赛调度器验证的参赛者与源码。 */
interface CompetitionBot extends MatchPlayerIdentity {
  /** 录像和比赛结果共用的席位 ID。 */
  playerId: string;
  /** 从归档读取并核对哈希的提交源码。 */
  source: string;
}
/** Agent 用于迭代和验收的测评结果。 */
interface BenchmarkResult {
  passed: boolean;
  report: string;
}

/** 每场训练按出生位记录耗时，录像保存在当前选手工作区。 */
interface BenchmarkMatch {
  replayId: string;
  result: '胜' | '负' | '平';
  /** 本次训练选手的出生位下标，系统单独对照没有选手。 */
  candidateSeat: number | null;
  decisions?: (DecisionTime | null)[];
}

interface BenchmarkGame {
  summary: { decisions?: (DecisionTime | null)[] };
  replay: object;
  result: BenchmarkMatch['result'];
  candidateSeat: number | null;
}

/** 保存原生录像后才发布索引，不向模型传输录像或耗时直方图。 */
export async function saveBenchmarkGame({ summary, replay, result, candidateSeat }: BenchmarkGame,
  workspace?: AgentWorkspace, onGame?: (item: object) => Promise<void>): Promise<BenchmarkMatch> {
  const replayId = randomUUID();
  if (workspace) await workspace.writeReplay(replayId, replay);
  const match = { replayId, result, candidateSeat, decisions: summary.decisions };
  if (workspace) await onGame?.(match);
  return match;
}

/** Worker 默认使用空环境。参赛脚本仅在独立的 QuickJS 实例中执行。 */
export function runSimulationWorker<T>(url: URL, workerData: object, settings: WorkerLimits, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(url, { workerData, env: settings.workerEnv ?? {}, execArgv: WORKER_EXEC_ARGS,
      resourceLimits: { maxOldGenerationSizeMb: settings.workerHeapLimitMb, maxYoungGenerationSizeMb: settings.workerYoungGenerationLimitMb } });
    const timer = setTimeout(() => cancel(new Error('对局执行超过总时限')), settings.workerTimeoutMs);
    const abort = () => cancel(new Error('对局已取消'));
    let settled = false;
    let pending = Promise.resolve();
    let saveError: Error | undefined;
    let cancelled: Error | undefined;
    let cleanup: ReturnType<typeof setTimeout> | undefined;
    function cancel(reason: Error) {
      if (settled || cancelled) return;
      if (!settings.cleanupTimeoutMs) return finish(reason);
      cancelled = reason;
      worker.postMessage('abort');
      cleanup = setTimeout(() => finish(reason), settings.cleanupTimeoutMs);
    }
    /** 完成并清理计时器，结束 Worker 后才释放上层测试额度。 */
    function finish(error?: Error, result?: T): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(cleanup);
      signal.removeEventListener('abort', abort);
      void Promise.all([worker.terminate(), pending]).then(() => {
        if (saveError || cancelled || error) reject(saveError ?? cancelled ?? error);
        else resolve(result as T);
      }, reject);
    }
    signal.addEventListener('abort', abort, { once: true });
    worker.on('message', (message: { ok: boolean; value?: T; error?: string } | { progressTick: number } | { live: unknown } | { stats: unknown } | { benchmark: BenchmarkGame }) => {
      if ('benchmark' in message) {
        if (!settled && settings.onBenchmark) {
          pending = pending.then(async () => {
            if (!saveError) await settings.onBenchmark!(message.benchmark);
          }).catch(error => {
            saveError = error instanceof Error ? error : new Error('保存训练录像失败');
            finish(saveError);
          });
        }
        return;
      }
      if ('stats' in message) {
        if (!settled && !cancelled) settings.onStats?.(message.stats);
        return;
      }
      if ('live' in message) {
        if (!settled && !cancelled) settings.onLive?.(message.live);
        return;
      }
      if ('progressTick' in message) {
        if (!settled && !cancelled && Number.isSafeInteger(message.progressTick)) settings.onProgress?.(message.progressTick);
        return;
      }
      finish(message.ok ? undefined : new Error(message.error), message.value);
    });
    worker.once('error', () => finish(new Error('对局执行器异常终止')));
    worker.once('exit', () => finish(new Error('对局执行器未返回结果')));
    if (signal.aborted) abort();
  });
}

export type { MatchPlayerIdentity, BenchmarkResult, BenchmarkMatch, MatchResult, CompetitionBot };
