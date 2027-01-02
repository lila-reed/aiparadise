import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LLMConfig, type LLMProviderDefinition } from '../../lilanode/server/scripts/llm_apis/config.js';
import { ModelProbe, ModelProbeRequestError } from '../features/model_admin/model_probe.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';

const PROVIDER = 'offline-probe-provider';

/** 创建只指向本机、无需发起实际网络请求的服务商目录。 */
function createCatalog(): LLMConfig {
  const provider: LLMProviderDefinition = {
    id: PROVIDER, name: 'Offline probe', base_url: 'http://127.0.0.1/offline', default_model: 'probe-model',
    client_urls: { completions: 'http://127.0.0.1/offline/chat/completions', responses: '', anthropic: '' },
    client_config: {
      completions: { headers: {}, default_request: {} }, responses: { headers: {}, default_request: {} },
      anthropic: { headers: {}, default_request: {} },
    },
  };
  return new LLMConfig([provider]);
}

test('ModelProbe checks provider key ownership, hides raw failures, and persists one recent result per key', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aiparadise-model-probe-'));
  const filePath = join(directory, 'model_probes.json');
  initializeSqliteManager(':memory:');
  const models = getSqliteManager().models;
  const admin = getSqliteManager().createUser('offline-model-probe-admin', EUserRole.SuperAdministrator);
  const keyId = models.addKey(PROVIDER, 'test-only-secret', admin.id);
  const otherProviderKeyId = models.addKey('different-provider', 'other-test-secret', admin.id);
  const calls: Array<{ provider: string; key: string; model: string }> = [];
  let timestamp = 100;
  const probe = new ModelProbe(createCatalog(), {
    filePath,
    now: () => timestamp++,
    probeApi: async (provider, key, model) => { calls.push({ provider, key, model }); },
  });

  try {
    await t.test('按服务商发送相应的输出上限，OpenAI 探测不附加采样温度', async t => {
      const openai = 'openai-chatgpt';
      const model = 'gpt-6.3-astra';
      const openaiKey = models.addKey(openai, 'offline-openai', admin.id);
      const requests: object[] = [];
      t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
        requests.push(JSON.parse(String(init.body)));
        return Response.json({ choices: [{ message: { content: 'OK' } }] });
      });
      const catalog = await LLMConfig.load();
      const openaiProbe = new ModelProbe(catalog, { filePath });
      const legacyProbe = new ModelProbe(createCatalog(), { filePath });
      assert.equal((await openaiProbe.probe({ provider: openai, keyId: openaiKey, model })).ok, true);
      assert.equal((await legacyProbe.probe({ provider: PROVIDER, keyId, model })).ok, true);
      const messages = [{ role: 'user', content: 'Reply with OK.' }];
      assert.deepEqual(requests, [
        { model, messages, max_completion_tokens: 8 },
        { model, messages, max_tokens: 8 },
      ]);
    });

    const success = await probe.probe({ provider: PROVIDER, keyId, model: 'requested-model' });
    assert.deepEqual(success, {
      provider: PROVIDER, keyId, model: 'requested-model', ok: true, at: 100, message: '连接成功',
    });
    assert.deepEqual(calls, [{ provider: PROVIDER, key: 'test-only-secret', model: 'requested-model' }]);

    const failedProbe = new ModelProbe(createCatalog(), {
      filePath, now: () => timestamp++,
      probeApi: async () => { throw new Error('raw provider error test-only-secret'); },
    });
    const failure = await failedProbe.probe({ provider: PROVIDER, keyId, model: 'requested-model' });
    assert.equal(failure.ok, false);
    assert.equal(failure.message.includes('test-only-secret'), false);
    assert.deepEqual(new ModelProbe(createCatalog(), { filePath }).list(), [failure], 'latest result survives service recreation');

    await assert.rejects(
      probe.probe({ provider: PROVIDER, keyId: otherProviderKeyId, model: 'requested-model' }),
      (error: unknown) => error instanceof ModelProbeRequestError && error.statusCode === 400,
      'key IDs cannot be used with a different provider',
    );
    await assert.rejects(
      probe.probe({ provider: PROVIDER, model: 'requested-model' }),
      (error: unknown) => error instanceof ModelProbeRequestError && error.statusCode === 400,
      'ordinary API probes require a key ID',
    );
  } finally {
    getSqliteManager().close();
    rmSync(directory, { recursive: true, force: true });
  }
});
