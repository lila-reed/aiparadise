import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLegacyDatabase, readPasswordHash } from '../../lilanode/server/scripts/sqlite/test_fixtures.js';
import { test } from 'node:test';

import { DATABASE_FILENAME, startTestServer } from './fixtures/http_server.js';

const DEFAULT_PASSWORD = 'aiparadise';

/** 调用 JSON 接口并断言响应状态。 */
async function call(base: string, route: string, status: number, body?: object | null, cookie?: string, method = 'POST') {
  const headers = new Headers();
  if (cookie) headers.set('Cookie', cookie);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const response = await fetch(base + route, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const payload = await response.json();
  assert.equal(response.status, status, `${method} ${route}: ${JSON.stringify(payload)}`);
  const setCookie = response.headers.get('set-cookie');
  return { payload, setCookie, cookie: setCookie?.split(';')[0] };
}

/** 直接请求管理页面，包括带查询参数和编码的路径。 */
async function checkAdminPages(base: string, expected: number, cookie?: string) {
  const pages = ['/html/manager.html', '/html/%6danager.html?from=test', '/html/llm_chat.html', '/html/llm%5fchat.html?from=test'];
  for (const page of pages) {
    for (const method of ['GET', 'HEAD']) {
      const response = await fetch(base + page, { method, headers: cookie ? { Cookie: cookie } : {} });
      await response.body?.cancel();
      assert.equal(response.status, expected, method + ' ' + page);
    }
  }
}

/** 计算测试要独立核对的数据库摘要。 */
function md5(password: string): string {
  return createHash('md5').update(password).digest('hex');
}

test('登录注册、旧账户迁移、管理员权限与账户安全', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aiparadise-auth-'));
  const filename = join(directory, DATABASE_FILENAME);
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  try {
    createLegacyDatabase(filename);
    const administrators = [
      { username: 'initial-admin', password: 'first-config-password' },
      { username: 'second-admin', password: 'second-config-password' },
      { username: 'existing-player', password: 'ignored-config-password' },
    ];
    server = await startTestServer(directory, administrators);
    const { base } = server;
    const loginPath = '/api/login';
    const managerLoginPath = '/api/manager/login';
    const verifyPath = '/api/login/verify';
    const profilePath = '/api/profile';
    const passwordPath = '/api/profile/password';
    const registerPath = '/api/register';
    const registerPage = await fetch(base + '/index.html?auth=register', { headers: { Cookie: 'aiparadise_token=expired' } });
    assert.equal(registerPage.status, 200);
    assert.equal(registerPage.headers.get('location'), null);
    assert.match(registerPage.headers.get('set-cookie') ?? '', /aiparadise_token=;.*Max-Age=0/);
    assert.match(await registerPage.text(), /scripts\/browser\/auth\/index\.js/);
    assert.equal((await fetch(base + '/html/poker.html')).status, 200);
    const managerPage = await fetch(base + '/html/manager.html', { headers: { Cookie: 'aiparadise_token=expired' } });
    assert.equal(managerPage.status, 403);
    assert.equal(managerPage.headers.get('location'), null);
    assert.match(managerPage.headers.get('set-cookie') ?? '', /aiparadise_token=;.*Max-Age=0/);
    await checkAdminPages(base, 403);
    await call(base, '/api/manager/users', 401, undefined, 'aiparadise_token=expired', 'GET');

    assert.equal(readPasswordHash(filename, 'legacy-player'), null);
    assert.equal(readPasswordHash(filename, 'existing-player'), null);
    assert.equal(readPasswordHash(filename, 'initial-admin'), md5(administrators[0].password));
    assert.equal(readPasswordHash(filename, 'second-admin'), md5(administrators[1].password));
    await call(base, loginPath, 400, { username: 'legacy-player' });
    await call(base, loginPath, 400, { username: 'legacy-player', password: '   ' });
    await call(base, loginPath, 404, { username: 'unknown-player', password: DEFAULT_PASSWORD });
    assert.equal(readPasswordHash(filename, 'unknown-player'), undefined);
    await call(base, loginPath, 403, { username: 'legacy-player', password: 'wrong' });
    const legacy = await call(base, loginPath, 200, { username: 'legacy-player', password: DEFAULT_PASSWORD });
    assert.equal(readPasswordHash(filename, 'legacy-player'), md5(DEFAULT_PASSWORD));
    await call(base, managerLoginPath, 200, { username: 'legacy-admin', password: DEFAULT_PASSWORD });
    assert.equal(readPasswordHash(filename, 'legacy-admin'), md5(DEFAULT_PASSWORD));
    await call(base, managerLoginPath, 403, { username: 'existing-player', password: administrators[2].password });
    await call(base, managerLoginPath, 403, { username: 'unknown-player', password: DEFAULT_PASSWORD });
    assert.equal(readPasswordHash(filename, 'unknown-player'), undefined);

    const password = ' player-secret ';
    const username = 'new-player';
    await call(base, registerPath, 400, null);
    await call(base, registerPath, 400, { username, password: '', confirmPassword: '' });
    await call(base, registerPath, 400, { username, password, confirmPassword: 'different' });
    const registration = await call(base, registerPath, 200, { username, password, confirmPassword: password, role: 'super_administrator' });
    assert.equal(registration.setCookie, null);
    assert.equal(readPasswordHash(filename, username), md5(password));
    await call(base, registerPath, 400, { username, password, confirmPassword: password });
    await call(base, loginPath, 403, { username, password: password.trim() });
    const player = await call(base, loginPath, 200, { username, password });
    assert.ok(player.cookie);
    const playerSession = await call(base, verifyPath, 200, undefined, player.cookie);
    assert.equal(playerSession.payload.role, 'ordinary_user');
    await checkAdminPages(base, 403, player.cookie);

    await call(base, managerLoginPath, 403, { username, password }, player.cookie);
    const manager = await call(base, managerLoginPath, 200, administrators[0], player.cookie);
    assert.ok(manager.cookie);
    assert.notEqual(manager.cookie, player.cookie);
    await checkAdminPages(base, 200, manager.cookie);
    assert.equal((await call(base, verifyPath, 200, undefined, player.cookie)).payload.role, 'ordinary_user');
    const usersPath = '/api/manager/users';
    const users = await call(base, usersPath, 200, undefined, manager.cookie, 'GET');
    assert.ok(users.payload.users.every((user: object) => !Object.hasOwn(user, 'password_hash')));
    assert.equal(users.payload.users.find((user: { username: string }) => user.username === 'existing-player').role, 'ordinary_user');

    const userPath = `${usersPath}/${registration.payload.userId}`;
    const rolePath = `${userPath}/role`;
    const resetPath = `${userPath}/reset-password`;
    await call(base, rolePath, 403, { role: 'super_administrator' }, player.cookie, 'PATCH');
    await call(base, resetPath, 403, undefined, player.cookie);
    await call(base, rolePath, 400, { role: 'invalid' }, manager.cookie, 'PATCH');
    await call(base, rolePath, 200, { role: 'super_administrator' }, manager.cookie, 'PATCH');
    assert.equal((await call(base, verifyPath, 200, undefined, player.cookie)).payload.role, 'super_administrator');
    await call(base, rolePath, 200, { role: 'bot' }, manager.cookie, 'PATCH');
    await call(base, verifyPath, 401, undefined, player.cookie);
    await call(base, loginPath, 400, { username, password });
    await call(base, rolePath, 200, { role: 'other' }, manager.cookie, 'PATCH');
    const other = await call(base, loginPath, 200, { username, password });
    await call(base, resetPath, 200, undefined, manager.cookie);
    await call(base, verifyPath, 401, undefined, other.cookie);
    await call(base, loginPath, 403, { username, password });

    const current = await call(base, loginPath, 200, { username, password: DEFAULT_PASSWORD });
    const otherSession = await call(base, loginPath, 200, { username, password: DEFAULT_PASSWORD });
    const newPassword = 'new-player-password';
    await call(base, passwordPath, 403, { currentPassword: 'wrong', newPassword, confirmPassword: newPassword }, current.cookie, 'PATCH');
    await call(base, passwordPath, 400, { currentPassword: DEFAULT_PASSWORD, newPassword, confirmPassword: 'different' }, current.cookie, 'PATCH');
    await call(base, passwordPath, 200, { currentPassword: DEFAULT_PASSWORD, newPassword, confirmPassword: newPassword }, current.cookie, 'PATCH');
    assert.equal(readPasswordHash(filename, username), md5(newPassword));
    await call(base, verifyPath, 401, undefined, otherSession.cookie);
    const profile = await call(base, profilePath, 200, undefined, current.cookie, 'GET');
    assert.ok(!Object.hasOwn(profile.payload.user, 'password_hash'));
    await call(base, profilePath, 403, { password: DEFAULT_PASSWORD }, current.cookie, 'DELETE');
    const deletion = await call(base, profilePath, 200, { password: newPassword, userId: legacy.payload.userId }, current.cookie, 'DELETE');
    assert.match(deletion.setCookie ?? '', /Max-Age=0/);
    assert.equal(readPasswordHash(filename, username), undefined);
    await call(base, verifyPath, 401, undefined, current.cookie);
    await call(base, profilePath, 200, undefined, legacy.cookie, 'GET');

    const changedAdminPassword = 'changed-admin-password';
    await call(base, passwordPath, 200, {
      currentPassword: administrators[0].password, newPassword: changedAdminPassword, confirmPassword: changedAdminPassword,
    }, manager.cookie, 'PATCH');
    await server.stop();
    server = await startTestServer(directory, administrators);
    await call(server.base, managerLoginPath, 403, administrators[0]);
    const restartedAdmin = await call(server.base, managerLoginPath, 200, {
      username: administrators[0].username, password: changedAdminPassword,
    });
    const oldPlayer = await call(server.base, loginPath, 200, { username: 'existing-player', password: DEFAULT_PASSWORD });
    assert.equal((await call(server.base, verifyPath, 200, undefined, oldPlayer.cookie)).payload.role, 'ordinary_user');

    await call(server.base, '/api/manager/reset-database', 200, undefined, restartedAdmin.cookie);
    await call(server.base, verifyPath, 401, undefined, restartedAdmin.cookie);
    await call(server.base, managerLoginPath, 200, administrators[0]);
    await call(server.base, managerLoginPath, 200, administrators[1]);
  } finally {
    await server?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
