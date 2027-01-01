import { AgentCountdown } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_countdown.js';

/** 分阶段编程的硬时限独立于模型请求，训练排队、模拟和保存录像时停表。 */
export class CompetitionClock extends AgentCountdown {
  private alarm?: NodeJS.Timeout;
  private readonly deadline = new AbortController();
  private waitingSince?: number;
  private excluded = 0;
  private closed = false;

  constructor(seconds: number, private readonly monotonic = () => performance.now()) {
    super(seconds, monotonic);
    this.arm();
  }

  /** 正在生成的请求、排队中的工具和退避重试共用此信号。 */
  get signal() { return this.deadline.signal; }

  /** 已豁免的联机排队、对战、录像校验和写盘时间。 */
  get pausedMs() {
    return Math.round(this.excluded + (this.waitingSince === undefined ? 0 : this.monotonic() - this.waitingSince));
  }

  /** 定时器精度变化时再核对单调时钟，禁止事件循环繁忙时迟到的提交。 */
  check() {
    if (!this.snapshot().remainingMs) this.deadline.abort(new Error('比赛编程时间已用完'));
    this.signal.throwIfAborted();
  }

  private arm() {
    clearTimeout(this.alarm);
    if (this.closed || this.snapshot().paused) return;
    const ms = this.snapshot().remainingMs;
    if (!ms) this.deadline.abort(new Error('比赛编程时间已用完'));
    else this.alarm = setTimeout(() => this.arm(), ms);
  }

  /** 并发模拟只暂停一次，直到最后一份战报可读才恢复。 */
  async simulate<T>(work: () => Promise<T>): Promise<T> {
    this.check();
    if (!this.beginTool(false)) throw new Error('本次编程已经结束');
    this.waitingSince ??= this.monotonic();
    clearTimeout(this.alarm);
    try { return await work(); }
    finally {
      this.finishTool();
      if (!this.snapshot().paused) this.endWait();
      this.arm();
    }
  }

  private endWait() {
    if (this.waitingSince !== undefined) this.excluded += this.monotonic() - this.waitingSince;
    this.waitingSince = undefined;
  }

  /** 提前交卷或强制结束后冻结计时。 */
  override stop() {
    this.closed = true;
    clearTimeout(this.alarm);
    this.endWait();
    return super.stop();
  }
}
