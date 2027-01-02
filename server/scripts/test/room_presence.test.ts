import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { createServer, request as requestHttp } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import authConfig from '../../config/auth.json';
import { ROOM_CONNECTION_CLOSE } from '../../resources/scripts/common/games/room_connection_protocol.js';
import { DeductionRooms } from '../game/deduction/deduction_rooms.js';
import { InteractionRooms } from '../game/interaction/interaction_rooms.js';
import { MahjongRooms } from '../game/mahjong/mahjong_rooms.js';
import { PokerRooms } from '../game/poker/poker_rooms.js';
import { publicSeatProfile } from '../game/room_presence.js';
import { getLoginManager, initializeLoginManager } from '../login/login_manager.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { initializeUploadManager } from '../utility/upload_manager.js';

const RETENTION_SECONDS = 1;
const PASSWORD = 'TestRoom!572';
const POKER_CREATE = { type: 'create', settings: { mode: 'hearts', rule: 100, types: ['human', 'human', 'bot', 'bot'], botDelay: 0 } };

test('公开座位资料不包含会话、角色权限或模型连接信息', () => {
  const account = {
    id: 'private-session', user_id: 42, username: 'account', nickname: '昵称', role: EUserRole.OrdinaryUser,
    gender: '', bio: '私人资料', avatar_path: '/avatar.png', created_at: '', last_access_at: null,
  };
  assert.deepEqual(publicSeatProfile(account), { userId: 42, name: '昵称', avatarPath: '/avatar.png', isAI: false });
  assert.deepEqual(publicSeatProfile(undefined, { id: 7, name: 'AI', avatarPath: null }),
    { userId: 7, name: 'AI', avatarPath: null, isAI: true });
  assert.deepEqual(publicSeatProfile(undefined, undefined, 'Bot'), { userId: null, name: 'Bot', avatarPath: null, isAI: true });
  assert.deepEqual(publicSeatProfile(), { userId: null, name: null, avatarPath: null, isAI: false });
});

test('四种联机房间共用保留座位、会话接管与账户删除机制', { timeout: 10_000 }, async () => {
  initializeSqliteManager(':memory:');
  initializeUploadManager(resolve('.bin/uploads'));
  initializeLoginManager();
  const db = getSqliteManager();
  let deletionStarted: (() => void) | undefined;
  const server = createServer(async (request, response) => {
    const login = getLoginManager();
    const clearTokens = request.url?.match(new RegExp(`^${authConfig.managerUsersPath}/(\\d+)/${authConfig.clearTokensAction}$`));
    const pending = clearTokens ? login.handleClearUserTokensRequest(request, Number(clearTokens[1]))
      : request.url === authConfig.verifyPath ? login.handleVerifyRequest(request)
        : request.url === authConfig.logoutPath ? login.handleLogoutRequest(request)
          : request.url === authConfig.profilePasswordPath ? login.handleChangePasswordRequest(request)
            : login.handleDeleteAccountRequest(request);
    if (request.method === 'DELETE') deletionStarted?.();
    const result = await pending;
    response.writeHead(result.statusCode, result.headers).end(result.body);
  });
  const previousRetention = authConfig.roomRetentionSeconds;
  authConfig.roomRetentionSeconds = RETENTION_SECONDS;
  const options = { attachUpgrade: false };
  const games = [
    { name: 'poker', rooms: new PokerRooms(server, options), create: POKER_CREATE, humans: 2 },
    { name: 'mahjong', rooms: new MahjongRooms(server, options), create: { type: 'create', variant: 'basic', humanCount: 2 }, humans: 2 },
    { name: 'deduction', rooms: new DeductionRooms(server, options), create: { type: 'create' }, humans: 6 },
    { name: 'interaction', rooms: new InteractionRooms(server, options),
      create: { type: 'create', settings: { mode: 'hedbanz', playerCount: 2, maxGuesses: 3, types: ['human', 'human'], botDelay: 0 } }, humans: 2 },
  ];
  authConfig.roomRetentionSeconds = previousRetention;
  server.on('upgrade', (request, socket, head) => {
    if (!games.some(({ rooms }) => rooms.handleUpgrade(request, socket, head))) socket.destroy();
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;

  /** 创建测试用户的一个有效会话。 */
  function createToken(userId: number): string {
    const token = randomUUID();
    db.createLoginSession(token, userId);
    return token;
  }

  /** 连接指定游戏，按顺序读取服务端的事件。 */
  function connect(game: string, token: string) {
    const socket = new WebSocket(`ws://${host}/api/${game}/rooms`, {
      headers: { Origin: `http://${host}`, Cookie: `${authConfig.tokenCookieName}=${token}` },
    });
    const messages = on(socket, 'message', { close: ['close'] });
    return {
      socket,
      send: (message: object) => socket.send(JSON.stringify(message)),
      /** 读取匹配类型及条件的下一条事件。 */
      async next(type: string, predicate: (message: any) => boolean = () => true) {
        while (true) {
          const item = await messages.next();
          assert.equal(item.done, false, `${game} 在 ${type} 前已关闭连接`);
          const message = JSON.parse(item.value[0].toString());
          if (message.type === type && predicate(message)) return message;
        }
      },
    };
  }

  /** 麻将的房间状态封装在 room 字段里。 */
  function snapshot(message: any) {
    return message.room ?? message;
  }

  try {
    const passwordHash = createHash('md5').update(PASSWORD).digest('hex');
    const ownerAccount = db.createUserWithPassword('room-owner', EUserRole.OrdinaryUser, passwordHash)!;
    const ownerOlderToken = createToken(ownerAccount.id);
    const ownerToken = createToken(ownerAccount.id);
    const playerAccount = db.createUserWithPassword('room-player', EUserRole.OrdinaryUser, passwordHash)!;
    const playerToken = createToken(playerAccount.id);
    const visitorToken = createToken(db.createUser('room-visitor', EUserRole.OrdinaryUser).id);
    const active = [];
    for (const game of games) {
      const owner = connect(game.name, ownerToken);
      const player = connect(game.name, playerToken);
      await Promise.all([owner.next('lobby'), player.next('lobby')]);
      owner.send(game.create);
      const { id: roomId } = snapshot(await owner.next('room'));
      player.send({ type: 'join', roomId });
      const { seat } = snapshot(await player.next('room'));
      for (let index = 2; index < game.humans; index++) {
        const token = createToken(db.createUser(`room-filler-${index}`, EUserRole.OrdinaryUser).id);
        const filler = connect(game.name, token);
        await filler.next('lobby');
        filler.send({ type: 'join', roomId });
        await filler.next('room');
      }
      owner.send({ type: 'start', roomId });
      const { matchId } = await player.next('state');
      player.send({ type: 'leave', roomId });
      await player.next('left');
      const lobby = await player.next('lobby', ({ rooms }) => rooms.some((entry: any) =>
        entry.id === roomId && entry.onlinePlayers === game.humans - 1 && entry.canResume));
      assert.equal(lobby.rooms.find((entry: any) => entry.id === roomId).players, game.humans);

      const visitor = connect(game.name, visitorToken);
      await visitor.next('lobby');
      visitor.send({ type: 'join', roomId });
      assert.equal((await visitor.next('error')).message, '房间已满。');
      visitor.socket.close();

      player.send({ type: 'join', roomId });
      const resumed = snapshot(await player.next('room'));
      assert.equal(resumed.seat, seat);
      assert.equal(resumed.matchId, matchId);
      assert.equal((await player.next('state')).matchId, matchId);
      active.push({ name: game.name, owner, player, roomId, matchId });
    }

    // 改密保留当前令牌，立即断开另一令牌关联的所有房间连接。
    const passwordToken = createToken(playerAccount.id);
    const playerClosed = Promise.all(active.map(({ player }) => once(player.socket, 'close', { signal: AbortSignal.timeout(2000) })));
    const changed = await fetch(`http://${host}${authConfig.profilePasswordPath}`, {
      method: 'PATCH',
      headers: { Cookie: `${authConfig.tokenCookieName}=${passwordToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword: PASSWORD, newPassword: PASSWORD + '2', confirmPassword: PASSWORD + '2' }),
    });
    assert.equal(changed.status, 200);
    assert.ok((await playerClosed).every(([code]) => code === ROOM_CONNECTION_CLOSE.SessionExpired));
    assert.ok(db.findLoginSession(passwordToken));
    assert.equal(db.findLoginSession(playerToken), undefined);
    for (const entry of active) {
      entry.player = connect(entry.name, passwordToken);
      await entry.player.next('lobby');
      entry.player.send({ type: 'join', roomId: entry.roomId });
      assert.equal((await entry.player.next('state')).matchId, entry.matchId);
    }

    const poker = active[0];
    const outdated = connect(poker.name, ownerOlderToken);
    await outdated.next('lobby');
    const outdatedClosed = once(outdated.socket, 'close');
    outdated.send({ type: 'join', roomId: poker.roomId });
    assert.equal((await outdatedClosed)[0], ROOM_CONNECTION_CLOSE.SessionExpired);
    assert.equal(db.findLoginSession(ownerOlderToken), undefined);
    assert.ok(db.findLoginSession(ownerToken));

    const replacementToken = createToken(ownerAccount.id);
    let replacement = connect(poker.name, replacementToken);
    await replacement.next('lobby');
    const closed = Promise.all(active.map(({ owner }) => once(owner.socket, 'close')));
    replacement.send({ type: 'join', roomId: poker.roomId });
    assert.equal((await replacement.next('room')).host, true);
    assert.equal((await replacement.next('state')).matchId, poker.matchId);
    assert.ok((await closed).every(([code]) => code === ROOM_CONNECTION_CLOSE.SessionExpired));
    assert.equal(db.findLoginSession(ownerToken), undefined);

    const secondTab = connect(poker.name, replacementToken);
    await secondTab.next('lobby');
    const firstTabClosed = once(replacement.socket, 'close');
    secondTab.send({ type: 'join', roomId: poker.roomId });
    await secondTab.next('room');
    assert.equal((await firstTabClosed)[0], ROOM_CONNECTION_CLOSE.Replaced);
    assert.ok(db.findLoginSession(replacementToken));
    replacement = secondTab;

    // 保留的旧座位不妨碍创建其他房间；重新入座消除旧的回收计时。
    replacement.send({ type: 'leave', roomId: poker.roomId });
    await replacement.next('left');
    replacement.send(POKER_CREATE);
    const expiryRoom = (await replacement.next('room')).id;
    replacement.send({ type: 'leave', roomId: expiryRoom });
    await replacement.next('left');
    replacement.send({ type: 'join', roomId: expiryRoom });
    await replacement.next('room');
    await delay(RETENTION_SECONDS * 1000 + 100);
    replacement.send({ type: 'leave', roomId: expiryRoom });
    await replacement.next('left');
    await replacement.next('lobby', ({ rooms }) => rooms.some((entry: any) => entry.id === expiryRoom && entry.canResume));
    await replacement.next('lobby', ({ rooms }) => rooms.every((entry: any) => entry.id !== expiryRoom));
    replacement.send({ type: 'join', roomId: expiryRoom });
    assert.match((await replacement.next('error')).message, /关闭/);

    // 删除账户同时清理仍在线的房间以及全员暂离的房间。
    const dormant = active[3];
    dormant.player.send({ type: 'leave', roomId: dormant.roomId });
    await dormant.player.next('left');
    const outsider = connect(dormant.name, visitorToken);
    const outsiderLobby = await outsider.next('lobby');
    assert.equal(outsiderLobby.rooms.some((entry: any) => entry.id === dormant.roomId), false);
    outsider.send({ type: 'join', roomId: dormant.roomId });
    assert.equal((await outsider.next('error')).message, '房间已满。');
    const wrongPassword = await fetch(`http://${host}${authConfig.profilePath}`, {
      method: 'DELETE',
      headers: { Cookie: `${authConfig.tokenCookieName}=${replacementToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: PASSWORD + 'wrong' }),
    });
    assert.equal(wrongPassword.status, 403);
    assert.ok(db.findLoginSession(replacementToken));
    const pokerLobby = active[0];
    const unaffected = connect(pokerLobby.name, visitorToken);
    assert.ok((await unaffected.next('lobby')).rooms.some((room: any) => room.id === pokerLobby.roomId));

    // 删号已进入读取请求体阶段时撤销此次登录，完整密码随后送达也不得删号。
    const stalledToken = createToken(ownerAccount.id);
    const deleteBody = JSON.stringify({ password: PASSWORD });
    const started = new Promise<void>(resolve => { deletionStarted = resolve; });
    const stalled = requestHttp(`http://${host}${authConfig.profilePath}`, {
      method: 'DELETE',
      headers: {
        Cookie: `${authConfig.tokenCookieName}=${stalledToken}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(deleteBody),
      },
    });
    const stalledResponse = once(stalled, 'response', { signal: AbortSignal.timeout(2000) });
    stalled.flushHeaders();
    await started;
    deletionStarted = undefined;
    const revoked = await fetch(`http://${host}${authConfig.logoutPath}`, {
      method: 'POST', headers: { Cookie: `${authConfig.tokenCookieName}=${stalledToken}` },
    });
    stalled.end(deleteBody);
    const [rejectedDeletion] = await stalledResponse;
    rejectedDeletion.resume();
    assert.equal(revoked.status, 200);
    assert.equal(rejectedDeletion.statusCode, 401);
    assert.ok(db.findUserById(ownerAccount.id));

    // 两个正确的删号请求并发抵达时，只有一个可以提交。
    const deleteAccount = () => fetch(`http://${host}${authConfig.profilePath}`, {
      method: 'DELETE',
      headers: { Cookie: `${authConfig.tokenCookieName}=${replacementToken}`, 'Content-Type': 'application/json' },
      body: deleteBody,
    });
    const responses = await Promise.all([deleteAccount(), deleteAccount()]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 401]);
    assert.equal(db.findLoginSession(replacementToken), undefined);
    await Promise.all(active.slice(0, 3).map(async ({ player, roomId }) => {
      const ended = await player.next('ended', message => message.roomId === roomId);
      assert.match(ended.message, /账号已删除/);
    }));
    dormant.player.send({ type: 'join', roomId: dormant.roomId });
    assert.match((await dormant.player.next('error')).message, /关闭/);

    // 主动退出登录也立即关闭大厅连接，房间协议不再保留失效的登录状态。
    const logoutClosed = once(unaffected.socket, 'close', { signal: AbortSignal.timeout(2000) });
    const loggedOut = await fetch(`http://${host}${authConfig.logoutPath}`, {
      method: 'POST', headers: { Cookie: `${authConfig.tokenCookieName}=${visitorToken}` },
    });
    assert.equal(loggedOut.status, 200);
    assert.equal((await logoutClosed)[0], ROOM_CONNECTION_CLOSE.SessionExpired);

    // 管理员撤销同一用户的两个令牌，两个游戏的连接都立即关闭。
    const managed = db.createUser('room-managed', EUserRole.OrdinaryUser);
    const managedTokens = [createToken(managed.id), createToken(managed.id)];
    const managedSockets = managedTokens.map((token, index) => connect(games[index].name, token));
    await Promise.all(managedSockets.map(client => client.next('lobby')));
    const managedClosed = Promise.all(managedSockets.map(({ socket }) => once(socket, 'close', { signal: AbortSignal.timeout(2000) })));
    const adminToken = createToken(db.createUser('room-admin-test', EUserRole.SuperAdministrator).id);
    const clearUrl = `http://${host}${authConfig.managerUsersPath}/${managed.id}/${authConfig.clearTokensAction}`;
    const cleared = await fetch(clearUrl, {
      method: 'POST', headers: { Cookie: `${authConfig.tokenCookieName}=${adminToken}` },
    });
    assert.equal(cleared.status, 200);
    assert.ok((await managedClosed).every(([code]) => code === ROOM_CONNECTION_CLOSE.SessionExpired));
    assert.ok(managedTokens.every(token => db.findLoginSession(token) === undefined));
    assert.ok(db.findLoginSession(adminToken));

    // HTTP 验证发现过期后，既有房间长连接同时失效，无需等心跳。
    const expiringToken = createToken(db.createUser('room-expiring', EUserRole.OrdinaryUser).id);
    const expiring = connect('poker', expiringToken);
    await expiring.next('lobby');
    await delay(1050); // SQLite 的访问时间戳按秒保存。
    const expiration = authConfig.tokenExpirationSeconds;
    const expiringClosed = once(expiring.socket, 'close', { signal: AbortSignal.timeout(2000) });
    authConfig.tokenExpirationSeconds = 0;
    try {
      const expired = await fetch(`http://${host}${authConfig.verifyPath}`, {
        method: 'POST', headers: { Cookie: `${authConfig.tokenCookieName}=${expiringToken}` },
      });
      assert.equal(expired.status, 401);
    } finally {
      authConfig.tokenExpirationSeconds = expiration;
    }
    assert.equal((await expiringClosed)[0], ROOM_CONNECTION_CLOSE.SessionExpired);
    assert.equal(db.findLoginSession(expiringToken), undefined);
  } finally {
    for (const game of games) game.rooms.close();
    await new Promise<void>(done => server.close(() => done()));
    db.close();
  }
});
