import { z } from 'zod';
import { ASR_MODELS, ASR_REGIONS } from '../../../resources/scripts/common/model_admin_protocol.js';
import { createQwenRecognition } from '../../../lilanode/server/scripts/speech/recognition.js';
import type { QwenRecognitionFormat, QwenRecognitionModel, QwenRecognitionRegion } from '../../../lilanode/server/scripts/speech/recognition.js';
import { EUserRole } from '../../../lilanode/server/scripts/sqlite/user.data.js';
import { getSqliteManager, registerSqliteExtension } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';

const EXTENSION = 'asr_admin';
const KEY_PROVIDER = 'internal:asr:qwen';
const ASR_MODEL = z.enum(ASR_MODELS);
const ASR_REGION = z.enum(ASR_REGIONS);
const NAME = z.string().trim().min(1).max(64).regex(/^[^\x00-\x1f\x7f]+$/);
const API_KEY = z.string().trim().min(1).max(8192).regex(/^[!-~]+$/);
const DNS_LABEL = z.string().min(1).max(63).regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/);
const ID = /^[1-9]\d*$/;
const CREATE = z.strictObject({ name: NAME, model: ASR_MODEL, region: ASR_REGION, workspaceId: DNS_LABEL, apiKey: API_KEY });
const UPDATE = CREATE.partial({ apiKey: true });

/** 识别连接只引用模型密钥库编号，密钥本身不落入业务表。 */
interface ASRRow {
  id: number;
  name: string;
  model: QwenRecognitionModel;
  region: QwenRecognitionRegion;
  workspace_id: string;
  key_id: number;
}
const CREATE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS asr_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  model TEXT NOT NULL CHECK(model IN ('qwen-audio-3.1-asr-flash', 'qwen-audio-3.0-asr-flash')),
  region TEXT NOT NULL CHECK(region IN ('cn-beijing', 'ap-southeast-1')),
  workspace_id TEXT NOT NULL,
  key_id INTEGER NOT NULL UNIQUE REFERENCES model_api_keys(id) ON DELETE CASCADE
)`;

/** 连接新增、轮换、删除与密钥库写操作在同一事务中完成。 */
function createASRStore(database: import('../../../lilanode/server/scripts/sqlite/connection_types.js').SqliteDatabase) {
  return {
    initialize() { database.exec(CREATE_TABLE_SQL); },
    reset() { database.exec('DROP TABLE IF EXISTS asr_entries'); },
    transaction<T>(action: () => T): T {
      database.exec('BEGIN');
      try { const result = action(); database.exec('COMMIT'); return result; }
      catch (error) { database.exec('ROLLBACK'); throw error; }
    },
    list(): ASRRow[] { return database.prepare('SELECT id, name, model, region, workspace_id, key_id FROM asr_entries ORDER BY id').all() as ASRRow[]; },
    find(id: number): ASRRow | undefined { return database.prepare('SELECT id, name, model, region, workspace_id, key_id FROM asr_entries WHERE id = ?').get(id) as ASRRow | undefined; },
    add(value: z.infer<typeof CREATE>, keyId: number) {
      return Number(database.prepare('INSERT INTO asr_entries(name, model, region, workspace_id, key_id) VALUES (?, ?, ?, ?, ?)')
        .run(value.name, value.model, value.region, value.workspaceId, keyId).lastInsertRowid);
    },
    update(id: number, value: z.infer<typeof UPDATE>, keyId?: number) {
      if (keyId === undefined) return database.prepare('UPDATE asr_entries SET name = ?, model = ?, region = ?, workspace_id = ? WHERE id = ?')
        .run(value.name, value.model, value.region, value.workspaceId, id).changes > 0;
      return database.prepare('UPDATE asr_entries SET name = ?, model = ?, region = ?, workspace_id = ?, key_id = ? WHERE id = ?')
        .run(value.name, value.model, value.region, value.workspaceId, keyId, id).changes > 0;
    },
    delete(id: number) { database.prepare('DELETE FROM asr_entries WHERE id = ?').run(id); },
  };
}

registerSqliteExtension(EXTENSION, createASRStore);

/** 返回可用 ASR 连接供游戏端选择，不暴露密钥或工作区标识。 */
export function listGameASR(): Array<{ id: number; name: string; model: string }> {
  const db = getSqliteManager();
  const store = db.extension<ReturnType<typeof createASRStore>>(EXTENSION);
  return store.list().filter(entry => !!readKey(db.models, entry)).map(({ id, name, model }) => ({ id, name, model }));
}

/** 调用指定 ASR 连接转录；所有失败统一抛出脱敏错误。 */
export async function transcribeGameAudio(id: number, audio: Buffer, format: QwenRecognitionFormat, signal: AbortSignal): Promise<string> {
  try {
    signal.throwIfAborted();
    const db = getSqliteManager();
    const store = db.extension<ReturnType<typeof createASRStore>>(EXTENSION);
    const entry = store.find(id);
    const apiKey = entry && readKey(db.models, entry);
    if (!entry || !apiKey) throw new Error('识别连接不可用');
    const result = await createQwenRecognition(apiKey, { workspaceId: entry.workspace_id, region: entry.region, model: entry.model })
      .transcribe(audio, format, signal);
    signal.throwIfAborted();
    return result;
  } catch {
    throw new Error('语音识别请求失败');
  }
}

function readKey(models: ReturnType<typeof getSqliteManager>['models'], entry: ASRRow): string | undefined {
  try { return models.readKey(KEY_PROVIDER, entry.key_id); } catch { return undefined; }
}

/** ASR 连接管理由 ModelAdmin 统一完成管理员、同源与会话复验。 */
export class ASRAdmin {
  handle(method: string | undefined, id: string | undefined, body: unknown, adminId: number) {
    const db = getSqliteManager();
    const store = db.extension<ReturnType<typeof createASRStore>>(EXTENSION);
    const entries = () => ({ entries: store.list().map(entry => ({
      id: entry.id, name: entry.name, model: entry.model, region: entry.region, workspaceId: entry.workspace_id,
      available: !!readKey(db.models, entry),
    })) });
    try {
      if (id === undefined) {
        if (method === 'GET') return { status: 200, data: entries() };
        if (method === 'POST') {
          const value = CREATE.parse(body);
          store.transaction(() => {
            const keyId = db.models.addKey(KEY_PROVIDER, value.apiKey, adminId);
            store.add(value, keyId);
          });
          return { status: 201, data: entries() };
        }
      } else if (ID.test(id)) {
        const entry = store.find(Number(id));
        if (!entry) return { status: 404, data: { error: '识别连接不存在或已失效' } };
        if (method === 'PUT') {
          const value = UPDATE.parse(body);
          store.transaction(() => {
            if (value.apiKey === undefined || value.apiKey === readKey(db.models, entry)) store.update(entry.id, value);
            else {
              const keyId = db.models.addKey(KEY_PROVIDER, value.apiKey, adminId);
              store.update(entry.id, value, keyId);
              db.models.deleteKey(entry.key_id);
            }
          });
          return { status: 200, data: entries() };
        }
        if (method === 'DELETE') {
          store.transaction(() => { store.delete(entry.id); db.models.deleteKey(entry.key_id); });
          return { status: 200, data: entries() };
        }
      }
      return { status: 404, data: { error: '识别连接不存在或已失效' } };
    } catch {
      return { status: 400, data: { error: '请检查连接名称、模型、地域、业务空间 ID 和 API Key。' } };
    }
  }
}

export const ASR_INTERNAL_KEY_PROVIDER = KEY_PROVIDER;
