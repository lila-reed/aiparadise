import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import authConfig from '../../config/auth.json';
import { ROOM_CONNECTION_CLOSE } from '../../resources/scripts/common/games/room_connection_protocol.js';
import { POKER_SOCKET_PATH } from '../../resources/scripts/common/games/poker/poker_online_protocol.js';
import { PokerRooms } from '../game/poker/poker_rooms.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { initializeUploadManager } from '../utility/upload_manager.js';

test('扑克同令牌多标签接管后旧连接关闭不移除新连接或丢失私有快照', { timeout: 10_000 }, async () => {
  initializeSqliteManager(':memory:');
  initializeUploadManager(resolve('.bin/uploads'));
  initializeLoginManager();
  const db = getSqliteManager();
  const server = createServer();
  const rooms = new PokerRooms(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const token = randomUUID();
  db.createLoginSession(token, db.createUser('poker-multitab', EUserRole.OrdinaryUser).id);
  const playerToken = randomUUID();
  db.createLoginSession(playerToken, db.createUser('poker-second-player', EUserRole.OrdinaryUser).id);
  const sockets: WebSocket[] = [];

  /** 连接测试用户并读取服务端事件。 */
  function connect(loginToken = token) {
    const socket = new WebSocket(`ws://${host}${POKER_SOCKET_PATH}`, {
      headers: { Origin: `http://${host}`, Cookie: `${authConfig.tokenCookieName}=${loginToken}` },
    });
    sockets.push(socket);
    const messages = on(socket, 'message', { close: ['close'] });
    return {
      socket,
      send: (message: object) => socket.send(JSON.stringify(message)),
      async next(type: string, predicate: (message: any) => boolean = () => true) {
        for await (const [data] of {
          next: () => messages.next(),
          [Symbol.asyncIterator]() { return this; },
        }) {
          const message = JSON.parse(data.toString());
          if (message.type === type && predicate(message)) return message;
        }
        throw new Error(`连接在收到 ${type} 前关闭。`);
      },
    };
  }

  try {
    const firstTab = connect();
    await firstTab.next('lobby');
    firstTab.send({ type: 'create', settings: { mode: 'hearts', rule: 100, types: ['human', 'human', 'bot', 'bot'], botDelay: 0 } });
    const roomId = (await firstTab.next('room')).id;
    const secondPlayer = connect(playerToken);
    await secondPlayer.next('lobby');
    secondPlayer.send({ type: 'join', roomId });
    await secondPlayer.next('room');
    firstTab.send({ type: 'start', roomId });
    const firstState = await firstTab.next('state', message => message.state.players.filter((player: { hasPassed: boolean }) => player.hasPassed).length === 2);
    const oldClosed = once(firstTab.socket, 'close');

    const secondTab = connect();
    await secondTab.next('lobby');
    secondTab.send({ type: 'join', roomId });
    assert.equal((await secondTab.next('room')).seat, 'south');
    const replacementState = await secondTab.next('state', message => message.matchId === firstState.matchId);
    assert.deepEqual(replacementState.state.self.hand, firstState.state.self.hand);
    assert.equal((await oldClosed)[0], ROOM_CONNECTION_CLOSE.Replaced);

    // 旧连接的关闭回调不得移除已接管座位的新连接。
    secondTab.send({ type: 'leave', roomId });
    assert.equal((await secondTab.next('left')).roomId, roomId);
    secondTab.send({ type: 'join', roomId });
    assert.equal((await secondTab.next('room')).seat, 'south');
    assert.equal((await secondTab.next('state', message => message.matchId === firstState.matchId)).state.actionCount,
      replacementState.state.actionCount);
  } finally {
    for (const socket of sockets) socket.terminate();
    rooms.close();
    await new Promise<void>(done => server.close(() => done()));
    db.close();
  }
});
