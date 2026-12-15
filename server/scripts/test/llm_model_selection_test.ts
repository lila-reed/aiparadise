import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import { modelCandidates, resolveCandidateKey } from '../../lilanode/server/scripts/model_access/model_routes.js';
import { initializeSqliteManager, getSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';

test('同角色不同用户独立选择，按记录和密钥顺序展开，订阅只用于 Codex', async () => {
  const config = await LLMConfig.load();
  initializeSqliteManager(':memory:');
  const db = getSqliteManager();
  try {
    const admin = db.createUser('manager', EUserRole.SuperAdministrator);
    const profile = { nickname: 'test', avatarPath: '', aiBaseId: 'deepseek' };
    const a = db.createUser('a', EUserRole.AIAgent, profile);
    const b = db.createUser('b', EUserRole.AIAgent, profile);
    const provider = 'deepseek';
    const first = db.models.addKey(provider, 'first', admin.id);
    const second = db.models.addKey(provider, 'second', admin.id);
    db.models.addSubscription('private', '测试订阅');
    const subscription = { provider: 'codex:private', model: 'default' };
    db.models.setRoutes(a.id, [{ provider, model: 'custom-a' }, subscription, { provider, model: 'custom-b' }]);
    db.models.setRoutes(b.id, [subscription]);
    const expected: [string, number | undefined][] = [['custom-a', first], ['custom-a', second], ['custom-b', first], ['custom-b', second]];
    for (const backend of ['chat', 'mastra'] as const) {
      assert.deepEqual(modelCandidates(config, b.id, backend), []);
      assert.deepEqual(modelCandidates(config, a.id, backend).map(c => [c.model, c.keyId]), expected);
    }
    const codex = modelCandidates(config, a.id, 'codex');
    expected.splice(2, 0, ['default', undefined]);
    assert.deepEqual(codex.map(c => [c.model, c.keyId]), expected);
    assert.equal(codex[2].subscription?.id, 'private');
    assert.ok(db.models.hasRoute(a.id, codex[2]));
    db.models.deleteSubscription('private');
    assert.equal(db.models.hasRoute(a.id, codex[2]), false);
    assert.equal(db.models.hasRoute(b.id, codex[2]), false);
    db.models.deleteKey(first);
    assert.throws(() => resolveCandidateKey(codex[0]));
    assert.equal(resolveCandidateKey(codex[1]), 'second');
    assert.equal(modelCandidates(config, a.id, 'chat').length, 2);
  } finally { db.close(); }
});
