import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { ModelAdmin } from '../features/model_admin/model_admin.js';
import { SpeechAdmin } from '../features/model_admin/speech_admin.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { initializeUploadManager } from '../utility/upload_manager.js';

const HOST = '127.0.0.1';
const ROOT = '/api/manager/models';
const SECRET = 'offline-speech-secret-do-not-return';
const REPLACEMENT_SECRET = 'offline-speech-replacement-secret';

/** 管理路由仅需一个本地 provider；语音管理不会向它发起网络请求。 */
function createCatalog(): LLMConfig {
  return new LLMConfig([{
    id: 'offline-provider', name: 'Offline provider', base_url: 'http://127.0.0.1/offline', default_model: 'offline-model',
    client_urls: { completions: '', responses: '', anthropic: '' },
    client_config: { completions: { headers: {}, default_request: {} }, responses: { headers: {}, default_request: {} }, anthropic: { headers: {}, default_request: {} } },
  }]);
}

test('ModelAdmin speech routes enforce access, isolate keys, validate and persist AI voice settings offline', async () => {
  const uploadDirectory = mkdtempSync(join(tmpdir(), 'aiparadise-speech-admin-'));
  initializeSqliteManager(':memory:');
  initializeUploadManager(uploadDirectory);
  initializeLoginManager();
  const sqlite = getSqliteManager();
  const admin = sqlite.createUser(`speech-admin-${randomUUID()}`, EUserRole.SuperAdministrator);
  const ordinary = sqlite.createUser(`speech-user-${randomUUID()}`, EUserRole.OrdinaryUser);
  const ai = sqlite.createUser(`speech-ai-${randomUUID()}`, EUserRole.AIAgent, { nickname: 'Speech AI', avatarPath: '' });
  const tokens = { admin: randomUUID(), ordinary: randomUUID() };
  sqlite.createLoginSession(tokens.admin, admin.id);
  sqlite.createLoginSession(tokens.ordinary, ordinary.id);
  const voiceCalls: Array<{ provider: string; apiKey: string }> = [];
  const previewCalls: Array<{ provider: string; apiKey: string; config: unknown; text: string }> = [];
  const designCalls: unknown[] = [];
  const targetModel = 'qwen-audio-3.1-tts-flash';
  const designed = { voiceId: targetModel + '-vd-Studio-test', targetModel, audio: 'YWJj' };
  const speech = new SpeechAdmin({
    listSpeechVoices: async (provider, apiKey) => {
      voiceCalls.push({ provider, apiKey });
      return [{ id: 'voice-offline', name: 'Offline voice' }];
    },
    previewSpeech: async (provider, apiKey, config, text) => {
      previewCalls.push({ provider, apiKey, config, text });
      if (text === 'trigger sanitized failure') throw new Error(`upstream rejected ${apiKey}`);
      return Buffer.from('offline audio');
    },
  }, apiKey => ({
    async create(input) {
      designCalls.push({ apiKey, input });
      return designed;
    },
    async list(pageIndex, pageSize) {
      designCalls.push({ apiKey, pageIndex, pageSize });
      return { voices: [], hasMore: false };
    },
  }));
  const service = new ModelAdmin(createCatalog(), undefined, undefined, undefined, speech);
  let origin = '';
  const server = createServer(async (request, response) => {
    const result = await service.handle(request, new URL(request.url ?? '/', origin));
    response.writeHead(result.statusCode, result.headers).end(result.body);
  });

  try {
    await once(server.listen(0, HOST), 'listening');
    origin = `http://${HOST}:${(server.address() as AddressInfo).port}`;
    const request = (path: string, options: { method?: string; token?: string; body?: object; requestOrigin?: string } = {}) => fetch(origin + ROOT + path, {
      method: options.method ?? 'GET',
      headers: {
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.requestOrigin ? { Origin: options.requestOrigin } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const adminRequest = (path: string, options: { method?: string; body?: object } = {}) => request(path, { ...options, token: tokens.admin, requestOrigin: origin });
    const json = async (response: Response) => response.json() as Promise<Record<string, any>>;

    assert.equal((await request('/speech')).status, 401, 'anonymous requests are rejected');
    assert.equal((await request('/speech', { token: tokens.ordinary, requestOrigin: origin })).status, 403, 'ordinary users cannot manage speech settings');
    assert.equal((await request('/speech', { token: tokens.admin, requestOrigin: 'http://attacker.invalid' })).status, 403, 'cross-origin requests are rejected');
    assert.deepEqual(await json(await adminRequest('/speech')), { entries: [] });

    for (const body of [
      { provider: 'other', name: 'Invalid', apiKey: SECRET },
      { provider: 'qwen', name: ' ', apiKey: SECRET },
      { provider: 'elevenlabs', name: 'Missing key' },
      { provider: 'qwen', name: 'Extra field', apiKey: SECRET, extra: true },
    ]) assert.equal((await adminRequest('/speech', { method: 'POST', body })).status, 400);

    const add = async (provider: 'elevenlabs' | 'qwen', name: string, apiKey: string) => {
      const response = await adminRequest('/speech', { method: 'POST', body: { provider, name, apiKey } });
      assert.equal(response.status, 201);
      const result = await json(response);
      assert.equal(JSON.stringify(result).includes(apiKey), false, 'API keys are never returned');
      return (result.entries as Array<{ id: number; provider: string; name: string; available: boolean }>)
        .find(entry => entry.provider === provider && entry.name === name)?.id;
    };
    const elevenId = await add('elevenlabs', 'Eleven offline', SECRET);
    const qwenId = await add('qwen', 'Qwen offline', SECRET);
    assert.equal(typeof elevenId, 'number');
    assert.equal(typeof qwenId, 'number');
    const listings = (await json(await adminRequest('/speech'))).entries as Array<Record<string, unknown>>;
    assert.deepEqual(listings.map(({ provider, name, available }) => ({ provider, name, available })), [
      { provider: 'elevenlabs', name: 'Eleven offline', available: true },
      { provider: 'qwen', name: 'Qwen offline', available: true },
    ]);
    const generalListing = await json(await adminRequest(''));
    assert.equal(JSON.stringify(generalListing).includes(SECRET), false, 'the general model listing does not expose speech keys');
    const exposedSpeechKeys = (generalListing.keys as Array<{ id: number; provider: string }>).filter(key => key.provider.startsWith('internal:speech:'));
    assert.deepEqual(exposedSpeechKeys, [], 'internal speech keys stay out of the regular key listing');
    for (const keyId of sqlite.models.keyIds('internal:speech:elevenlabs').concat(sqlite.models.keyIds('internal:speech:qwen')))
      assert.equal((await adminRequest(`/keys/${keyId}`, { method: 'DELETE' })).status, 404, 'internal speech keys cannot be deleted through the public key endpoint');

    const qwenPath = `/speech/${qwenId}`;
    const renamed = await adminRequest(qwenPath, { method: 'PUT', body: { name: 'Qwen renamed' } });
    assert.equal(renamed.status, 200);
    assert.equal(JSON.stringify(await json(renamed)).includes(SECRET), false);
    assert.equal((await json(await adminRequest('/speech'))).entries[1].available, true, 'omitting apiKey preserves the stored key');
    assert.equal((await adminRequest(qwenPath, { method: 'PUT', body: { name: 'Cannot change provider', provider: 'elevenlabs' } })).status, 400, 'provider is immutable');
    assert.equal((await adminRequest(qwenPath, { method: 'PUT', body: { name: 'Bad key', apiKey: ' ' } })).status, 400);
    const replaced = await adminRequest(qwenPath, { method: 'PUT', body: { name: 'Qwen renamed', apiKey: REPLACEMENT_SECRET } });
    assert.equal(replaced.status, 200);
    assert.equal(JSON.stringify(await json(replaced)).includes(REPLACEMENT_SECRET), false, 'replacement keys are not echoed');

    const designPath = '/voice-design/' + qwenId;
    const designInput = { prefix: 'Studio', voicePrompt: '平静的青年女声', previewText: '我们在清晨的第一缕阳光中出发，踏上新的旅程。', language: 'zh', sampleRate: 24000 };
    const create = { action: 'create', ...designInput };
    assert.equal((await adminRequest('/voice-design/' + elevenId, { method: 'POST', body: create })).status, 404);
    for (const change of [{ prefix: '中文' }, { prefix: 'abcdefghijk' }, { language: 'fr' }, { sampleRate: 22050 },
      { voicePrompt: 'a'.repeat(501) }, { previewText: '太短' }, { previewText: 'a'.repeat(201) }, { apiKey: SECRET },
      { targetModel: 'other' }, { action: 'delete' }]) {
      assert.equal((await adminRequest(designPath, { method: 'POST', body: { ...create, ...change } })).status, 400);
    }
    const created = await adminRequest(designPath, { method: 'POST', body: create });
    assert.equal(created.status, 201);
    assert.deepEqual(await json(created), designed);
    const page = await adminRequest(designPath, { method: 'POST', body: { action: 'list', pageIndex: 1 } });
    assert.deepEqual(await json(page), { voices: [], hasMore: false });
    assert.deepEqual(designCalls, [
      { apiKey: REPLACEMENT_SECRET, input: { ...designInput, targetModel } },
      { apiKey: REPLACEMENT_SECRET, pageIndex: 1, pageSize: 10 },
    ]);

    const voices = await adminRequest(`/speech-voices/${qwenId}`);
    assert.deepEqual(await json(voices), { voices: [{ id: 'voice-offline', name: 'Offline voice' }] });
    assert.deepEqual(voiceCalls, [{ provider: 'qwen', apiKey: REPLACEMENT_SECRET }], 'voice lookup receives only the selected connection key');
    assert.equal((await adminRequest('/speech-voices/999999')).status, 404);

    const userPath = `/speech-users/${ai.id}`;
    assert.deepEqual(await json(await adminRequest(userPath)), { entries: (await json(await adminRequest('/speech'))).entries, config: null });
    assert.equal((await adminRequest(`/speech-users/${ordinary.id}`)).status, 404, 'speech configuration can only target AI users');
    const qwenConfig = { entryId: qwenId, model: 'qwen3-tts-flash', voice: 'voice-offline', speed: 1.5, pitch: 1.2 };
    for (const config of [
      { ...qwenConfig, speed: 0.49 }, { ...qwenConfig, speed: 2.01 }, { ...qwenConfig, pitch: 0.49 },
      { ...qwenConfig, pitch: 2.01 }, { ...qwenConfig, stability: 0.5 },
    ]) assert.equal((await adminRequest(userPath, { method: 'PUT', body: { config } })).status, 400, 'Qwen parameters are range and provider checked');
    assert.equal((await adminRequest(userPath, { method: 'PUT', body: { config: { ...qwenConfig, entryId: 999999 } } })).status, 409, 'missing entries cannot be saved');
    const saved = await adminRequest(userPath, { method: 'PUT', body: { config: qwenConfig } });
    assert.equal(saved.status, 200);
    assert.deepEqual((await json(saved)).config, qwenConfig);
    assert.deepEqual((await json(await adminRequest(userPath))).config, qwenConfig, 'configuration survives a fresh GET');

    const elevenConfig = { entryId: elevenId, model: 'eleven_turbo_v2_5', voice: 'voice-offline', speed: 0.7, stability: 1 };
    assert.equal((await adminRequest(userPath, { method: 'PUT', body: { config: { ...elevenConfig, speed: 0.69 } } })).status, 400);
    assert.equal((await adminRequest(userPath, { method: 'PUT', body: { config: { ...elevenConfig, speed: 1.21 } } })).status, 400);
    assert.equal((await adminRequest(userPath, { method: 'PUT', body: { config: { ...elevenConfig, stability: -0.01 } } })).status, 400);
    assert.equal((await adminRequest(userPath, { method: 'PUT', body: { config: { ...elevenConfig, stability: 1.01 } } })).status, 400);
    assert.deepEqual((await json(await adminRequest(userPath, { method: 'PUT', body: { config: elevenConfig } }))).config, elevenConfig);

    assert.equal((await adminRequest('/speech-preview', { method: 'POST', body: { config: qwenConfig, text: 'x'.repeat(201) } })).status, 400, 'preview text is capped at 200 characters');
    const preview = await adminRequest('/speech-preview', { method: 'POST', body: { config: qwenConfig, text: '离线试听' } });
    assert.equal(preview.status, 200);
    assert.equal((await json(preview)).audio, Buffer.from('offline audio').toString('base64'));
    assert.deepEqual(previewCalls, [{ provider: 'qwen', apiKey: REPLACEMENT_SECRET, config: qwenConfig, text: '离线试听' }], 'preview uses the injected offline service');
    const failedPreview = await adminRequest('/speech-preview', { method: 'POST', body: { config: qwenConfig, text: 'trigger sanitized failure' } });
    assert.equal(failedPreview.status, 502);
    assert.equal(JSON.stringify(await json(failedPreview)).includes(REPLACEMENT_SECRET), false, 'upstream errors never reveal API keys');

    const clear = await adminRequest(userPath, { method: 'PUT', body: { config: null } });
    assert.equal(clear.status, 200);
    assert.equal((await json(clear)).config, null);
    assert.equal((await json(await adminRequest(userPath))).config, null, 'cleared configuration remains cleared');

    const internalKeyId = sqlite.models.keyIds('internal:speech:qwen')[0];
    assert.ok(internalKeyId);
    sqlite.models.deleteKey(internalKeyId);
    assert.equal((await adminRequest(designPath, { method: 'POST', body: create })).status, 404);
    const afterKeyDeletion = (await json(await adminRequest('/speech'))).entries as Array<{ id: number }>;
    assert.equal(afterKeyDeletion.some(entry => entry.id === qwenId), false, 'deleting a backing key invalidates its entry');
    assert.equal((await adminRequest(`/speech-voices/${qwenId}`)).status, 404);
    assert.equal((await adminRequest(userPath, { method: 'PUT', body: { config: qwenConfig } })).status, 409, 'invalidated keys cannot be bound');

    const savedBeforeDelete = await adminRequest(userPath, { method: 'PUT', body: { config: elevenConfig } });
    assert.equal(savedBeforeDelete.status, 200);
    const deleted = await adminRequest(`/speech/${elevenId}`, { method: 'DELETE' });
    assert.equal(deleted.status, 200);
    assert.equal((await adminRequest(`/speech/${elevenId}`)).status, 404, 'deleted entries are invalidated');
    assert.deepEqual((await json(await adminRequest(userPath))).config, elevenConfig, 'deleting an entry preserves the saved selection for repair');
    assert.equal((await adminRequest(userPath, { method: 'PUT', body: { config: elevenConfig } })).status, 409);
  } finally {
    service.stop();
    await new Promise<void>(resolve => server.close(() => resolve()));
    sqlite.close();
    try { rmSync(uploadDirectory, { recursive: true, force: true }); } catch { /* 上传管理器可能保留 Windows 目录句柄。 */ }
  }
});
