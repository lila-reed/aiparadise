import { GAME_PERSONA_MAX_LENGTH, GAME_PROFILE_KEYS, GAME_PROFILE_RUNTIMES } from '../../resources/scripts/common/game_profiles.js';
import { getSqliteManager, registerSqliteExtension } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import type { SqliteDatabase } from '../../lilanode/server/scripts/sqlite/connection_types.js';

const EXTENSION = 'game_profiles';

/** AI 账号在某一种游戏下的独立设定。 */
type GameKey = typeof GAME_PROFILE_KEYS[number];
export type GameRuntime = typeof GAME_PROFILE_RUNTIMES[number];
interface GameProfile {
  /** 注入角色指令的背景、语言风格和决策偏好。 */
  persona: string;
  /** 自动选择或限定使用某个 SDK。 */
  runtime: GameRuntime;
}
export type GameProfiles = Record<GameKey, GameProfile>;
const LEGACY_GAME_PROFILE_KEYS = ['undercover', 'hedbanz'] as const;
type SubmittedGameProfiles = GameProfiles | Pick<GameProfiles, typeof LEGACY_GAME_PROFILE_KEYS[number]>;

/** 仅接受完整且无多余字段的配置，防止一次不完整的写入清空其他玩法。 */
export function isValidGameProfiles(value: unknown): value is SubmittedGameProfiles {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== GAME_PROFILE_KEYS.length && keys.length !== LEGACY_GAME_PROFILE_KEYS.length) return false;
  const acceptedKeys = keys.length === LEGACY_GAME_PROFILE_KEYS.length ? LEGACY_GAME_PROFILE_KEYS : GAME_PROFILE_KEYS;
  if (!acceptedKeys.every(key => keys.includes(key))) return false;
  return acceptedKeys.every(key => {
    const profile = (value as Record<string, unknown>)[key];
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return false;
    return Object.keys(profile).length === 2 && 'persona' in profile && 'runtime' in profile
      && typeof profile.persona === 'string' && profile.persona.isWellFormed() && profile.persona.length <= GAME_PERSONA_MAX_LENGTH
      && GAME_PROFILE_RUNTIMES.some(runtime => runtime === profile.runtime);
  });
}

/** 用宿主扩展存储私有人格，避免把它并入公开用户资料和共用账号表。 */
function createGameProfileStore(database: SqliteDatabase) {
  return {
    /** 角色变更和清除人格在同一事务内完成，涵盖所有修改账号的入口。 */
    initialize() {
      database.exec(`CREATE TABLE IF NOT EXISTS user_game_profiles (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        game_key TEXT NOT NULL,
        persona TEXT NOT NULL,
        runtime TEXT NOT NULL,
        PRIMARY KEY (user_id, game_key)
      );
      CREATE TRIGGER IF NOT EXISTS clear_game_profiles_on_role_change
      AFTER UPDATE OF role ON users WHEN NEW.role <> '${EUserRole.AIAgent}'
      BEGIN DELETE FROM user_game_profiles WHERE user_id = NEW.id; END;`);
    },
    /** 重置站点时清理扩展数据。 */
    reset() {
      database.exec('DROP TRIGGER IF EXISTS clear_game_profiles_on_role_change; DROP TABLE IF EXISTS user_game_profiles');
    },
    /** 同时兼容未开启外键级联的数据库。 */
    deleteUserData(userId: number) {
      database.prepare('DELETE FROM user_game_profiles WHERE user_id = ?').run(userId);
    },
    /** 已有账号没有记录时，各玩法均使用自动选择。 */
    read(userId: number): GameProfiles {
      const rows = database.prepare('SELECT game_key, persona, runtime FROM user_game_profiles WHERE user_id = ?')
        .all(userId) as (GameProfile & { game_key: GameKey })[];
      const profiles: GameProfiles = {
        undercover: { persona: '', runtime: 'auto' },
        hedbanz: { persona: '', runtime: 'auto' },
        werewolf: { persona: '', runtime: 'auto' },
        avalon: { persona: '', runtime: 'auto' },
      };
      for (const { game_key, persona, runtime } of rows) {
        if (GAME_PROFILE_KEYS.includes(game_key)) profiles[game_key] = { persona, runtime };
      }
      return profiles;
    },
    /** 管理员提交的一组资料必须全部成功才生效。 */
    save(userId: number, profiles: GameProfiles, updateProfile: () => void) {
      const save = database.prepare(`INSERT INTO user_game_profiles(user_id, game_key, persona, runtime)
        VALUES (?, ?, ?, ?) ON CONFLICT(user_id, game_key) DO UPDATE SET persona = excluded.persona, runtime = excluded.runtime`);
      database.exec('BEGIN');
      try {
        updateProfile();
        for (const key of GAME_PROFILE_KEYS) save.run(userId, key, profiles[key].persona, profiles[key].runtime);
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

registerSqliteExtension(EXTENSION, createGameProfileStore);

/** 从当前数据库读取 AI 账号的玩法设定。 */
export function readGameProfiles(userId: number): GameProfiles {
  return getSqliteManager().extension<ReturnType<typeof createGameProfileStore>>(EXTENSION).read(userId);
}

/** 兼容只更新基本资料的旧版表单，不覆盖未提交的设定。 */
export function saveAIProfile(userId: number, profiles: GameProfiles | undefined, updateProfile: () => void) {
  if (profiles === undefined) return updateProfile();
  getSqliteManager().extension<ReturnType<typeof createGameProfileStore>>(EXTENSION).save(userId, profiles, updateProfile);
}
