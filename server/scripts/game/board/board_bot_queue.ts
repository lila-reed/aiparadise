import { Worker } from 'node:worker_threads';
import type { BoardGame } from '../../../resources/scripts/common/games/board/board_game.js';

const BOT_FILE = new URL('board_bot_worker.mjs', import.meta.url);
const JOB_LIMIT_MS = 8_000;
const CONCURRENCY = 2;
type Move = Parameters<BoardGame['submitAction']>[1];

/** 工作线程只获得公开局面和服务端已验证的档位，不传递用户会话。 */
interface Search {
  variant: string;
  level: string;
  position: object;
}

/** 有界并发的本地引擎队列。等待中的任务可随房间销毁，运行中的任务可直接终止。 */
export class BoardBotQueue {
  private readonly pending = new Set<() => void>();
  private active = 0;

  /** 每次调用均配一个房间级取消信号。取消后不再提交本手。 */
  search(input: Search, signal: AbortSignal): Promise<Move | null> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return resolve(null);
      let timer: NodeJS.Timeout | undefined;
      let worker: Worker | undefined;
      let finished = false;
      const finish = (move: Move | null, error?: Error) => {
        if (finished) return;
        finished = true;
        signal.removeEventListener('abort', cancel);
        clearTimeout(timer);
        this.pending.delete(start);
        if (worker) void worker.terminate();
        if (error) reject(error);
        else resolve(move);
      };
      const cancel = () => finish(null);
      const start = () => {
        try {
          worker = new Worker(BOT_FILE, { workerData: input, env: {}, execArgv: ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON'] });
          this.active++;
          worker.once('message', (move: Move) => finish(move));
          worker.once('error', error => finish(null, error instanceof Error ? error : new Error('棋局搜索出错。')));
          // 等线程真正退出才复用并发名额。批量关房时不会又启动已排队的搜索。
          worker.once('exit', () => {
            this.active--;
            worker = undefined;
            if (!finished) finish(null, new Error('搜索进程提前退出。'));
            this.schedule();
          });
          timer = setTimeout(() => finish(null, new Error('搜索超时。')), JOB_LIMIT_MS);
          timer.unref();
        } catch (cause) {
          finish(null, cause instanceof Error ? cause : new Error('无法启动棋局搜索。'));
        }
      };
      signal.addEventListener('abort', cancel, { once: true });
      this.pending.add(start);
      this.schedule();
    });
  }

  /** 按请求顺序给不同房间分配可用工作线程。 */
  private schedule(): void {
    while (this.pending.size && this.active < CONCURRENCY) {
      const start = this.pending.values().next().value!;
      this.pending.delete(start);
      start();
    }
  }
}
