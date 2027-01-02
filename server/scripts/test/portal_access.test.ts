import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startTestServer } from './fixtures/http_server.js';

const ADMIN = { username: 'portal-admin', password: 'portal-admin-password' };
const USER = { username: 'portal-user', password: 'portal-user-password' };
const ENDPOINT = '/api/manager/portal';
const DISABLED = ['poker', 'ai_user'];

/** 发送 JSON 并在需要时附加会话。 */
function send(base: string, path: string, method: string, body?: unknown, cookie?: string) {
  return fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** 登录临时测试账号并返回会话。 */
async function login(base: string, account: typeof ADMIN, administrator: boolean) {
  const response = await send(base, administrator ? '/api/manager/login' : '/api/login', 'POST', account);
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie');
  assert.ok(cookie);
  return cookie.split(';')[0];
}

type PortalEntry = { key: string; defaultAllowUser: boolean; override: boolean | null };
type PortalGroup = { entries: PortalEntry[] };

/** 读取管理员看到的可配置入口。 */
async function entries(base: string, cookie: string) {
  const response = await fetch(base + ENDPOINT, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  const body = await response.json() as { groups: PortalGroup[] };
  return body.groups.flatMap(group => group.entries);
}

/** 核对首页权限与真实页面访问权限。 */
async function checkPage(base: string, path: string, allowed: boolean, user: string, admin: string, portalPath = path) {
  const response = await fetch(base + '/config/portal.json');
  assert.equal(response.status, 200);
  const body = await response.json() as { groups: { entries: { path: string; allowUser: boolean; allowAdmin: boolean }[] }[] };
  const entry = body.groups.flatMap(group => group.entries).find(item => item.path === portalPath);
  assert.ok(entry);
  assert.equal(entry.allowUser, allowed);
  assert.equal(entry.allowAdmin, true);
  for (const cookie of [undefined, user, admin]) {
    const status = await fetch(base + path, { method: 'HEAD', headers: cookie ? { Cookie: cookie } : {} });
    assert.equal(status.status, cookie === admin || allowed ? 200 : 403, path);
  }
}

/** 通过管理员停机接口等待服务释放临时数据库。 */
async function shutdown(server: Awaited<ReturnType<typeof startTestServer>>, cookie: string) {
  const exited = once(server.child, 'exit', { signal: AbortSignal.timeout(12_000) });
  const response = await send(server.base, '/api/manager/shutdown', 'POST', undefined, cookie);
  assert.equal(response.status, 200);
  assert.equal((await exited)[0], 0);
}

test('门户权限支持管理员部分更新、持久化和恢复默认', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'paradise-portal-'));
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  try {
    server = await startTestServer(directory, [ADMIN], DISABLED);
    let base = server.base;
    const registration = await send(base, '/api/register', 'POST', { ...USER, confirmPassword: USER.password });
    assert.equal(registration.status, 200);
    let user = await login(base, USER, false);
    let admin = await login(base, ADMIN, true);

    for (const method of ['GET', 'PATCH']) {
      for (const cookie of [undefined, user]) {
        const response = await send(base, ENDPOINT, method, method === 'PATCH' ? { overrides: {} } : undefined, cookie);
        assert.equal(response.status, 403);
      }
    }
    const initial = await entries(base, admin);
    const byKey = (items: PortalEntry[], key: string) => {
      const entry = items.find(item => item.key === key);
      assert.ok(entry, key);
      return entry;
    };
    assert.equal(byKey(initial, '/html/tank.html').defaultAllowUser, true);
    assert.equal(byKey(initial, '/html/llm_chat.html').defaultAllowUser, false);
    assert.equal(byKey(initial, 'ra2remake').defaultAllowUser, true);
    assert.equal(byKey(initial, '/html/tank.html').override, null);
    assert.ok(!initial.some(item => ['/html/manager.html', '/html/ai_settings.html', '/html/snake01.match.html', '/html/tank_match.html', '/html/poker.html'].includes(item.key)));
    await checkPage(base, '/html/tank.html', true, user, admin);
    await checkPage(base, '/html/llm_chat.html', false, user, admin);

    const patch = (overrides: Record<string, unknown>) => send(base, ENDPOINT, 'PATCH', { overrides }, admin);
    assert.equal((await fetch(base + '/html/ai_settings.html', { headers: { Cookie: admin } })).status, 200);
    assert.equal((await fetch(base + '/html/%61i_settings.html', { headers: { Cookie: user } })).status, 403);
    const arena = '/html/agent_arena.html';
    for (const allow of [false, null]) {
      assert.equal((await patch({ [arena]: allow })).status, 200);
      for (const path of [arena, '/html/snake01.match.html', '/html/tank_match.html']) {
        await checkPage(base, path, allow === null, user, admin, arena);
      }
    }
    const saved = await patch({ '/html/tank.html': false, '/html/llm_chat.html': true, ra2remake: false });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json() as { groups: PortalGroup[] };
    assert.equal(byKey(savedBody.groups.flatMap(group => group.entries), '/html/tank.html').override, false);
    await checkPage(base, '/html/tank.html', false, user, admin);
    await checkPage(base, '/html/llm_chat.html', true, user, admin);
    assert.equal(byKey(await entries(base, admin), 'ra2remake').override, false);
    const url = 'https://example.org/play';
    assert.equal((await send(base, '/api/manager/ra2remake', 'PATCH', { url }, admin)).status, 200);
    const portal = await (await fetch(base + '/config/portal.json')).json();
    const links = portal.groups.flatMap((group: { entries: { path: string; allowUser: boolean }[] }) => group.entries);
    assert.equal(links.find((item: { path: string }) => item.path === url)?.allowUser, false);
    assert.equal((await fetch(base + '/html/%74ank.html')).status, 403);

    for (const key of ['/html/manager.html', '/html/ai_settings.html', '/html/snake01.match.html', '/html/tank_match.html', '/html/poker.html', '/html/missing.html']) {
      assert.equal((await patch({ '/html/tank.html': true, [key]: true })).status, 400, key);
      assert.equal(byKey(await entries(base, admin), '/html/tank.html').override, false, 'invalid batch is atomic');
    }
    assert.equal((await patch({ '/html/tank.html': 'false' })).status, 400);
    for (const overrides of [null, [], {}, false]) {
      assert.equal((await send(base, ENDPOINT, 'PATCH', { overrides }, admin)).status, 400);
    }
    assert.equal((await patch({ '/html/tank.html': null })).status, 200);
    assert.equal(byKey(await entries(base, admin), '/html/tank.html').override, null);
    await checkPage(base, '/html/tank.html', true, user, admin);
    await shutdown(server, admin);

    server = await startTestServer(directory, [ADMIN], DISABLED);
    base = server.base;
    admin = await login(base, ADMIN, true);
    user = await login(base, USER, false);
    const restored = await entries(base, admin);
    assert.equal(byKey(restored, '/html/tank.html').override, null);
    assert.equal(byKey(restored, '/html/llm_chat.html').override, true);
    assert.equal(byKey(restored, 'ra2remake').override, false);
    await checkPage(base, '/html/llm_chat.html', true, user, admin);
    assert.equal((await patch({ '/html/llm_chat.html': null, ra2remake: null })).status, 200);
    assert.equal(byKey(await entries(base, admin), 'ra2remake').override, null);
    await checkPage(base, '/html/llm_chat.html', false, user, admin);
    assert.equal((await fetch(base + '/html/manager.html', { method: 'HEAD', headers: { Cookie: admin } })).status, 200);
    assert.equal((await fetch(base + '/html/manager.html', { method: 'HEAD', headers: { Cookie: user } })).status, 403);
    assert.equal((await patch({ '/html/tank.html': false })).status, 200);
    assert.equal((await send(base, '/api/manager/reset-database', 'POST', undefined, admin)).status, 200);
    admin = await login(base, ADMIN, true);
    assert.equal(byKey(await entries(base, admin), '/html/tank.html').override, null);
    assert.equal((await fetch(base + '/html/tank.html', { method: 'HEAD' })).status, 200);
    await shutdown(server, admin);
  } finally {
    await server?.stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});
