import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer, request, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHost } from '../platform/application.js';
import { loadPortal } from '../platform/resources.js';
import { PluginHost, type Plugin } from '../platform/plugin_host.js';
import { ShutdownLifecycleManager } from '../../lilanode/server/scripts/utility/shutdown_lifecycle_manager.js';
import { startTestServer } from './fixtures/http_server.js';

const ADMIN = { username: 'test-admin', password: 'test-password' };
const BASE = 'http://localhost';
const STOP_TIMEOUT_MS = 12_000;
const NO_AI = ['ai_user', 'model_admin', 'llm_chat', 'agent_lab'];

/** 不构造业务服务即可校验注册冲突。 */
function stub(id: string, root: string): Plugin {
  return { id, http: { root, create() { throw new Error('不应创建停用的插件'); } } };
}

test('校验插件名称、保留路径、路径段冲突与停用列表', () => {
  assert.throws(() => createHost(['typo']), /未登记/);
  assert.throws(() => createHost(['poker', 'poker']), /不重复/);
  assert.throws(() => new PluginHost([{ id: 'same' }, { id: 'same' }]), /重复/);
  assert.throws(() => new PluginHost([stub('a', '/api/a'), stub('b', '/api/a/b')]), /冲突/);
  assert.throws(() => new PluginHost([stub('a', '/api/login/other')], [], ['/api/login']), /冲突/);
  const host = new PluginHost([stub('a', '/api/a')], ['a']);
  const server = createServer();
  host.mount(server, undefined, new ShutdownLifecycleManager());
  assert.equal(host.handle({} as IncomingMessage, new URL('/api/ab', BASE)), undefined);
});

test('停用坦克本地游戏不影响实验台和坦克编程赛', async () => {
  const root = await realpath(new URL('../../resources/', import.meta.url));
  const portal = await loadPortal(root, createHost(['tank']));
  assert.equal(portal.pages.get(join(root, 'html', 'tank.html')).disabled, true);
  assert.equal(portal.pages.get(join(root, 'html', 'tank_match.html')).disabled, false);
  const content = portal.content.toString();
  assert.ok(content.includes('/html/agent_arena.html'));
  assert.ok(!content.includes('/html/tank_match.html'));
  assert.ok(!content.includes('/html/tank.html'));
});

test('部分装配失败后逆序释放服务，单项失败不影响后续收尾', async () => {
  const order: string[] = [];
  const lifecycle = new ShutdownLifecycleManager();
  lifecycle.registerShutdownHandler(() => { order.push('storage'); });
  const host = new PluginHost([{
    id: 'test',
    http: {
      root: '/api/test',
      create: () => ({
        handle: () => ({ statusCode: 200, headers: {}, body: 'ok' }),
        stop() { order.push('service'); throw new Error('stop'); },
      }),
    },
  }, stub('broken', '/api/broken')]);
  assert.throws(() => host.mount(createServer(), undefined, lifecycle), /不应创建/);
  await assert.rejects(lifecycle.notifyShutdown(), AggregateError);
  await lifecycle.notifyShutdown();
  assert.deepEqual(order, ['service', 'storage']);
});

/** 已挂载的房间会拒绝缺少同源信息的请求，未知端点由宿主拒绝。 */
async function upgradeStatus(url: string) {
  const client = request(url, { headers: { Connection: 'Upgrade', Upgrade: 'websocket' } });
  const response = once(client, 'response');
  client.end();
  const [incoming] = await response;
  incoming.resume();
  return incoming.statusCode;
}

for (const minimal of [true, false]) {
  test(minimal ? '关闭 AI、扑克与棋馆后无需 Mastra，保留账号和其余房间' : '默认配置保留全部入口、管理员权限和联机分发', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'paradise-plugins-'));
    let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
    try {
      server = await startTestServer(directory, [ADMIN], minimal ? [...NO_AI, 'poker', 'board'] : undefined);
      const { base, child } = server;
      const portal = await (await fetch(base + '/config/portal.json')).json();
      const paths = portal.groups.flatMap((group: { entries: { path: string }[] }) => group.entries.map(entry => entry.path));
      assert.ok(paths.includes('/html/snake01.html'));
      assert.ok(paths.includes('https://ra2remake.lila.zone'));
      assert.ok(paths.includes('/html/tank.html'));
      assert.ok(portal.enabledPlugins.includes('tank'));
      assert.equal((await fetch(base + '/html/tank.html', { method: 'HEAD' })).status, 200);
      assert.equal((await fetch(base + '/scripts/common/games/tank/tank_engine.js', { method: 'HEAD' })).status, 200);
      assert.ok(paths.includes('/html/manager.html'));
      assert.ok(paths.includes('/html/bill.html'));
      assert.equal(paths.includes('/html/poker.html'), !minimal);
      assert.equal(paths.includes('/html/board.html'), !minimal);
      assert.equal(paths.includes('/html/agent_lab.html'), !minimal);
      assert.equal(paths.includes('/html/voice_studio.html'), !minimal);
      assert.equal((await fetch(base + '/html/voice_studio.html', { method: 'HEAD' })).status, minimal ? 404 : 403);
      const publicAIPagePaths = ['/html/ai_users.html', '/html/agent_lab.html', '/html/agent_arena.html', '/html/ra2_match.html'];
      const legacy = ['/html/snake01.match.html', '/html/tank_match.html'];
      for (const path of legacy) assert.ok(!paths.includes(path));
      const groupPaths = (title: string) => portal.groups.find((group: { title: string }) => group.title === title)
        ?.entries.map((entry: { path: string }) => entry.path) ?? [];
      assert.deepEqual(groupPaths('AI 家园'), minimal ? [] : [
        '/html/ai_users.html', '/html/llm_chat.html', '/html/voice_studio.html', '/html/agent_lab.html',
      ]);
      assert.deepEqual(groupPaths('AI 赛事'), minimal ? [] : ['/html/agent_arena.html', '/html/ra2_match.html']);
      assert.deepEqual(groupPaths('游戏入口').slice(-3), ['/html/snake01.html', '/html/tank.html', 'https://ra2remake.lila.zone']);
      assert.deepEqual(groupPaths('管理员功能'), minimal ? ['/html/manager.html'] : ['/html/manager.html', '/html/ai_settings.html']);
      assert.equal((await fetch(base + '/html/ai_settings.html')).status, minimal ? 404 : 403);
      assert.equal(portal.enabledPlugins.includes('model_admin'), !minimal);
      assert.equal(existsSync(join(directory, 'mastra.sqlite')), !minimal);
      for (const path of ['/html/oni_helper.html', '/config/oni_atlas.json', '/image/%6fni/AdvancedCraftingTable.png?v=1', '/api/oni-helper']) {
        assert.equal((await fetch(base + path)).status, 404, path);
      }
      assert.equal(paths.includes('/html/oni_helper.html'), false);
      assert.equal((await fetch(base + '/html/llm%5fchat.html', { method: 'HEAD' })).status, minimal ? 404 : 403);
      for (const path of ['/html/%70oker.html', '/html/%62oard.html', '/config/board_rules.json', '/css/board.css',
        '/scripts/browser/games/board/board_page.js', '/scripts/common/games/board/board_game.js',
        ...publicAIPagePaths, ...legacy]) {
        assert.equal((await fetch(base + path, { method: 'HEAD' })).status, minimal ? 404 : 200, path);
      }
      for (const path of ['/api/manager/models', '/api/llm-chat', '/api/agent-lab/options', '/api/agent-lab/tank-matches', '/api/agent-lab/ra2-matches', '/api/agent-lab/ra2-cups']) {
        const response = await fetch(base + path);
        assert.equal(response.status, minimal ? 404 : 401, path);
        await response.body?.cancel();
      }
      const response = await fetch(base + '/api/manager/ai-users');
      assert.equal(response.status, minimal ? 404 : 200);
      if (!minimal) {
        const body = await response.json();
        assert.ok(body.aiUsers.length > 0);
        const entry = body.aiUsers[0];
        assert.deepEqual(Object.keys(entry.aiUser.group).sort(), ['creatorName', 'id', 'videos']);
        assert.deepEqual(Object.keys(entry.aiUser.base).sort(), ['description', 'gender', 'id', 'name', 'nickname', 'race', 'videos']);
        assert.ok(entry.logoPath.startsWith('/image/ai/'));
        const entryUrl = `${base}/api/manager/ai-users/${encodeURIComponent(entry.aiUser.base.id)}`;
        const create = await fetch(`${entryUrl}/create-role`, { method: 'POST' });
        assert.equal(create.status, 403, 'guest cannot create an AI role');
        for (const action of ['cartoon-actions', 'chibi-animations']) {
          const resources = await fetch(`${entryUrl}/${action}`);
          assert.equal(resources.status, 200, `guest can read ${action}`);
          const body = await resources.json();
          assert.ok(Array.isArray(body.resources) && body.resources.length > 0);
        }
        const ordinaryPassword = 'ordinary-user-password';
        const registration = await fetch(base + '/api/register', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'ordinary-user', password: ordinaryPassword, confirmPassword: ordinaryPassword }),
        });
        assert.equal(registration.status, 200);
        const ordinaryLogin = await fetch(base + '/api/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'ordinary-user', password: ordinaryPassword }),
        });
        assert.equal(ordinaryLogin.status, 200);
        const ordinaryHeaders = { Cookie: ordinaryLogin.headers.get('set-cookie')!.split(';')[0] };
        assert.equal((await fetch(base + '/api/manager/ra2remake', { method: 'PATCH', headers: ordinaryHeaders })).status, 403);
        assert.equal((await fetch(base + '/api/manager/ai-users', { headers: ordinaryHeaders })).status, 200,
          'ordinary users can read the AI directory');
        assert.equal((await fetch(`${entryUrl}/cartoon-actions`, {
          headers: ordinaryHeaders,
        })).status, 200, 'ordinary users can read AI image resources');
        assert.equal((await fetch(`${entryUrl}/create-role`, {
          method: 'POST', headers: ordinaryHeaders,
        })).status, 403, 'ordinary users cannot create an AI role');
      }
      if (minimal) assert.equal((await fetch(base + '/api/agent-lab/runs', { method: 'POST' })).status, 404);
      for (const game of ['poker', 'mahjong', 'board', 'deduction', 'interaction', 'unknown']) {
        assert.equal(await upgradeStatus(base + '/api/' + game + '/rooms?v=1'),
          game === 'unknown' || (minimal && ['poker', 'board'].includes(game)) ? 404 : 403, game);
      }
      const login = await fetch(base + '/api/manager/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ADMIN),
      });
      assert.equal(login.status, 200);
      const headers = { Cookie: login.headers.get('set-cookie')!.split(';')[0] };
      const endpoint = base + '/api/manager/ra2remake';
      const saveUrl = (url: string) => fetch(endpoint, {
        method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ url }),
      });
      assert.equal((await fetch(endpoint, { method: 'PATCH' })).status, 403);
      const custom = 'https://example.org/play?mod=yr#start';
      assert.equal((await saveUrl(custom)).status, 200);
      for (const bad of ['javascript:alert(1)', '//example.org', 'https://me:secret@example.org', '']) {
        assert.equal((await saveUrl(bad)).status, 400);
      }
      assert.equal((await (await fetch(endpoint, { headers })).json()).url, custom);
      const updated = await (await fetch(base + '/config/portal.json')).json();
      assert.ok(updated.groups.some((group: { entries: { path: string }[] }) => group.entries.some(entry => entry.path === custom)));
      assert.equal((await fetch(base + '/html/voice_studio.html', { headers, method: 'HEAD' })).status, minimal ? 404 : 200);
      assert.equal((await fetch(base + '/lilanode/server/resources/scripts/common/agent_protocol.js')).status, 404);
      const protocol = await fetch(base + '/scripts/common/agent_protocol.js');
      assert.equal(protocol.status, 200);
      assert.match(await protocol.text(), /AGENT_EVENT/);
      assert.equal((await fetch(base + '/lilanode/server/config/llms.json')).status, 404);
      const card = await fetch(base + '/image/poker/back.png?v=1', { method: 'HEAD' });
      assert.equal(card.status, minimal ? 404 : 200);
      const tile = await fetch(base + '/image/mahjong/back.png?v=1', { method: 'HEAD' });
      const backdrop = await fetch(base + '/image/board/mountains.png?v=1', { method: 'HEAD' });
      assert.equal(backdrop.status, minimal ? 404 : 200);
      if (!minimal) assert.equal(backdrop.headers.get('cache-control'), tile.headers.get('cache-control'));
      assert.equal(tile.headers.get('cache-control'), 'public, max-age=31536000, immutable');
      if (!minimal) {
        assert.equal(card.headers.get('cache-control'), tile.headers.get('cache-control'));
        assert.equal((await fetch(base + '/api/manager/ai-users', { headers })).status, 200);
      }
      const exit = once(child, 'exit', { signal: AbortSignal.timeout(STOP_TIMEOUT_MS) });
      const stopped = await fetch(base + '/api/manager/shutdown', { headers, method: 'POST' });
      assert.equal(stopped.status, 200);
      assert.equal((await exit)[0], 0);
      await assert.rejects(fetch(base + '/'));
    } finally {
      await server?.stop();
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}
