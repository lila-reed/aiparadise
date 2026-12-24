import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { GAME_PERSONA_MAX_LENGTH } from '../../resources/scripts/common/game_profiles.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { getLoginManager, initializeLoginManager } from '../login/login_manager.js';
import { readGameProfiles } from '../login/game_profiles.js';
import { initializeUploadManager } from '../utility/upload_manager.js';

/** 使用真实的请求流和会话校验，避免依赖外部 HTTP 服务。 */
function jsonRequest(value: unknown, token: string) {
  const request = Readable.from([JSON.stringify(value)]) as IncomingMessage;
  request.headers = { authorization: `Bearer ${token}` };
  return request;
}

test('AI 资料仅限管理员编辑，按玩法完整保存，校验失败和旧请求不覆盖人格，移除角色后清理', async t => {
  initializeSqliteManager(':memory:');
  initializeUploadManager(tmpdir());
  initializeLoginManager();
  const db = getSqliteManager();
  t.after(() => db.close());
  const login = getLoginManager();
  const admin = db.createUser('profile-admin', EUserRole.SuperAdministrator);
  const ordinary = db.createUser('profile-player', EUserRole.OrdinaryUser);
  const ai = db.createUser('profile-ai', EUserRole.AIAgent);
  const token = randomUUID();
  const guest = randomUUID();
  db.createLoginSession(token, admin.id);
  db.createLoginSession(guest, ordinary.id);
  const fields = { nickname: '游戏助手', gender: '女', bio: '资料' };
  const defaults = {
    undercover: { persona: '', runtime: 'auto' }, hedbanz: { persona: '', runtime: 'auto' },
    werewolf: { persona: '', runtime: 'auto' }, avalon: { persona: '', runtime: 'auto' },
  };
  const profiles = {
    undercover: { persona: '侦'.repeat(GAME_PERSONA_MAX_LENGTH), runtime: 'codex' },
    hedbanz: { persona: '问'.repeat(GAME_PERSONA_MAX_LENGTH), runtime: 'mastra' },
    werewolf: { persona: '狼人', runtime: 'codex' },
    avalon: { persona: '骑士', runtime: 'mastra' },
  };
  const legacyProfiles = { undercover: profiles.undercover, hedbanz: profiles.hedbanz };
  const get = () => JSON.parse(login.handleGetUserProfileRequest(jsonRequest({}, token), ai.id).body).user;
  const patch = (gameProfiles: unknown, nickname = fields.nickname) =>
    login.handleUpdateUserProfileRequest(jsonRequest({ ...fields, nickname, gameProfiles }, token), ai.id);

  assert.equal(login.handleGetUserProfileRequest(jsonRequest({}, guest), ai.id).statusCode, 403);
  assert.equal((await login.handleUpdateUserProfileRequest(jsonRequest({ ...fields, gameProfiles: profiles }, guest), ai.id)).statusCode, 403);
  assert.deepEqual(get().gameProfiles, defaults);
  assert.equal((await patch(profiles)).statusCode, 200);
  assert.deepEqual(get().gameProfiles, profiles);
  assert.equal((await patch(legacyProfiles)).statusCode, 200);
  assert.deepEqual(get().gameProfiles, profiles, '旧版两玩法提交保留已存的推理人格');
  assert.equal((await patch(undefined, '保留配置')).statusCode, 200);
  assert.deepEqual(readGameProfiles(ai.id), profiles);
  for (const invalid of [
    null, { hedbanz: profiles.hedbanz }, { undercover: profiles.undercover }, { ...profiles, snake: profiles.hedbanz },
    { ...profiles, hedbanz: { persona: '非法运行时', runtime: 'unknown' } },
    { ...profiles, undercover: { persona: '界'.repeat(GAME_PERSONA_MAX_LENGTH + 1), runtime: 'auto' } },
    { ...profiles, undercover: { persona: [], runtime: 'auto' } },
  ]) {
    assert.equal((await patch(invalid, '不得保存')).statusCode, 400);
    assert.equal(get().nickname, '保留配置');
    assert.deepEqual(readGameProfiles(ai.id), profiles);
  }
  db.updateUserRole(ai.id, EUserRole.Bot);
  assert.equal(Object.hasOwn(get(), 'gameProfiles'), false);
  assert.deepEqual(readGameProfiles(ai.id), defaults);
  assert.equal((await patch(profiles)).statusCode, 400);
  db.updateUserRole(ai.id, EUserRole.AIAgent);
  assert.equal((await patch(profiles)).statusCode, 200);
  db.deleteUser(ai.id);
  assert.deepEqual(readGameProfiles(ai.id), defaults);
});
