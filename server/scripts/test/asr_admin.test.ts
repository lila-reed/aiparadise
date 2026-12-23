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
import { listGameASR, transcribeGameAudio } from '../features/model_admin/asr_admin.js';
import { SpeechAdmin } from '../features/model_admin/speech_admin.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { initializeUploadManager } from '../utility/upload_manager.js';

const HOST = '127.0.0.1';
const ROOT = '/api/manager/models';
const SECRET = 'offline-asr-secret-never-return';

function catalog() {
  return new LLMConfig([{ id: 'offline-provider', name: 'Offline', base_url: 'http://127.0.0.1/offline', default_model: 'offline',
    client_urls: { completions: '', responses: '', anthropic: '' },
    client_config: { completions: { headers: {}, default_request: {} }, responses: { headers: {}, default_request: {} }, anthropic: { headers: {}, default_request: {} } } }]);
}

test('ModelAdmin ASR routes isolate internal keys and game speech reuses valid AI configuration', async () => {
  const uploadDirectory = mkdtempSync(join(tmpdir(), 'aiparadise-asr-admin-'));
  initializeSqliteManager(':memory:'); initializeUploadManager(uploadDirectory); initializeLoginManager();
  const sqlite = getSqliteManager();
  const admin = sqlite.createUser(`asr-admin-${randomUUID()}`, EUserRole.SuperAdministrator);
  const ordinary = sqlite.createUser(`asr-user-${randomUUID()}`, EUserRole.OrdinaryUser);
  const ai = sqlite.createUser(`asr-ai-${randomUUID()}`, EUserRole.AIAgent, { nickname: 'ASR AI', avatarPath: '' });
  const tokens = { admin: randomUUID(), ordinary: randomUUID() };
  sqlite.createLoginSession(tokens.admin, admin.id); sqlite.createLoginSession(tokens.ordinary, ordinary.id);
  const spoken: unknown[] = [];
  const speech = new SpeechAdmin({
    listSpeechVoices: async () => [],
    previewSpeech: async (provider, apiKey, config, text) => {
      spoken.push({ provider, apiKey, config, text });
      if (text === 'upstream error') throw new Error('sensitive upstream ' + apiKey);
      return Buffer.from('speech-audio');
    },
  });
  const service = new ModelAdmin(catalog(), undefined, undefined, undefined, speech);
  let origin = '';
  const server = createServer(async (request, response) => {
    const result = await service.handle(request, new URL(request.url ?? '/', origin));
    response.writeHead(result.statusCode, result.headers).end(result.body);
  });
  try {
    await once(server.listen(0, HOST), 'listening');
    origin = `http://${HOST}:${(server.address() as AddressInfo).port}`;
    const request = (path: string, options: { method?: string; token?: string; body?: object; requestOrigin?: string } = {}) => fetch(origin + ROOT + path, {
      method: options.method ?? 'GET', headers: {
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.requestOrigin ? { Origin: options.requestOrigin } : {}),
      }, body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const call = (path: string, options: { method?: string; body?: object } = {}) => request(path, { ...options, token: tokens.admin, requestOrigin: origin });
    const json = async (r: Response) => r.json() as Promise<Record<string, any>>;
    assert.equal((await request('/asr')).status, 401);
    assert.equal((await request('/asr', { token: tokens.ordinary, requestOrigin: origin })).status, 403);
    assert.equal((await request('/asr', { token: tokens.admin, requestOrigin: 'http://attacker.invalid' })).status, 403);
    for (const invalid of [
      { name: 'x', model: 'bad', region: 'cn-beijing', workspaceId: 'valid-workspace', apiKey: SECRET },
      { name: 'x', model: 'qwen-audio-3.1-asr-flash', region: 'cn-beijing', workspaceId: '-bad', apiKey: SECRET },
      { name: 'x', model: 'qwen-audio-3.1-asr-flash', region: 'cn-beijing', workspaceId: 'valid-workspace', apiKey: SECRET, extra: true },
    ]) assert.equal((await call('/asr', { method: 'POST', body: invalid })).status, 400);
    const value = { name: 'Qwen speech to text', model: 'qwen-audio-3.1-asr-flash', region: 'cn-beijing', workspaceId: 'valid-workspace', apiKey: SECRET };
    const created = await call('/asr', { method: 'POST', body: value });
    assert.equal(created.status, 201);
    const listing = await json(created);
    assert.deepEqual(listing.entries, [{ id: 1, name: value.name, model: value.model, region: value.region, workspaceId: value.workspaceId, available: true }]);
    assert.doesNotMatch(JSON.stringify(listing), /offline-asr-secret|key_id/);
    assert.deepEqual((await json(await call(''))).keys, [], 'general key list excludes ASR internal key');
    const keyId = sqlite.models.keyIds('internal:asr:qwen')[0];
    assert.ok(keyId);
    assert.equal((await call(`/keys/${keyId}`, { method: 'DELETE' })).status, 404, 'generic key delete cannot remove ASR key');
    const updated = await call('/asr/1', { method: 'PUT', body: { ...value, name: 'Renamed', apiKey: undefined } });
    assert.equal(updated.status, 200);
    assert.equal((await json(updated)).entries[0].available, true, 'omitted apiKey preserves secret');
    assert.equal((await call('/asr/1', { method: 'PUT', body: { ...value, name: 'Rotated', apiKey: 'replacement-asr-secret' } })).status, 200);
    assert.deepEqual((await json(await call('/asr'))).entries[0].name, 'Rotated');
    assert.deepEqual(listGameASR(), [{ id: 1, name: 'Rotated', model: value.model }]);
    const originalFetch = globalThis.fetch;
    let recognitionRequest: RequestInit | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      recognitionRequest = init;
      return new Response(JSON.stringify({ output: { text: 'recognized words' } }), { status: 200 });
    }) as typeof fetch;
    try {
      assert.equal(await transcribeGameAudio(1, Buffer.from('offline audio'), 'wav', new AbortController().signal), 'recognized words');
      assert.match(String(recognitionRequest?.headers && (recognitionRequest.headers as Record<string, string>).authorization), /Bearer replacement-asr-secret/);
      assert.equal(JSON.stringify(recognitionRequest?.body).includes('replacement-asr-secret'), false);
    } finally { globalThis.fetch = originalFetch; }

    assert.equal((await call('/speech', { method: 'POST', body: { provider: 'qwen', name: 'Voice connection', apiKey: 'speech-secret' } })).status, 201);
    const voiceId = (await json(await call('/speech'))).entries[0].id as number;
    const config = { entryId: voiceId, model: 'qwen3-tts-flash', voice: 'voice-offline', speed: 1.4, pitch: 1.2 };
    assert.equal((await call(`/speech-users/${ordinary.id}`)).status, 404, 'only AI users have speech configuration');
    assert.equal((await call(`/speech-users/${ai.id}`, { method: 'PUT', body: { config } })).status, 200);
    assert.equal(speech.hasGameVoice(ai.id), true);
    assert.equal(speech.hasGameVoice(ordinary.id), false);
    assert.deepEqual(await speech.synthesizeGameVoice(ai.id, 'game line', new AbortController().signal), Buffer.from('speech-audio'));
    assert.deepEqual(spoken[0], { provider: 'qwen', apiKey: 'speech-secret', config, text: 'game line' });
    await assert.rejects(speech.synthesizeGameVoice(ordinary.id, 'game line', new AbortController().signal), /Speech synthesis failed/);
    await assert.rejects(speech.synthesizeGameVoice(ai.id, 'upstream error', new AbortController().signal), error => {
      assert.equal((error as Error).message, 'Speech synthesis failed');
      assert.doesNotMatch((error as Error).message, /speech-secret/);
      return true;
    });
    const aborted = new AbortController(); aborted.abort(new Error('private cancellation reason'));
    await assert.rejects(speech.synthesizeGameVoice(ai.id, 'game line', aborted.signal), error => {
      assert.equal((error as Error).message, 'Speech synthesis failed'); return true;
    });
    assert.equal((await call('/asr/1', { method: 'DELETE' })).status, 200);
    assert.deepEqual((await json(await call('/asr'))).entries, []);
  } finally {
    service.stop(); await new Promise<void>(resolve => server.close(() => resolve())); sqlite.close();
    try { rmSync(uploadDirectory, { recursive: true, force: true }); } catch { /* Windows may retain an upload handle. */ }
  }
});
