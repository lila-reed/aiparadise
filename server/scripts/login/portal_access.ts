import type { SqliteDatabase } from '../../lilanode/server/scripts/sqlite/connection_types.js';
import { getSqliteManager, registerSqliteExtension } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';

const EXTENSION = 'portal_access';

/** 静态资源服务按已启用的入口生成管理清单，只有清单内的键可修改。 */
export interface PortalAccessGroup {
  /** 首页分组名称。 */
  title: string;
  /** 站内页面路径或外链的固定标识。 */
  entries: { key: string }[];
}

/** 只保存管理员明确指定的值。启动与数据库重置时同步重建内存索引。 */
function createPortalStore(db: SqliteDatabase) {
  const overrides = new Map<string, boolean>();
  return {
    initialize() {
      db.exec(`CREATE TABLE IF NOT EXISTS portal_access (
        entry_key TEXT PRIMARY KEY, allow_user INTEGER NOT NULL CHECK (allow_user IN (0, 1))
      )`);
      overrides.clear();
      const rows = db.prepare('SELECT entry_key, allow_user FROM portal_access').all() as
        { entry_key: string; allow_user: number }[];
      for (const row of rows) overrides.set(row.entry_key, row.allow_user === 1);
    },
    reset() {
      db.exec('DROP TABLE IF EXISTS portal_access');
      overrides.clear();
    },
    /** 首页与页面直访共享索引，无记录时由门户取配置默认值。 */
    get(key: string) {
      return overrides.get(key) ?? null;
    },
    /** 整批提交成功后再发布，null 表示移除覆盖。 */
    save(changes: Map<string, boolean | null>) {
      const remove = db.prepare('DELETE FROM portal_access WHERE entry_key = ?');
      const set = db.prepare('INSERT OR REPLACE INTO portal_access (entry_key, allow_user) VALUES (?, ?)');
      db.exec('BEGIN');
      try {
        for (const [key, value] of changes) {
          if (value === null) remove.run(key);
          else set.run(key, Number(value));
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      for (const [key, value] of changes) {
        if (value === null) overrides.delete(key);
        else overrides.set(key, value);
      }
    },
  };
}

registerSqliteExtension(EXTENSION, createPortalStore);

/** 只在服务启动完成后读取当前数据库。 */
export function portalStore() {
  return getSqliteManager().extension<ReturnType<typeof createPortalStore>>(EXTENSION);
}

/** 根据当前管理清单校验整个补丁，拒绝未知入口和非布尔值。 */
export function savePortalOverrides(groups: PortalAccessGroup[], input: unknown): boolean {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const keys = new Set(groups.flatMap(group => group.entries.map(entry => entry.key)));
  const changes = new Map<string, boolean | null>();
  for (const [key, value] of Object.entries(input)) {
    if (!keys.has(key) || (value !== null && typeof value !== 'boolean')) return false;
    changes.set(key, value);
  }
  if (!changes.size) return false;
  portalStore().save(changes);
  return true;
}
