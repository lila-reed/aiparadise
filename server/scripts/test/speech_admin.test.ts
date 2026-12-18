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
  const cloned = { voiceId: targetModel + '-Sample-test', targetModel };
  const cloneCalls: unknown[] = [];
  const cloudVoices = [
    { voiceId: designed.voiceId, targetModel, status: 'OK', createdAt: '2026-12-18' },
    { voiceId: 'cloud-pending', targetModel, status: 'DEPLOYING', createdAt: '' },
    { voiceId: 'cloud-other-model', targetModel: 'other-model', status: 'OK', createdAt: '' },
  ];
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
    async clone(input) {
      cloneCalls.push({ apiKey, input });
      if (input.prefix === 'Error') throw new Error(apiKey + ' ' + input.audio);
      return cloned;
    },
    async list(pageIndex, pageSize, includeCloned) {
      designCalls.push({ apiKey, pageIndex, pageSize, includeCloned });
      if (includeCloned && pageIndex === 2) {
        return { voices: [{ ...cloned, status: 'OK', createdAt: '' }], hasMore: false };
      }
      return { voices: pageIndex === 0 ? cloudVoices : [], hasMore: pageIndex === 0 };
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
      { apiKey: REPLACEMENT_SECRET, pageIndex: 1, pageSize: 10, includeCloned: true },
    ]);

    // 仅复刻接口接受大于管理请求默认限制的音频，转交给所选千问连接，不回传样本。
    const clonePath = '/voice-clone/' + qwenId;
    const remote = { prefix: 'Sample', audio: 'https://audio.example.org/file.wav?signature=private' };
    const local = { prefix: 'Sample', audio: 'data:audio/wav;base64,' + Buffer.alloc(96 * 1024).toString('base64') };
    const postClone = (body: object) => adminRequest(clonePath, { method: 'POST', body });
    assert.equal((await request(clonePath, { method: 'POST', body: remote })).status, 401);
    assert.equal((await request(clonePath, { method: 'POST', token: tokens.ordinary, body: remote })).status, 403);
    assert.equal((await adminRequest('/voice-clone/' + elevenId, { method: 'POST', body: remote })).status, 404);
    assert.equal((await adminRequest(designPath, { method: 'POST', body: local })).status, 400);
    for (const change of [{ prefix: '无效' }, { targetModel: 'other' }, { apiKey: SECRET }, { audio: 'file:///x.wav' },
      { audio: 'https://user:pass@example.org/a' }, { audio: 'data:image/png;base64,AAAA' }, { audio: 'data:audio/wav;base64,a?' }]) {
      assert.equal((await postClone({ ...remote, ...change })).status, 400);
    }
    assert.equal((await postClone({ ...remote, audio: 'A'.repeat(14 * 1024 * 1024) })).status, 413);
    assert.deepEqual(cloneCalls, []);
    for (const input of [remote, local]) {
      const response = await postClone(input);
      assert.equal(response.status, 201);
      assert.deepEqual(await json(response), cloned);
    }
    assert.deepEqual(cloneCalls, [remote, local].map(input => ({ apiKey: REPLACEMENT_SECRET, input: { ...input, targetModel } })));
    const failure = await postClone({ ...remote, prefix: 'Error' });
    assert.equal(failure.status, 502);
    assert.doesNotMatch(await failure.text(), /offline-speech|signature|example.org/);

    const firstPath = `/speech-voices/${qwenId}`;
    const systemVoices = { voices: [{ id: 'voice-offline', name: 'Offline voice' }] };
    const listVoices = async (path: string) => json(await adminRequest(path));
    assert.deepEqual(await listVoices(firstPath), systemVoices);
    assert.deepEqual(voiceCalls, [{ provider: 'qwen', apiKey: REPLACEMENT_SECRET }], 'voice lookup receives only the selected connection key');
    assert.equal((await adminRequest('/speech-voices/999999')).status, 404);

    // 只给当前模型已审核的云端音色签发保存凭据。
    const query = async (id: number) => json(await adminRequest(`/voice-design/${id}`, {
      method: 'POST', body: { action: 'list', pageIndex: 0 },
    }));
    assert.ok(qwenId);
    const cloud = await query(qwenId);
    const { voiceId, saveToken } = cloud.voices[0];
    assert.ok(typeof saveToken === 'string' && saveToken.length);
    assert.deepEqual(cloud, { voices: [{ ...cloudVoices[0], saveToken }, ...cloudVoices.slice(1)], hasMore: true });
    assert.equal(JSON.stringify(cloud).includes(REPLACEMENT_SECRET), false);

    const save = { method: 'PUT', body: { voiceId, name: '  夜间故事  ', saveToken } };
    const update = (path: string, changes: object = {}) => adminRequest(path, {
      method: 'PUT', body: { ...save.body, ...changes },
    });
    assert.equal((await request(firstPath, save)).status, 401);
    assert.equal((await request(firstPath, { ...save, token: tokens.ordinary, requestOrigin: origin })).status, 403);
    assert.equal((await request(firstPath, { ...save, token: tokens.admin, requestOrigin: 'http://attacker.invalid' })).status, 403);
    assert.equal((await update(`/speech-voices/${elevenId}`)).status, 404);
    assert.equal((await update('/speech-voices/999999')).status, 404);
    for (const changes of [{ name: ' ' }, { name: 'x'.repeat(65) }, { name: 'bad\nname' }, { saveToken: undefined }, { apiKey: SECRET }]) {
      assert.equal((await update(firstPath, changes)).status, 400);
    }
    assert.equal((await update(firstPath, { voiceId: 'cloud-pending' })).status, 409, 'a token cannot be used for another voice');

    const savedVoice = { id: voiceId, name: '夜间故事', saved: true, saveToken };
    const savedVoices = await json(await update(firstPath));
    assert.deepEqual(savedVoices, await listVoices(firstPath));
    assert.deepEqual(savedVoices.voices.filter((item: { saved?: boolean }) => item.saved), [savedVoice]);
    assert.deepEqual(savedVoices.voices.filter((item: { saved?: boolean }) => !item.saved), systemVoices.voices);
    assert.equal(JSON.stringify(savedVoices).includes(REPLACEMENT_SECRET), false);
    assert.deepEqual(await listVoices(`/speech-voices/${elevenId}`), systemVoices, 'ElevenLabs keeps its provider list');

    // 同一云端 ID 可在两条密钥下独立保存、改名和移除。
    const secondId = await add('qwen', 'Second Qwen offline', 'offline-second-qwen-secret');
    assert.ok(secondId);
    const secondPath = `/speech-voices/${secondId}`;
    assert.deepEqual(await listVoices(secondPath), systemVoices);
    assert.equal((await update(secondPath)).status, 409, 'tokens cannot cross keys');
    const secondToken = (await query(secondId)).voices[0].saveToken;
    const secondVoice = { name: '另一条旁白', saveToken: secondToken };
    assert.equal((await update(secondPath, secondVoice)).status, 200);
    assert.equal((await update(secondPath, { ...secondVoice, name: '电台' })).status, 200);
    const secondList = await listVoices(secondPath);
    assert.deepEqual(secondList.voices.filter((item: { id: string }) => item.id === voiceId),
      [{ ...savedVoice, name: '电台', saveToken: secondToken }], 'renaming does not create duplicates');
    const secondEntry = `/speech/${secondId}`;
    await adminRequest(secondEntry, { method: 'PUT', body: { name: 'Rename only' } });
    assert.deepEqual(await listVoices(secondPath), secondList);
    await adminRequest(secondEntry, { method: 'PUT', body: { name: 'Replace key', apiKey: 'offline-new-qwen-secret' } });
    assert.deepEqual(await listVoices(secondPath), systemVoices, 'a replacement key starts with no saved voices');
    assert.equal((await update(secondPath, secondVoice)).status, 409, 'stale tokens cannot write to a replacement key');
    assert.equal((await adminRequest(secondEntry, { method: 'DELETE' })).status, 200);
    assert.deepEqual(await listVoices(firstPath), savedVoices);
    assert.equal((await update(firstPath, { name: null })).status, 200);
    assert.deepEqual(await listVoices(firstPath), systemVoices);

    const clonePage = await json(await adminRequest(designPath, { method: 'POST', body: { action: 'list', pageIndex: 2 } }));
    const savedClone = await update(firstPath, { voiceId: cloned.voiceId, saveToken: clonePage.voices[0].saveToken });
    assert.equal(savedClone.status, 200);
    assert.ok((await listVoices(firstPath)).voices.some((item: { id: string }) => item.id === cloned.voiceId));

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
