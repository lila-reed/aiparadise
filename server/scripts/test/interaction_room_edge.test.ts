import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import authConfig from '../../config/auth.json';
import { INTERACTION_EVENT, INTERACTION_REQUEST, INTERACTION_SOCKET_PATH } from '../../resources/scripts/common/games/interaction/interaction_online_protocol.js';
import { InteractionMatch } from '../game/interaction/interaction_match.js';
import { InteractionRooms } from '../game/interaction/interaction_rooms.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { initializeUploadManager } from '../utility/upload_manager.js';

test('account deletion during asynchronous interaction match creation closes room and discards late match', { timeout: 10000 }, async () => {
  initializeSqliteManager(':memory:');
  initializeUploadManager(resolve('.bin/uploads'));
  initializeLoginManager();
  const db = getSqliteManager();
  const ownerRow = db.createUser('interaction-delete-owner', EUserRole.OrdinaryUser);
  const ownerToken = randomUUID();
  db.createLoginSession(ownerToken, ownerRow.id);
  const peerRow = db.createUser('interaction-delete-peer', EUserRole.OrdinaryUser);
  const peerToken = randomUUID();
  db.createLoginSession(peerToken, peerRow.id);
  const server = createServer();
  const rooms = new InteractionRooms(server, { attachUpgrade: false });
  server.on('upgrade', (request, socket, head) => {
    if (!rooms.handleUpgrade(request, socket, head)) socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const url = `ws://${host}${INTERACTION_SOCKET_PATH}`;
  const connect = (token: string) => {
    const socket = new WebSocket(url, { headers: { Origin: `http://${host}`, Cookie: `${authConfig.tokenCookieName}=${token}` } });
    const messages = on(socket, 'message', { close: ['close'] });
    return {
      socket,
      send: (message: object) => socket.send(JSON.stringify(message)),
      async next(type: string) {
        for await (const [data] of { next: () => messages.next(), [Symbol.asyncIterator]() { return this; } }) {
          const message = JSON.parse(data.toString());
          if (message.type === type) return message;
        }
        throw new Error(`Socket closed before ${type}`);
      },
    };
  };
  const owner = connect(ownerToken);
  const peer = connect(peerToken);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const originalCreate = InteractionMatch.create;
  let lateMatch: InteractionMatch | undefined;
  InteractionMatch.create = async (...args: Parameters<typeof originalCreate>) => {
    entered.resolve();
    await release.promise;
    lateMatch = await originalCreate(...args);
    const originalStop = lateMatch.stop.bind(lateMatch);
    lateMatch.stop = () => {
      originalStop();
      stopped.resolve();
    };
    return lateMatch;
  };
  try {
    await owner.next(INTERACTION_EVENT.Lobby);
    await peer.next(INTERACTION_EVENT.Lobby);
    owner.send({ type: INTERACTION_REQUEST.Create, settings: { mode: 'hedbanz', playerCount: 2, maxGuesses: 3, types: ['human', 'human'], botDelay: 0 } });
    const room = await owner.next(INTERACTION_EVENT.Room);
    peer.send({ type: INTERACTION_REQUEST.Join, roomId: room.id, seat: 'player-2' });
    await peer.next(INTERACTION_EVENT.Room);
    owner.send({ type: INTERACTION_REQUEST.Start, roomId: room.id });
    await entered.promise;

    db.deleteUser(ownerRow.id);
    const ended = await peer.next(INTERACTION_EVENT.Ended);
    assert.equal(ended.roomId, room.id);

    release.resolve();
    await stopped.promise;
    assert.ok(lateMatch);
    assert.equal(lateMatch!.canExport, true, 'late-created match must be stopped after its room was deleted');
    peer.send({ type: INTERACTION_REQUEST.Join, roomId: room.id, seat: 'player-1' });
    assert.match((await peer.next(INTERACTION_EVENT.Error)).message, /关闭/);
  } finally {
    release.resolve();
    InteractionMatch.create = originalCreate;
    owner.socket.terminate();
    peer.socket.terminate();
    rooms.close();
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
  }
});
