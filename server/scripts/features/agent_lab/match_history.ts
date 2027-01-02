import { getSqliteManager, registerSqliteExtension } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import type { SqliteDatabase } from '../../../lilanode/server/scripts/sqlite/connection_types.js';
import type { AgentMatchRow } from '../../../lilanode/server/scripts/sqlite/agent_run_store.js';
import { AGENT_EVENT, AGENT_RUN_STATUS } from '../../../resources/scripts/common/agent_lab_protocol.js';
import type { CompetitionGame } from './match_archive.js';
import { RA2_GAME } from '../../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { CUP_GAME } from './ra2_cup_field.js';

const EXTENSION = 'agent_match_history';
/** 中场任务单独归档，避免一位选手多次改稿抬高报名人数。 */
export const TRAINING_GAME = 'training-game';
export const RA2_REVISION = 'ra2_revision';
interface Labels { title: string; category: string; stopped: number }

/** 按发起人和游戏先过滤再分页。仅读取原有任务，不为第二个游戏复制任务表。 */
function createMatchHistory(db: SqliteDatabase) {
  // 扩展比 agent_runs 更早初始化，首次查询时再编译，重置数据库时清除引用。
  let statement: ReturnType<SqliteDatabase['prepare']> | undefined;
  return {
    initialize() {
      db.exec(`CREATE TABLE IF NOT EXISTS ra2_match_labels (
        owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, game TEXT NOT NULL, id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        title TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '', stopped INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(owner, game, id))`);
    },
    reset() { statement = undefined; db.exec('DROP TABLE IF EXISTS ra2_match_labels'); },
    labels(owner: number, game: string, id: string): Labels {
      const row = db.prepare('SELECT title, category, stopped FROM ra2_match_labels WHERE owner=? AND game=? AND id=?')
        .get(owner, game, id) as Labels | undefined;
      return row ?? { title: '', category: '', stopped: 0 };
    },
    /** 标签仅保存用户显示文本，不参与文件定位。 */
    edit(owner: number, game: string, id: string, change: Partial<Labels>) {
      const next = { ...this.labels(owner, game, id), ...change };
      db.prepare(`INSERT INTO ra2_match_labels(owner, game, id, title, category, stopped) VALUES(?,?,?,?,?,?)
        ON CONFLICT(owner, game, id) DO UPDATE SET title=excluded.title, category=excluded.category, stopped=excluded.stopped`)
        .run(owner, game, id, next.title, next.category, next.stopped);
      return next;
    },
    categories(owner: number, game: string) {
      const rows = db.prepare("SELECT DISTINCT category FROM ra2_match_labels WHERE owner=? AND game=? AND category<>'' ORDER BY category")
        .all(owner, game) as { category: string }[];
      return rows.map(row => row.category);
    },
    /** 恢复原任务和事件链。仅同一场未提交的席位可重新排队。 */
    resumeOpening(owner: number, id: string, runs: string[], game: CompetitionGame) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const reset = db.prepare(`UPDATE agent_runs SET status=?, error=NULL, result=NULL, updated_at=CURRENT_TIMESTAMP
          WHERE owner_id=? AND game=? AND match_id=? AND id=? AND status IN (?,?) AND source_hash IS NULL`);
        for (const run of runs) {
          const { changes } = reset.run(AGENT_RUN_STATUS.queued, owner, game, id, run,
            AGENT_RUN_STATUS.interrupted, AGENT_RUN_STATUS.failed);
          if (Number(changes) !== 1) throw new Error('该席位的交卷状态已改变');
        }
        if (game === RA2_GAME) this.edit(owner, game, id, { stopped: 0 });
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    /** 意外退出时恢复最近的净用时。 */
    saveClock(id: string, remaining: number) {
      db.prepare('UPDATE agent_runs SET remaining_ms=? WHERE id=? AND status=?')
        .run(remaining, id, AGENT_RUN_STATUS.running);
    },
    /** 仅取次数、战报以及实际成功的陪练设置，跳过推理文本与模型生成的源码。 */
    openingEvents(run: string, trainingTool: string) {
      return db.prepare(`SELECT type, CASE WHEN type=? THEN json_object('toolName',json_extract(data,'$.toolName'))
        ELSE data END AS data FROM agent_run_events WHERE run_id=?
        AND (type IN (?,?,?) OR (type=? AND json_extract(data,'$.toolName')=?)) ORDER BY id`)
        .all(AGENT_EVENT.toolCall, run, AGENT_EVENT.toolCall, AGENT_EVENT.benchmark, TRAINING_GAME, AGENT_EVENT.toolResult, trainingTool) as { type: string; data: string }[];
    },
    /** 按回放 ID 合并实时落盘的训练局和早期按批保存的战报。 */
    trainingGames(run: string) {
      const rows = db.prepare('SELECT type,data FROM agent_run_events WHERE run_id=? AND type IN (?,?) ORDER BY id')
        .all(run, TRAINING_GAME, AGENT_EVENT.benchmark) as { type: string; data: string }[];
      const games = new Map<string, unknown>();
      for (const row of rows) {
        const data = JSON.parse(row.data);
        for (const item of row.type === TRAINING_GAME ? [data] : data.matches ?? []) {
          if (item.replayId && !games.has(item.replayId)) games.set(item.replayId, item);
        }
      }
      return [...games.values()];
    },
    /** 只移除本人的这一场及其改稿任务。事件由外键级联删除。 */
    remove(owner: number, game: string, id: string) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('DELETE FROM agent_runs WHERE owner_id=? AND game IN (?,?) AND match_id=?')
          .run(owner, game, game === RA2_GAME ? RA2_REVISION : game, id);
        db.prepare('DELETE FROM ra2_match_labels WHERE owner=? AND game=? AND id=?').run(owner, game, id);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    /** 新杯赛建档即登记，兼容旧杯赛只用 Agent 记录作为索引的情况。 */
    cups(owner: number, offset: number, limit: number, category: string | null) {
      return db.prepare(`WITH known AS (
        SELECT match_id AS id, MIN(created_at) AS createdAt FROM agent_runs
          WHERE owner_id=? AND game=? AND match_id IS NOT NULL GROUP BY match_id
        UNION ALL SELECT id, created_at FROM ra2_match_labels WHERE owner=? AND game=?
      )
      SELECT known.id, MIN(known.createdAt) AS createdAt FROM known
        LEFT JOIN ra2_match_labels AS labels ON labels.owner=? AND labels.game=? AND labels.id=known.id
        WHERE (? = 0 OR COALESCE(labels.category, '')=?)
        GROUP BY known.id ORDER BY createdAt DESC, known.id DESC LIMIT ? OFFSET ?`)
        .all(owner, CUP_GAME, owner, CUP_GAME, owner, CUP_GAME, Number(category !== null), category ?? '', limit, offset) as { id: string; createdAt: string }[];
    },
    list(owner: number, game: CompetitionGame, offset: number, limit: number, category: string | null = null) {
      const { queued, running, completed, failed, interrupted } = AGENT_RUN_STATUS;
      statement ??= db.prepare(`
        SELECT match_id AS id, MIN(created_at) AS createdAt, COUNT(*) AS playerCount,
          GROUP_CONCAT(ai_name, '、' ORDER BY rowid) AS names,
          GROUP_CONCAT(ai_user_id, ',' ORDER BY rowid) AS playerIds,
          COUNT(*) FILTER (WHERE status IN (?, ?)) AS activeCount,
          COUNT(*) FILTER (WHERE status = ?) AS completedCount,
          COUNT(*) FILTER (WHERE status IN (?, ?)) AS failedCount
        FROM agent_runs WHERE owner_id = ? AND game = ? AND match_id IS NOT NULL
          AND (? = 0 OR COALESCE((SELECT category FROM ra2_match_labels AS labels
            WHERE labels.owner=agent_runs.owner_id AND labels.game=agent_runs.game AND labels.id=agent_runs.match_id),'') = ?)
        GROUP BY match_id ORDER BY MAX(rowid) DESC LIMIT ? OFFSET ?
      `);
      return statement.all(queued, running, completed, failed, interrupted, owner, game,
        Number(category !== null), category ?? '', limit, offset) as (AgentMatchRow & { names: string; playerIds: string })[];
    },
  };
}
registerSqliteExtension(EXTENSION, createMatchHistory);

/** 获取当前库的游戏比赛查询器。 */
export function matchHistory() {
  return getSqliteManager().extension<ReturnType<typeof createMatchHistory>>(EXTENSION);
}
