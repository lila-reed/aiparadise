import { createHmac, randomBytes } from 'node:crypto';
import { MODEL_ADMIN, SPEECH_PROVIDERS, VOICE_DESIGN } from '../../../resources/scripts/common/model_admin_protocol.js';
import { createQwenVoiceDesign, isQwenCloneAudio } from '../../../lilanode/server/scripts/speech/voice_design.js';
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
  previewSpeech(provider: SpeechProvider, apiKey: string, config: SpeechConfig, text: string, signal?: AbortSignal): Promise<Buffer>;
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

/** 供音色选择器使用的云端 ID 和本地名称。 */
interface SavedVoice {
  /** 合成请求实际使用的千问音色 ID。 */
  id: string;
  /** 管理员为本条密钥下的音色设置的显示名称。 */
  name: string;
}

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
  CREATE TABLE IF NOT EXISTS speech_saved_voices (
    key_id INTEGER NOT NULL REFERENCES model_api_keys(id) ON DELETE CASCADE,
    voice_id TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (key_id, voice_id)
  );
`;

/** 语音资源映射到 models 的 AES-GCM 密钥存储，用户配置随 AI Agent 生命周期保存。 */
function createSpeechStore(database: SqliteDatabase) {
  return {
    initialize() { database.exec(CREATE_TABLES_SQL); },
    reset() {
      database.exec('DROP TABLE IF EXISTS speech_saved_voices; DROP TABLE IF EXISTS speech_user_configs; DROP TABLE IF EXISTS speech_entries;');
    },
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
    /** 音色跟随密钥记录，连接改名不会改变列表，换钥时旧记录级联删除。 */
    listVoices(keyId: number): SavedVoice[] {
      return database.prepare('SELECT voice_id AS id, name FROM speech_saved_voices WHERE key_id = ? ORDER BY name, voice_id')
        .all(keyId) as SavedVoice[];
    },
    /** 同一密钥和音色再次保存即改名，移除只影响本站选择列表。 */
    setVoice(keyId: number, voiceId: string, name: string | null) {
      if (name === null) {
        database.prepare('DELETE FROM speech_saved_voices WHERE key_id = ? AND voice_id = ?').run(keyId, voiceId);
      } else {
        database.prepare(`INSERT INTO speech_saved_voices(key_id, voice_id, name) VALUES (?, ?, ?)
          ON CONFLICT(key_id, voice_id) DO UPDATE SET name = excluded.name`).run(keyId, voiceId, name);
      }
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
const SAVE_VOICE = z.strictObject({ voiceId: TEXT, name: TEXT.max(VOICE_DESIGN.nameMax).nullable(), saveToken: TEXT });
const BASE_CONFIG = z.strictObject({ entryId: z.number().int().positive(), model: TEXT, voice: TEXT, speed: z.number().finite() });
const SPEECH_CONFIG = BASE_CONFIG.extend({ stability: z.number().finite().optional(), pitch: z.number().finite().optional() });
const CONFIG = z.strictObject({ config: z.union([z.null(), SPEECH_CONFIG]) });
const VOICE_PREFIX = z.string().trim().regex(/^[a-zA-Z0-9]{1,10}$/);
const CLONE_REQUEST = z.strictObject({ prefix: VOICE_PREFIX, audio: z.string().refine(isQwenCloneAudio) });
const DESIGN_REQUEST = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), pageIndex: z.number().int().nonnegative() }),
  z.strictObject({
    action: z.literal('create'),
    prefix: VOICE_PREFIX,
    voicePrompt: z.string().trim().min(1).max(VOICE_DESIGN.promptMax),
    previewText: z.string().trim().min(VOICE_DESIGN.previewMin).max(VOICE_DESIGN.previewMax),
    language: z.enum(['zh', 'en']),
    sampleRate: z.union([z.literal(16000), z.literal(24000), z.literal(48000)]),
  }),
]);

/** 语音管理路由；身份、同源和 JSON body 由 ModelAdmin 统一校验后传入。 */
export class SpeechAdmin {
  /** 只对本次服务运行期间查询到的音色签名，不使用或暴露服务商凭据。 */
  private readonly voiceSigningKey = randomBytes(32);

  constructor(private readonly service: SpeechService = { listSpeechVoices, previewSpeech },
    private readonly design = createQwenVoiceDesign) {}

  /** 是否有有效语音设置的 AI 角色。 */
  hasGameVoice(userId: number): boolean {
    const db = getSqliteManager();
    if (db.findUserById(userId)?.role !== EUserRole.AIAgent) return false;
    const store = db.extension<ReturnType<typeof createSpeechStore>>(EXTENSION);
    const config = store.readConfig(userId);
    if (!config) return false;
    const entry = store.findEntry(config.entryId);
    return !!entry && this.validConfig(entry.provider, config) && !!this.readKey(entry);
  }

  /** 按 AI 用户当前配置合成语音，统一屏蔽上游错误内容。 */
  async synthesizeGameVoice(userId: number, text: string, signal: AbortSignal): Promise<Buffer> {
    try {
      signal.throwIfAborted();
      const db = getSqliteManager();
      if (db.findUserById(userId)?.role !== EUserRole.AIAgent) throw new Error('voice unavailable');
      const store = db.extension<ReturnType<typeof createSpeechStore>>(EXTENSION);
      const config = store.readConfig(userId);
      const entry = config && store.findEntry(config.entryId);
      const apiKey = entry && this.readKey(entry);
      if (!config || !entry || !apiKey || !this.validConfig(entry.provider, config)) throw new Error('voice unavailable');
      const audio = await this.service.previewSpeech(entry.provider, apiKey, config, text, signal);
      signal.throwIfAborted();
      return audio;
    } catch {
      throw new Error('Speech synthesis failed');
    }
  }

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
            if (data.apiKey === undefined || data.apiKey === this.readKey(entry)) store.updateEntry(entry.id, data.name);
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
      if ((resource === MODEL_ADMIN.voiceDesign || resource === MODEL_ADMIN.voiceClone) && id && ID.test(id) && method === 'POST') {
        const entry = store.findEntry(Number(id));
        if (entry?.provider !== 'qwen') return missing();
        const apiKey = this.readKey(entry);
        if (!apiKey) return reply(409, { error: '千问连接已失效，请更新密钥。' });
        const client = this.design(apiKey);
        if (resource === MODEL_ADMIN.voiceClone) {
          const data = CLONE_REQUEST.safeParse(body);
          if (!data.success) return reply(400, { error: '请检查音色前缀、音频 URL 或本地文件格式和大小。' });
          const result = await client.clone({ ...data.data, targetModel: SPEECH_PROVIDERS.qwen.model });
          return reply(201, { voiceId: result.voiceId, targetModel: result.targetModel });
        }
        const data = DESIGN_REQUEST.parse(body);
        if (data.action === 'list') {
          const page = await client.list(data.pageIndex, VOICE_DESIGN.pageSize, true);
          const voices = page.voices.map(voice => voice.targetModel === SPEECH_PROVIDERS.qwen.model && voice.status === 'OK'
            ? { ...voice, saveToken: this.voiceToken(entry.key_id, voice.voiceId) }
            : voice);
          return reply(200, { voices, hasMore: page.hasMore });
        }
        const { voicePrompt, previewText, prefix, language, sampleRate } = data;
        const result = await client.create({
          targetModel: SPEECH_PROVIDERS.qwen.model, voicePrompt, previewText, prefix, language, sampleRate,
        });
        return reply(201, result);
      }
      if (resource === MODEL_ADMIN.speechVoices && id && ID.test(id) && (method === 'GET' || method === 'PUT')) {
        const entry = store.findEntry(Number(id));
        if (!entry || (method === 'PUT' && entry.provider !== 'qwen')) return missing();
        const apiKey = this.readKey(entry);
        if (!apiKey) return reply(409, { error: '语音连接已失效，请编辑密钥后重试。' });
        if (method === 'PUT') {
          const { voiceId, name, saveToken } = SAVE_VOICE.parse(body);
          if (saveToken !== this.voiceToken(entry.key_id, voiceId)) {
            return reply(409, { error: '音色或密钥已变更，请重新打开管理音色并查询。' });
          }
          store.setVoice(entry.key_id, voiceId, name);
        }
        const voices = await this.service.listSpeechVoices(entry.provider, apiKey);
        if (entry.provider !== 'qwen') return reply(200, { voices });
        const saved = store.listVoices(entry.key_id).map(voice => ({
          ...voice, saved: true, saveToken: this.voiceToken(entry.key_id, voice.id),
        }));
        return reply(200, { voices: [...voices, ...saved] });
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

  /** 绑定密钥和音色，防止旧弹窗或其他连接的 ID 写入当前密钥，无需保存时再请求云端。 */
  private voiceToken(keyId: number, voiceId: string) {
    return createHmac('sha256', this.voiceSigningKey).update(keyId + ':' + voiceId).digest('base64url');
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

/** 游戏语音入口：检查指定 AI 角色是否配置了有效语音连接。 */
export function hasGameVoice(userId: number): boolean {
  return new SpeechAdmin().hasGameVoice(userId);
}

/** 游戏语音入口：按 AI 角色当前语音配置合成 MP3 音频。 */
export function synthesizeGameVoice(userId: number, text: string, signal: AbortSignal): Promise<Buffer> {
  return new SpeechAdmin().synthesizeGameVoice(userId, text, signal);
}
