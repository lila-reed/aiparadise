import type { IncomingMessage } from 'node:http';
import type { LoginManager, HTTPResponse } from './login_manager.js';
import { getLoginManager } from './login_manager.js'
import { getSqliteManager, type SqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { getLogManager } from '../../lilanode/server/scripts/utility/log_manager.js';

const LOG_SOURCE_FILE = 'admin_operation_manager.ts';

/** 处理不直接涉及单个用户账户的管理员操作。 */
class AdminOperationManager {
  private readonly loginManager: LoginManager;
  private readonly sqliteManager: SqliteManager;

  /** 接收由服务器创建的 SQLite 访问实例。 */
  public constructor() {
    this.loginManager = getLoginManager()
    this.sqliteManager = getSqliteManager();
  }

  /** 校验管理员身份后清空并重新初始化数据库。 */
  public handleResetDatabaseRequest(request: IncomingMessage): HTTPResponse {
    const deniedResponse = this.loginManager.authorizeAdminRequest(request);
    if (deniedResponse !== undefined) return deniedResponse;
    const logManager = getLogManager();
    logManager.warn(LOG_SOURCE_FILE, '管理员已发起数据库重置');
    try {
      this.sqliteManager.resetDatabase();
      this.loginManager.ensureConfiguredSuperAdministrators();
      return this.loginManager.createAdminOperationResponse({ success: true });
    } catch (error) {
      logManager.error(LOG_SOURCE_FILE, '管理员重置数据库失败', { error });
      return this.loginManager.createAdminOperationErrorResponse();
    }
  }

  /** 校验管理员身份后返回服务器停机请求成功响应。 */
  public handleServerShutdownRequest(request: IncomingMessage): HTTPResponse {
    const deniedResponse = this.loginManager.authorizeAdminRequest(request);
    if (deniedResponse !== undefined) return deniedResponse;
    getLogManager().warn(LOG_SOURCE_FILE, '管理员停机请求已获授权');
    return this.loginManager.createAdminOperationResponse({ success: true });
  }
}

let adminOperationManager: AdminOperationManager | undefined;

/** 初始化唯一管理员操作管理器。 */
function initializeAdminOperationManager(): void {
  if (adminOperationManager !== undefined) throw new Error('AdminOperationManager has already been initialized');
  adminOperationManager = new AdminOperationManager();
  getLogManager().info(LOG_SOURCE_FILE, '管理员操作管理器已就绪');
}

/** 获取已初始化的管理员操作管理器。 */
function getAdminOperationManager(): AdminOperationManager {
  if (adminOperationManager === undefined) throw new Error('AdminOperationManager has not been initialized');
  return adminOperationManager;
}

export { initializeAdminOperationManager, getAdminOperationManager };
