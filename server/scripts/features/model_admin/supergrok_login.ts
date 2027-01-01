import { randomUUID } from 'node:crypto';
import type { SuperGrok } from '../../../lilanode/server/scripts/model_access/supergrok.js';
import { XaiOAuthError, type XaiTokens } from '../../../lilanode/server/scripts/model_access/xai_oauth.js';

/** 新连接使用别名，失效连接只允许原地重新授权。 */
type Target = { name: string } | { provider: string };
type LoginStatus = { state: 'starting' | 'success' }
  | { state: 'waiting'; url: string; code: string; expiresAt: number }
  | { state: 'failed'; message: string };

/** 令牌只在服务器内存中等待发起人确认，永远不作为任务状态返回。 */
interface Task {
  adminId: number;
  target: Target;
  status: LoginStatus;
  controller: AbortController;
  timer: NodeJS.Timeout;
  tokens?: XaiTokens;
}

const IDLE_MS = 2 * 60_000;
const FAILURE = '无法完成 xAI 授权，请检查服务器网络和订阅状态后重试。';

/** 普通用户或其他管理员都不能读取、提交或取消此授权。 */
export class SuperGrokLogin {
  private readonly tasks = new Map<string, Task>();

  constructor(private readonly accounts: SuperGrok) {}

  /** 浏览器只轮询本站，xAI 轮询频率由授权服务器给出的间隔决定。 */
  start(adminId: number, target: Target) {
    if ([...this.tasks.values()].some(task => task.adminId === adminId)) return undefined;
    const id = randomUUID();
    const task: Task = {
      adminId, target, status: { state: 'starting' }, controller: new AbortController(),
      timer: setTimeout(() => this.cancel(adminId, id), IDLE_MS).unref(),
    };
    this.tasks.set(id, task);
    void this.accounts.oauth.login(code => {
      task.status = { state: 'waiting', ...code };
    }, task.controller.signal).then(tokens => {
      if (task.controller.signal.aborted) return this.discard(tokens);
      task.tokens = tokens;
      task.status = { state: 'success' };
    }, error => {
      const code = error instanceof XaiOAuthError ? error.code : undefined;
      const message = code === 'denied' ? '已拒绝 xAI 授权。'
        : code === 'expired' ? '设备码已过期，请重新登录。'
        : code === 'invalid_client' ? 'xAI 未接受此 OAuth 客户端，请检查客户端配置。' : FAILURE;
      task.status = { state: 'failed', message };
    });
    return id;
  }

  /** 仅经管理接口重新鉴权的发起人能将临时凭证写入数据库。 */
  status(adminId: number, id: string): LoginStatus | undefined {
    const task = this.tasks.get(id);
    if (!task || task.adminId !== adminId) return undefined;
    task.timer.refresh();
    if (task.tokens) {
      try {
        this.accounts.connect(task.target, task.tokens);
        task.tokens = undefined;
      } catch {
        task.status = { state: 'failed', message: '未能保存 SuperGrok 连接，请刷新后重试。' };
      }
    }
    if (task.status.state === 'success' || task.status.state === 'failed') this.cancel(adminId, id);
    return task.status;
  }

  /** 超时、取消或停机时终止网络请求，同时清理刚完成但未确认的凭据。 */
  cancel(adminId: number, id: string) {
    const task = this.tasks.get(id);
    if (!task || task.adminId !== adminId) return false;
    clearTimeout(task.timer);
    this.tasks.delete(id);
    task.controller.abort();
    if (task.tokens) void this.discard(task.tokens);
    return true;
  }

  stop() {
    for (const [id, task] of this.tasks) this.cancel(task.adminId, id);
  }

  private async discard(tokens: XaiTokens) {
    try { await this.accounts.oauth.revoke(tokens.refreshToken); }
    catch { /* 从未持久化的登录即使撤销失败也不再使用。 */ }
  }
}
