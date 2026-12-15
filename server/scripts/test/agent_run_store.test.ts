import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { SqliteDatabase } from '../../lilanode/server/scripts/sqlite/connection_types.js';
import { AgentRunStore } from '../../lilanode/server/scripts/sqlite/agent_run_store.js';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3') as new (path: string) => SqliteDatabase;

test('迁移旧任务表、保存参数快照并随用户删除任务和事件', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`PRAGMA foreign_keys = ON;
      CREATE TABLE users(id INTEGER PRIMARY KEY);
      INSERT INTO users(id) VALUES (1);
      CREATE TABLE agent_runs (
        id TEXT PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        ai_user_id INTEGER NOT NULL, ai_name TEXT NOT NULL, game TEXT NOT NULL, model TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued', result TEXT, source_hash TEXT, error TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);
    const store = new AgentRunStore(db);
    store.initialize();
    store.initialize();
    store.createAgentRun('run-1', 1, 7, 'AI', 'snake01', 'model', 'ai-user', '{"seed":1}');
    store.appendAgentEvent('run-1', 'queued', { status: 'queued' });

    assert.equal(store.findAgentRun('run-1', 1)?.ai_username, 'ai-user');
    assert.equal(store.findAgentRunInput('run-1', 1), '{"seed":1}');
    assert.equal(store.listAgentRuns(1, 0, 10).length, 1);
    assert.equal(store.listAgentEvents('run-1', 0, 10).length, 1);

    db.prepare('DELETE FROM users WHERE id = ?').run(1);
    assert.equal((db.prepare('SELECT COUNT(*) AS count FROM agent_runs').get() as { count: number }).count, 0);
    assert.equal((db.prepare('SELECT COUNT(*) AS count FROM agent_run_events').get() as { count: number }).count, 0);
  } finally {
    db.close();
  }
});

test('任务表保留剩余时间，批量创建失败时回滚全部席位', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`PRAGMA foreign_keys = ON;
      CREATE TABLE users(id INTEGER PRIMARY KEY);
      INSERT INTO users(id) VALUES (1);
    `);
    const store = new AgentRunStore(db);
    store.initialize();
    assert.ok((db.prepare('PRAGMA table_info(agent_runs)').all() as Array<{ name: string }>).some(({ name }) => name === 'remaining_ms'));
    assert.throws(() => store.createAgentRuns([
      ['run-1', 1, 7, 'AI', 'snake01', 'model'],
      ['run-1', 1, 7, 'AI', 'snake01', 'model'],
    ], [{ status: 'queued' }, { status: 'queued' }]));
    assert.equal((db.prepare('SELECT COUNT(*) AS count FROM agent_runs').get() as { count: number }).count, 0);
  } finally {
    db.close();
  }
});
