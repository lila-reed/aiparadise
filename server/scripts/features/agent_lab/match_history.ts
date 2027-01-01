import { getSqliteManager, registerSqliteExtension } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import type { SqliteDatabase } from '../../../lilanode/server/scripts/sqlite/connection_types.js';
import type { AgentMatchRow } from '../../../lilanode/server/scripts/sqlite/agent_run_store.js';
import { AGENT_RUN_STATUS } from '../../../resources/scripts/common/agent_lab_protocol.js';
import type { CompetitionGame } from './match_archive.js';
import type { CUP_GAME } from './ra2_cup_field.js';

const EXTENSION = 'agent_match_history';

/** 按发起人和游戏先过滤再分页。仅读取原有任务，不为第二个游戏复制任务表。 */
function createMatchHistory(db: SqliteDatabase) {
  // 扩展比 agent_runs 更早初始化，首次查询时再编译，重置数据库时清除引用。
  let statement: ReturnType<SqliteDatabase['prepare']> | undefined;
  return {
    reset() { statement = undefined; },
    list(owner: number, game: CompetitionGame | typeof CUP_GAME, offset: number, limit: number) {
      const { queued, running, completed, failed, interrupted } = AGENT_RUN_STATUS;
      statement ??= db.prepare(`
        SELECT match_id AS id, MIN(created_at) AS createdAt, COUNT(*) AS playerCount,
          GROUP_CONCAT(ai_name, '、' ORDER BY rowid) AS names,
          COUNT(*) FILTER (WHERE status IN (?, ?)) AS activeCount,
          COUNT(*) FILTER (WHERE status = ?) AS completedCount,
          COUNT(*) FILTER (WHERE status IN (?, ?)) AS failedCount
        FROM agent_runs WHERE owner_id = ? AND game = ? AND match_id IS NOT NULL
        GROUP BY match_id ORDER BY MAX(rowid) DESC LIMIT ? OFFSET ?
      `);
      return statement.all(queued, running, completed, failed, interrupted, owner, game, limit, offset) as (AgentMatchRow & { names: string })[];
    },
  };
}
registerSqliteExtension(EXTENSION, createMatchHistory);

/** 获取当前库的游戏比赛查询器。 */
export function matchHistory() {
  return getSqliteManager().extension<ReturnType<typeof createMatchHistory>>(EXTENSION);
}
