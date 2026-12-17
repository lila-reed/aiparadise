import { MODEL_ADMIN, SPEECH_PROVIDERS, VOICE_DESIGN } from '../../../resources/scripts/common/model_admin_protocol.js';
import { createQwenVoiceDesign } from '../../../lilanode/server/scripts/speech/voice_design.js';
import { z } from 'zod';
import { getSqliteManager, registerSqliteExtension } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import type { SqliteDatabase } from '../../../lilanode/server/scripts/sqlite/connection_types.js';
import { EUserRole } from '../../../lilanode/server/scripts/sqlite/user.data.js';
import type { HTTPResponse } from '../../login/login_manager.js';
import { listSpeechVoices, previewSpeech } from './speech_service.js';

const EXTENSION = 'speech_admin';
const PROVIDERS = ['elevenlabs', 'qwen'] as const;
export type SpeechProvider = typeof PROVIDERS[number];
export const SPEECH_KEY_PROVIDERS = Object.freeze({ elevenlabs: 'internal:speech:elevenlabs', qwen: 'internal:speech:qwen' });
const TEXT = z.string().trim().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/);
const API_KEY = z.string().trim().min(1).max(8192).regex(/^[!-~]+$/);
const ID = /^[1-9]\d*$/;

/** 可注入的语音服务，便于离线验证路由和脱敏行为。 */
export interface SpeechService {
  listSpeechVoices(provider: SpeechProvider, apiKey: string): Promise<Array<{ id: string; name: string }>>;
  previewSpeech(provider: SpeechProvider, apiKey: string, config: SpeechConfig, text: string): Promise<Buffer>;
}

/** AI Agent 的语音默认参数。 */
export interface SpeechConfig {
  entryId: number;
  model: string;
  voice: string;
  speed: number;
  stability?: number;
  pitch?: number;
}

interface SpeechEntryRow { id: number; provider: SpeechProvider; name: string; key_id: number; }
interface SpeechConfigRow { config_json: string; }

const CREATE_TABLES_SQL = `
  CREATE TABLE IF NOT EXISTS speech_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL CHECK(provider IN ('elevenlabs', 'qwen')),
    name TEXT NOT NULL,
    key_id INTEGER NOT NULL UNIQUE REFERENCES model_api_keys(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS speech_user_configs (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    config_json TEXT NOT NULL
  );
`;

/** 语音资源映射到 models 的 AES-GCM 密钥存储，用户配置随 AI Agent 生命周期保存。 */
function createSpeechStore(database: SqliteDatabase) {
  return {
    initialize() { database.exec(CREATE_TABLES_SQL); },
    reset() { database.exec('DROP TABLE IF EXISTS speech_user_configs; DROP TABLE IF EXISTS speech_entries;'); },
    transaction<T>(action: () => T): T {
      database.exec('BEGIN');
      try { const result = action(); database.exec('COMMIT'); return result; }
      catch (error) { database.exec('ROLLBACK'); throw error; }
    },
    deleteUserData(userId: number) { database.prepare('DELETE FROM speech_user_configs WHERE user_id = ?').run(userId); },
    listEntries(): SpeechEntryRow[] {
      return database.prepare('SELECT id, provider, name, key_id FROM speech_entries ORDER BY id').all() as SpeechEntryRow[];
    },
    findEntry(id: number): SpeechEntryRow | undefined {
      return database.prepare('SELECT id, provider, name, key_id FROM speech_entries WHERE id = ?').get(id) as SpeechEntryRow | undefined;
    },
    addEntry(provider: SpeechProvider, name: string, keyId: number): number {
      return Number(database.prepare('INSERT INTO speech_entries(provider, name, key_id) VALUES (?, ?, ?)').run(provider, name, keyId).lastInsertRowid);
    },
    updateEntry(id: number, name: string, keyId?: number) {
      return keyId === undefined
        ? database.prepare('UPDATE speech_entries SET name = ? WHERE id = ?').run(name, id).changes > 0
        : database.prepare('UPDATE speech_entries SET name = ?, key_id = ? WHERE id = ?').run(name, keyId, id).changes > 0;
    },
    deleteEntry(id: number) {
      database.prepare('DELETE FROM speech_entries WHERE id = ?').run(id);
    },
    readConfig(userId: number): SpeechConfig | null {
      const row = database.prepare('SELECT config_json FROM speech_user_configs WHERE user_id = ?').get(userId) as SpeechConfigRow | undefined;
      return row ? JSON.parse(row.config_json) as SpeechConfig : null;
    },
    setConfig(userId: number, config: SpeechConfig | null) {
      if (config === null) database.prepare('DELETE FROM speech_user_configs WHERE user_id = ?').run(userId);
      else database.prepare('INSERT INTO speech_user_configs(user_id, config_json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET config_json = excluded.config_json').run(userId, JSON.stringify(config));
    },
  };
}

registerSqliteExtension(EXTENSION, createSpeechStore);

function reply(statusCode: number, data: object): HTTPResponse {
  return { statusCode, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(data) };
}

const ADD_ENTRY = z.strictObject({ provider: z.enum(PROVIDERS), name: TEXT.max(64), apiKey: API_KEY });
const UPDATE_ENTRY = z.strictObject({ name: TEXT.max(64), apiKey: API_KEY.optional() });
const BASE_CONFIG = z.strictObject({ entryId: z.number().int().positive(), model: TEXT, voice: TEXT, speed: z.number().finite() });
const SPEECH_CONFIG = BASE_CONFIG.extend({ stability: z.number().finite().optional(), pitch: z.number().finite().optional() });
const CONFIG = z.strictObject({ config: z.union([z.null(), SPEECH_CONFIG]) });
const DESIGN_REQUEST = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), pageIndex: z.number().int().nonnegative() }),
  z.strictObject({
    action: z.literal('create'),
    prefix: z.string().trim().regex(/^[a-zA-Z0-9]{1,10}$/),
    voicePrompt: z.string().trim().min(1).max(VOICE_DESIGN.promptMax),
    previewText: z.string().trim().min(VOICE_DESIGN.previewMin).max(VOICE_DESIGN.previewMax),
    language: z.enum(['zh', 'en']),
    sampleRate: z.union([z.literal(16000), z.literal(24000), z.literal(48000)]),
  }),
]);

/** 语音管理路由；身份、同源和 JSON body 由 ModelAdmin 统一校验后传入。 */
export class SpeechAdmin {
  constructor(private readonly service: SpeechService = { listSpeechVoices, previewSpeech },
    private readonly design = createQwenVoiceDesign) {}

  /** 处理 speech 资源，保持密钥和上游错误不出现在响应或日志中。 */
  async handle(method: string | undefined, resource: string, id: string | undefined, body: unknown, adminId: number): Promise<HTTPResponse> {
    const db = getSqliteManager();
    const store = db.extension<ReturnType<typeof createSpeechStore>>(EXTENSION);
    const { models } = db;
    const invalid = () => reply(400, { error: '请检查语音服务商、名称及请求参数' });
    const missing = () => reply(404, { error: '记录不存在或已失效' });

    try {
      if (resource === MODEL_ADMIN.speech && id === undefined) {
        if (method === 'GET') return reply(200, { entries: this.entries(store.listEntries()) });
        if (method === 'POST') {
          const data = ADD_ENTRY.parse(body);
          store.transaction(() => {
            const keyId = models.addKey(SPEECH_KEY_PROVIDERS[data.provider], data.apiKey, adminId);
            store.addEntry(data.provider, data.name, keyId);
          });
          return reply(201, { entries: this.entries(store.listEntries()) });
        }
      }
      if (resource === MODEL_ADMIN.speech && id && ID.test(id)) {
        const entry = store.findEntry(Number(id));
        if (!entry) return missing();
        if (method === 'PUT') {
          const data = UPDATE_ENTRY.parse(body);
          store.transaction(() => {
            if (data.apiKey === undefined) store.updateEntry(entry.id, data.name);
            else {
              const keyId = models.addKey(SPEECH_KEY_PROVIDERS[entry.provider], data.apiKey, adminId);
              store.updateEntry(entry.id, data.name, keyId);
              models.deleteKey(entry.key_id);
            }
          });
          return reply(200, { entries: this.entries(store.listEntries()) });
        }
        if (method === 'DELETE') {
          store.transaction(() => {
            store.deleteEntry(entry.id);
            models.deleteKey(entry.key_id);
          });
          return reply(200, { entries: this.entries(store.listEntries()) });
        }
      }
      if (resource === MODEL_ADMIN.speechUsers && id && ID.test(id)) {
        const userId = Number(id);
        if (db.findUserById(userId)?.role !== EUserRole.AIAgent) return missing();
        if (method === 'GET') return reply(200, { entries: this.entries(store.listEntries()), config: store.readConfig(userId) });
        if (method === 'PUT') {
          const { config } = CONFIG.parse(body);
          if (config === null) {
            store.setConfig(userId, null);
            return reply(200, { entries: this.entries(store.listEntries()), config: null });
          }
          const entry = store.findEntry(config.entryId);
          if (!entry) return reply(409, { error: '语音连接不存在或已失效，请刷新后重新选择。' });
          if (!this.validConfig(entry.provider, config)) return invalid();
          if (!this.readKey(entry)) return reply(409, { error: '语音连接已失效，请编辑密钥后重试。' });
          store.setConfig(userId, config);
          return reply(200, { entries: this.entries(store.listEntries()), config });
        }
      }
      if (resource === MODEL_ADMIN.voiceDesign && id && ID.test(id) && method === 'POST') {
        const data = DESIGN_REQUEST.parse(body);
        const entry = store.findEntry(Number(id));
        if (entry?.provider !== 'qwen') return missing();
        const apiKey = this.readKey(entry);
        if (!apiKey) return reply(409, { error: '千问连接已失效，请更新密钥。' });
        const client = this.design(apiKey);
        if (data.action === 'list') return reply(200, await client.list(data.pageIndex, VOICE_DESIGN.pageSize));
        const { voicePrompt, previewText, prefix, language, sampleRate } = data;
        const result = await client.create({
          targetModel: SPEECH_PROVIDERS.qwen.model, voicePrompt, previewText, prefix, language, sampleRate,
        });
        return reply(201, result);
      }
      if (resource === MODEL_ADMIN.speechVoices && id && ID.test(id) && method === 'GET') {
        const entry = store.findEntry(Number(id));
        if (!entry) return missing();
        const apiKey = this.readKey(entry);
        if (!apiKey) return reply(409, { error: '语音连接已失效，请编辑密钥后重试。' });
        const voices = await this.service.listSpeechVoices(entry.provider, apiKey);
        return reply(200, { voices });
      }
      if (resource === MODEL_ADMIN.speechPreview && id === undefined && method === 'POST') {
        const data = z.strictObject({ config: SPEECH_CONFIG, text: z.string().trim().min(1).max(200) }).parse(body);
        const entry = store.findEntry(data.config.entryId);
        if (!entry) return reply(409, { error: '语音连接不存在或已失效，请刷新后重新选择。' });
        if (!this.validConfig(entry.provider, data.config)) return invalid();
        const apiKey = this.readKey(entry);
        if (!apiKey) return reply(409, { error: '语音连接已失效，请编辑密钥后重试。' });
        const audio = await this.service.previewSpeech(entry.provider, apiKey, data.config, data.text);
        return reply(200, { audio: audio.toString('base64') });
      }
      return missing();
    } catch (error) {
      if (error instanceof z.ZodError) return invalid();
      // SDK 错误可能包含密钥、请求头或上游响应，统一屏蔽原始内容。
      return reply(502, { error: '语音服务请求失败，请检查连接配置或稍后重试。' });
    }
  }

  /** 密钥文件或密文失效时仍可查看条目、重新录入或删除。 */
  private readKey(entry: SpeechEntryRow) {
    try { return getSqliteManager().models.readKey(SPEECH_KEY_PROVIDERS[entry.provider], entry.key_id); }
    catch { return undefined; }
  }

  /** 不把密钥和内部存储编号返回浏览器。 */
  private entries(rows: SpeechEntryRow[]) {
    return rows.map(entry => ({
      id: entry.id, provider: entry.provider, name: entry.name, available: !!this.readKey(entry),
    }));
  }

  /** 拒绝混用其他服务商的参数。 */
  private validConfig(provider: SpeechProvider, config: SpeechConfig): boolean {
    const { speed, range } = SPEECH_PROVIDERS[provider];
    const value = provider === 'elevenlabs' ? config.stability : config.pitch;
    const unsupported = provider === 'elevenlabs' ? config.pitch : config.stability;
    return unsupported === undefined && config.speed >= speed[0] && config.speed <= speed[1] &&
      (value === undefined || (value >= range[0] && value <= range[1]));
  }
}
