import { openModelFixture, createLegacyChatFixture } from '../../lilanode/server/scripts/sqlite/test_fixtures.js';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';

test('ModelStore encrypts keys, persists across reopen, and keeps key order', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aiparadise-model-store-'));
  const databasePath = join(directory, 'models.sqlite');
  try {
    let database = openModelFixture(databasePath);
    let models = database.models;
    const first = models.addKey('provider-a', 'secret-one', 1);
    const second = models.addKey('provider-a', 'secret-two', 1);
    const third = models.addKey('provider-b', 'secret-three', 1);
    assert.deepEqual(models.keyIds('provider-a'), [first, second]);
    assert.deepEqual(models.listKeys().map(({ id, provider }) => ({ id, provider })), [
      { id: first, provider: 'provider-a' }, { id: second, provider: 'provider-a' }, { id: third, provider: 'provider-b' },
    ]);
    assert.equal(JSON.stringify(models.listKeys()).includes('secret-'), false);
    if (process.platform !== 'win32') assert.equal(statSync(`${databasePath}.model-key`).mode & 0o777, 0o600);
    const rawDatabase = readFileSync(databasePath).toString('utf8');
    assert.equal(rawDatabase.includes('secret-one'), false);
    database.close();

    database = openModelFixture(databasePath, true);
    models = database.models;
    assert.equal(models.readKey('provider-a', first), 'secret-one');
    assert.equal(models.readKey('provider-a', second), 'secret-two');
    assert.equal(models.readKey('wrong-provider', first), undefined);
    assert.equal(models.deleteKey(first), true);
    assert.equal(models.deleteKey(first), false);
    database.close();
  } finally {
    try { chmodSync(`${databasePath}.model-key`, 0o666); } catch { /* 数据库创建失败时密钥文件可能不存在。 */ }
    try { rmSync(directory, { recursive: true, force: true }); } catch { /* Windows 可暂时锁定 SQLite 临时目录。 */ }
  }
});

test('ModelStore replaces routes atomically, rejects non-AI users and removes subscription routes', () => {
  const database = openModelFixture(':memory:');
  const { models } = database;
  try {
    const initial = [{ provider: 'one', model: 'm1' }, { provider: 'one', model: 'm2' }];
    models.setRoutes(1, initial);
    assert.deepEqual(models.listRoutes(1), initial);
    assert.throws(() => models.setRoutes(1, [{ provider: 'x', model: 'm' }, { provider: 'x', model: 'm' }]), /Duplicate/);
    assert.deepEqual(models.listRoutes(1), initial);
    assert.throws(() => models.setRoutes(2, []), /AI users/);

    models.addSubscription('account-a', 'Account A');
    models.setRoutes(1, [...initial, { provider: 'codex:account-a', model: 'gpt' }]);
    assert.deepEqual(models.listSubscriptions(), [{ id: 'account-a', name: 'Account A' }]);
    assert.equal(models.deleteSubscription('account-a'), true);
    assert.deepEqual(models.listRoutes(1), initial);
    assert.equal(models.deleteSubscription('account-a'), false);
  } finally {
    database.close();
  }
});

test('SqliteManager integrates ModelStore and reset clears model data', () => {
  initializeSqliteManager(':memory:');
  const manager = getSqliteManager();
  const aiUser = manager.createUser('model-store-ai', EUserRole.AIAgent);
  const ordinaryUser = manager.createUser('model-store-user', EUserRole.OrdinaryUser);
  const keyId = manager.models.addKey('provider', 'integration-secret', aiUser.id);
  manager.models.setRoutes(aiUser.id, [{ provider: 'provider', model: 'model' }]);
  assert.equal(manager.models.readKey('provider', keyId), 'integration-secret');
  assert.throws(() => manager.models.setRoutes(ordinaryUser.id, []), /AI users/);
  manager.updateUserRole(aiUser.id, EUserRole.OrdinaryUser);
  assert.deepEqual(manager.models.listRoutes(aiUser.id), []);
  manager.resetDatabase();
  assert.deepEqual(manager.models.listKeys(), []);
  assert.deepEqual(manager.models.listSubscriptions(), []);
  manager.close();
});

test('旧版对话升级保留分支、模型来源和参数，需重新选择 AI 用户', () => {
  const db = createLegacyChatFixture();
  try {
    const { store, legacy } = db;
    store.initialize();
    store.initialize();
    const chat = store.get(2, 'legacy')!;
    assert.deepEqual(chat.settings, { aiUserId: 0, prompt: legacy.prompt, temperature: legacy.temperature });
    assert.equal(chat.activeLeafId, 2);
    assert.equal(chat.messages[0].selectedChildId, 2);
    assert.equal(chat.messages[1].provider, legacy.provider);
    assert.equal(chat.messages[1].model, legacy.model);
    assert.equal(chat.messages[1].aiUserId, null);
    assert.equal(chat.messages[1].aiName, null);
  } finally {
    db.close();
  }
});
