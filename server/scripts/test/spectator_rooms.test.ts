import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import auth from '../../config/auth.json';
import { DEDUCTION_SOCKET_PATH } from '../../resources/scripts/common/games/deduction/deduction_online_protocol.js';
import { INTERACTION_SOCKET_PATH } from '../../resources/scripts/common/games/interaction/interaction_online_protocol.js';
import { DeductionRooms } from '../game/deduction/deduction_rooms';
import { InteractionRooms } from '../game/interaction/interaction_rooms.js';
import { initializeLoginManager } from '../login/login_manager';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data';
import { initializeUploadManager } from '../utility/upload_manager';

type Message = Record<string, any>;

/** 按连接隔离收件队列，按广播顺序读取事件。 */
function connection(socket: WebSocket) {
  const queue: Message[] = [];
  const pending: Array<(message: Message) => void> = [];
  socket.on('message', raw => {
    const message = JSON.parse(raw.toString());
    const waiter = pending.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });
  return {
    send(message: object) { socket.send(JSON.stringify(message)); },
    async next(type: string, predicate: (message: Message) => boolean = () => true) {
      for (;;) {
        const message = queue.length ? queue.shift()! : await new Promise<Message>(resolve => pending.push(resolve));
        if (message.type === 'error' && type !== 'error') assert.fail(message.message);
        if (message.type === type && predicate(message)) return message;
      }
    },
  };
}

test('推理圆桌支持房主观战、回房恢复房主身份和只接收公共快照', { timeout: 15_000 }, async () => {
  initializeSqliteManager(':memory:');
  initializeUploadManager(tmpdir());
  initializeLoginManager();
  const db = getSqliteManager();
  const server = createServer();
  const rooms = new DeductionRooms(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ownerId = db.createUser(`watch-owner-${randomUUID()}`, EUserRole.OrdinaryUser).id;
  const ownerToken = randomUUID();
  db.createLoginSession(ownerToken, ownerId);
  let ownerSocket = new WebSocket(`ws://${host}${DEDUCTION_SOCKET_PATH}`, {
    headers: { Origin: `http://${host}`, Cookie: `${auth.tokenCookieName}=${ownerToken}` },
  });
  let owner = connection(ownerSocket);
  const players = Array.from({ length: 5 }, (_, index) => {
    const token = randomUUID();
    db.createLoginSession(token, db.createUser(`watch-deduction-${index}-${randomUUID()}`, EUserRole.OrdinaryUser).id);
    const socket = new WebSocket(`ws://${host}${DEDUCTION_SOCKET_PATH}`, {
      headers: { Origin: `http://${host}`, Cookie: `${auth.tokenCookieName}=${token}` },
    });
    return { socket, client: connection(socket) };
  });
  const guestWatchToken = randomUUID();
  db.createLoginSession(guestWatchToken, db.createUser(`watch-viewer-${randomUUID()}`, EUserRole.OrdinaryUser).id);
  const guestWatchSocket = new WebSocket(`ws://${host}${DEDUCTION_SOCKET_PATH}`, {
    headers: { Origin: `http://${host}`, Cookie: `${auth.tokenCookieName}=${guestWatchToken}` },
  });
  const guestWatch = connection(guestWatchSocket);
  try {
    await Promise.all([owner.next('lobby'), guestWatch.next('lobby'), ...players.map(({ client }) => client.next('lobby'))]);
    owner.send({ type: 'create', spectator: true, settings: { mode: 'avalon', playerCount: 5 } });
    const created = await owner.next('room');
    assert.equal(created.spectator, true);
    assert.equal(created.seat, null);
    assert.equal(created.host, true);
    const lobby = await players[0].client.next('lobby', message => message.rooms?.some((room: Message) => room.id === created.id));
    assert.equal(lobby.rooms.find((room: Message) => room.id === created.id).spectators, 1);
    for (let i = 0; i < players.length; i++) {
      players[i].client.send({ type: 'join', roomId: created.id });
      assert.equal((await players[i].client.next('room')).seat, `player-${i + 1}`);
    }

    // 房主连接离开后，由同一账号恢复旁观席和开局权限。
    ownerSocket.close();
    await once(ownerSocket, 'close');
    await guestWatch.next('lobby', frame => frame.rooms.some((room: Message) => room.id === created.id && room.spectators === 0));
    ownerSocket = new WebSocket(`ws://${host}${DEDUCTION_SOCKET_PATH}`, {
      headers: { Origin: `http://${host}`, Cookie: `${auth.tokenCookieName}=${ownerToken}` },
    });
    owner = connection(ownerSocket);
    await owner.next('lobby');
    owner.send({ type: 'join', roomId: created.id });
    const resumed = await owner.next('room');
    assert.equal(resumed.seat, null);
    assert.equal(resumed.spectator, true);
    assert.equal(resumed.host, true);
    players[0].client.send({ type: 'start', roomId: created.id });
    assert.match((await players[0].client.next('error')).message, /房主/);
    owner.send({ type: 'start', roomId: created.id });
    const watchFrame = await owner.next('state', frame => frame.roomId === created.id);
    assert.equal(watchFrame.state.self, null);
    assert.equal('observer' in watchFrame.state, false);
    assert.equal(watchFrame.canExport, false);
    if (watchFrame.privateAction) assert.equal(watchFrame.turn, null, 'private phase must hide the current actor');
    assert.equal(watchFrame.state.players.some((player: Message) => player.role), false);
    guestWatch.send({ type: 'watch', roomId: created.id });
    const guestWatchRoom = await guestWatch.next('room');
    assert.equal(guestWatchRoom.spectator, true);
    const guestWatchFrame = await guestWatch.next('state', frame => frame.roomId === created.id);
    assert.equal(guestWatchFrame.state.self, null);
    assert.equal(guestWatchFrame.canExport, false);
    guestWatch.send({ type: 'join', roomId: created.id });
    assert.match((await guestWatch.next('error')).message, /开局/);
    guestWatch.send({ type: 'leave', roomId: created.id });
    await guestWatch.next('left');
    owner.send({ type: 'move', roomId: created.id, matchId: watchFrame.matchId,
      requestId: watchFrame.turn?.request?.id ?? 'forged', decision: { type: 'speak', value: 'hidden attempt' } });
    assert.match((await owner.next('error')).message, /观战|座位/);
    owner.send({ type: 'export', roomId: created.id, matchId: watchFrame.matchId });
    assert.match((await owner.next('error')).message, /观战|结束|座位/);
    owner.send({ type: 'leave', roomId: created.id });
    await owner.next('left');
    // 旁观用户退房不解散房间，也不踢出仍在局内的玩家。
    players[0].client.send({ type: 'leave', roomId: created.id });
    await players[0].client.next('left');
    assert.ok((await players[1].client.next('lobby', message => message.rooms?.some((room: Message) => room.id === created.id)))
      .rooms.some((room: Message) => room.id === created.id));
    await verifyInteraction(db);
  } finally {
    ownerSocket.terminate();
    guestWatchSocket.terminate();
    for (const player of players) player.socket.terminate();
    rooms.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  }
});


async function verifyInteraction(db: ReturnType<typeof getSqliteManager>) {
  const server = createServer();
  const rooms = new InteractionRooms(server, { attachUpgrade: false });
  server.on('upgrade', rooms.handleUpgrade);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  function connect(name: string) {
    const token = randomUUID();
    db.createLoginSession(token, db.createUser(`${name}-${randomUUID()}`, EUserRole.OrdinaryUser).id);
    const socket = new WebSocket(`ws://${host}${INTERACTION_SOCKET_PATH}`, {
      headers: { Origin: `http://${host}`, Cookie: `${auth.tokenCookieName}=${token}` },
    });
    return { socket, client: connection(socket) };
  }
  const owner = connect('interaction-watch-owner');
  const guests = Array.from({ length: 4 }, (_, index) => connect(`interaction-watch-player-${index}`));
  const viewer = connect('interaction-late-viewer');
  try {
    await Promise.all([owner.client.next('lobby'), viewer.client.next('lobby'), ...guests.map(guest => guest.client.next('lobby'))]);
    owner.client.send({ type: 'create', settings: {
      mode: 'undercover', playerCount: 4, undercoverCount: 1,
      types: ['human', 'human', 'human', 'human'], botDelay: 0,
    } });
    const original = await owner.client.next('room');
    assert.equal(original.seat, 'player-1');
    owner.client.send({ type: 'watch', roomId: original.id });
    const room = await owner.client.next('room');
    assert.equal(room.seat, null);
    assert.equal(room.spectator, true);
    assert.equal(room.host, true);
    assert.ok(!room.seats[0].occupied);
    viewer.client.send({ type: 'watch', roomId: room.id });
    assert.ok((await viewer.client.next('room')).spectator);
    viewer.client.send({ type: 'join', roomId: room.id, seat: 'player-2' });
    assert.equal((await viewer.client.next('room')).seat, 'player-2');
    viewer.client.send({ type: 'watch', roomId: room.id });
    assert.ok((await viewer.client.next('room')).spectator);
    viewer.client.send({ type: 'leave', roomId: room.id });
    await viewer.client.next('left');
    for (const guest of guests) {
      guest.client.send({ type: 'join', roomId: room.id });
      await guest.client.next('room');
    }
    owner.client.send({ type: 'start', roomId: room.id });
    const observerFrame = await owner.client.next('state', frame => frame.roomId === room.id);
    assert.equal(observerFrame.spectator, true);
    assert.equal(observerFrame.state.self, null);
    assert.equal('observer' in observerFrame.state, false);
    assert.ok(observerFrame.state.players.every((player: Message) => player.word == null));
    assert.equal(observerFrame.canExport, false);
    viewer.client.send({ type: 'watch', roomId: room.id });
    assert.equal((await viewer.client.next('room')).spectator, true);
    const midGame = await viewer.client.next('state', frame => frame.roomId === room.id);
    assert.equal(midGame.state.self, null);
    assert.equal(midGame.canExport, false);
    viewer.client.send({ type: 'leave', roomId: room.id });
    await viewer.client.next('left');
    owner.client.send({ type: 'move', roomId: room.id, matchId: observerFrame.matchId,
      requestId: 'forged', decision: { type: 'speak', value: 'unauthorized' } });
    assert.match((await owner.client.next('error')).message, /观战|座位/);
    owner.client.send({ type: 'voice', roomId: room.id, matchId: observerFrame.matchId, requestId: 'forged' });
    assert.match((await owner.client.next('error')).message, /观战/);
    owner.client.send({ type: 'export', roomId: room.id, matchId: observerFrame.matchId });
    assert.match((await owner.client.next('error')).message, /观战|结束|座位/);
    owner.client.send({ type: 'leave', roomId: room.id });
    await owner.client.next('left');
    const first = await guests[0].client.next('state', frame => frame.roomId === room.id);
    const speaker = guests.find((_, i) => first.state.speakingPlayerId === 'player-' + (i + 1))!;
    const active = speaker === guests[0] ? first : await speaker.client.next('state');
    speaker.client.send({ type: 'move', roomId: room.id, matchId: first.matchId,
      requestId: active.state.self.request.id, decision: { type: 'speak', value: '房主离开后继续发言' } });
    await speaker.client.next('state', frame => frame.state.speechHistory.length === 1);
    owner.client.send({ type: 'join', roomId: room.id });
    const back = await owner.client.next('room');
    assert.ok(back.host && back.spectator);
    const resumed = await owner.client.next('state');
    assert.equal(resumed.state.self, null);
    assert.equal(resumed.state.speechHistory[0].text, '房主离开后继续发言');
  } finally {
    owner.socket.terminate();
    viewer.socket.terminate();
    for (const guest of guests) guest.socket.terminate();
    rooms.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
