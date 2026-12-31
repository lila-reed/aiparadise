import { Worker } from 'node:worker_threads';

const WORKER_EXEC_ARGS = ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON'];

/** 每个游戏的模拟进程都受这几项宿主限制。 */
interface WorkerLimits {
  workerTimeoutMs: number;
  workerHeapLimitMb: number;
  workerYoungGenerationLimitMb: number;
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

/** 在无宿主环境变量的 Worker 中运行真实引擎及受限 QuickJS 实例。 */
export function runSimulationWorker<T>(url: URL, workerData: object, settings: WorkerLimits, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(url, { workerData, env: {}, execArgv: WORKER_EXEC_ARGS,
      resourceLimits: { maxOldGenerationSizeMb: settings.workerHeapLimitMb, maxYoungGenerationSizeMb: settings.workerYoungGenerationLimitMb } });
    const timer = setTimeout(() => finish(new Error('对局执行超过总时限')), settings.workerTimeoutMs);
    const abort = () => finish(new Error('对局已取消'));
    let settled = false;
    /** 完成并清理计时器，结束 Worker 后才释放上层测试额度。 */
    function finish(error?: Error, result?: T): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      void worker.terminate().then(() => {
        if (error) reject(error);
        else resolve(result as T);
      }, reject);
    }
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', (message: { ok: boolean; value?: T; error?: string }) =>
      finish(message.ok ? undefined : new Error(message.error), message.value));
    worker.once('error', () => finish(new Error('对局执行器异常终止')));
    worker.once('exit', () => finish(new Error('对局执行器未返回结果')));
    if (signal.aborted) abort();
  });
}

export type { MatchPlayerIdentity, BenchmarkResult, MatchResult, CompetitionBot };
