import { getSqliteManager, registerSqliteExtension } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import type { SqliteDatabase } from '../../../lilanode/server/scripts/sqlite/connection_types.js';
import { SUBSCRIPTION_PREFIX } from '../../../lilanode/server/scripts/model_access/model_routes.js';

const EXTENSION = 'subscription_removals';

/** 本机订阅来自服务器配置，单独记住管理员已删除的失效条目。 */
function createRemovals(db: SqliteDatabase) {
  return {
    initialize() {
      db.exec('CREATE TABLE IF NOT EXISTS removed_local_subscriptions (id TEXT PRIMARY KEY)');
    },
    reset() {
      db.exec('DROP TABLE IF EXISTS removed_local_subscriptions');
    },
    /** 恢复登录后重新展示，下次失效时允许管理员再次清理。 */
    visible(id: string, available: boolean) {
      if (!db.prepare('SELECT 1 FROM removed_local_subscriptions WHERE id = ?').get(id)) return true;
      if (!available) return false;
      db.prepare('DELETE FROM removed_local_subscriptions WHERE id = ?').run(id);
      return true;
    },
    /** 只移除本站的模型绑定，保留本机账户与凭据。 */
    remove(id: string) {
      db.exec('BEGIN');
      try {
        db.prepare('INSERT OR IGNORE INTO removed_local_subscriptions(id) VALUES (?)').run(id);
        db.prepare('DELETE FROM model_routes WHERE provider = ?').run(SUBSCRIPTION_PREFIX + id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

registerSqliteExtension(EXTENSION, createRemovals);

/** 取得当前数据库的本机订阅删除记录。 */
export function subscriptionRemovals() {
  return getSqliteManager().extension<ReturnType<typeof createRemovals>>(EXTENSION);
}
