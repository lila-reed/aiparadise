import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import authConfig from '../../config/auth.json';
import { HeartsGame } from '../../resources/scripts/common/games/poker/hearts/index.js';
import { POKER_SOCKET_PATH } from '../../resources/scripts/common/games/poker/poker_online_protocol.js';
import { PokerRooms } from '../game/poker/poker_rooms.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { initializeUploadManager } from '../utility/upload_manager.js';

test('扑克房间校验身份与座位，驱动三种玩法并在断线后恢复原局', { timeout: 10000 }, async () => {
  initializeSqliteManager(':memory:');
  initializeUploadManager(resolve('.bin/uploads'));
  initializeLoginManager();
  const db = getSqliteManager();
  const server = createServer();
  const rooms = new PokerRooms(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const url = `ws://${host}${POKER_SOCKET_PATH}`;

  /** 创建独立的测试会话并监听这条连接收到的消息。 */
  function connect(name?: string, existingToken?: string) {
    const headers: Record<string, string> = { Origin: `http://${host}` };
    const token = existingToken ?? (name ? randomUUID() : undefined);
    if (name && token && !existingToken) db.createLoginSession(token, db.createUser(name, EUserRole.OrdinaryUser).id);
    if (token) headers.Cookie = `${authConfig.tokenCookieName}=${token}`;
    const socket = new WebSocket(url, { headers });
    const messages = on(socket, 'message', { close: ['close'] });
    return {
      socket,
      token,
      send: (message: object) => socket.send(JSON.stringify(message)),
      /** 等待下一个满足条件的服务器事件。 */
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
    const waitingSettings = { mode: 'hearts', rule: 100, types: ['human', 'human', 'bot', 'bot'], botDelay: 0 };
    const visitor = connect();
    assert.equal((await visitor.next('lobby')).authenticated, false);
    visitor.send({ type: 'create', settings: waitingSettings });
    assert.match((await visitor.next('error')).message, /登录/);
    const crossOrigin = new WebSocket(url, { origin: 'https://example.com' });
    const [error] = await once(crossOrigin, 'error');
    assert.match(error.message, /403/);

    const owner = connect('poker-host');
    const player = connect('poker-player');
    assert.equal((await owner.next('lobby')).authenticated, true);
    await player.next('lobby');
    owner.send({ type: 'create', settings: waitingSettings });
    const { id: roomId } = await owner.next('room');
    const waiting = await player.next('lobby', message => message.rooms.some((room: { id: string }) => room.id === roomId));
    assert.deepEqual(waiting.rooms[0].openSeats, ['west']);
    await visitor.next('lobby', message => message.rooms.some((room: { id: string }) => room.id === roomId));
    visitor.send({ type: 'join', roomId, seat: 'west' });
    assert.match((await visitor.next('error')).message, /登录/);
    owner.send({ type: 'start', roomId });
    assert.match((await owner.next('error')).message, /坐满/);
    player.send({ type: 'join', roomId, seat: 'north' });
    assert.match((await player.next('error')).message, /座位/);
    // 分享链接只提供房间号，由服务端分配空位。
    player.send({ type: 'join', roomId });
    assert.equal((await player.next('room')).seat, 'west');
    const invited = connect('poker-invited');
    await invited.next('lobby');
    invited.send({ type: 'join', roomId });
    assert.equal((await invited.next('error')).message, '房间已满。');
    invited.socket.close();
    player.send({ type: 'configure', roomId, settings: waitingSettings });
    assert.match((await player.next('error')).message, /房主/);
    player.send({ type: 'start', roomId });
    assert.match((await player.next('error')).message, /房主/);
    owner.send({ type: 'start', roomId });
    const south = await owner.next('state');
    const west = await player.next('state');
    assert.equal(south.state.self.playerId, 'south');
    assert.equal(west.state.self.playerId, 'west');
    assert.equal(south.state.self.hand.length, 13);
    assert.equal(west.state.self.hand.length, 13);
    assert.equal(west.state.self.hand.some((card: string) => south.state.self.hand.includes(card)), false);
    assert.equal(south.state.players.some((seat: object) => 'hand' in seat), false);
    assert.equal(south.canExport, false);
    await visitor.next('lobby', message => message.rooms.some((room: { id: string; playing: boolean }) =>
      room.id === roomId && room.playing));
    const playback = new HeartsGame({ playerIds: ['south', 'west', 'north', 'east'] });
    playback.applyNetworkState(south.state);
    assert.deepEqual(playback.getState('south').self?.hand, south.state.self.hand);
    assert.equal(playback.getState('west').self, null);
    assert.throws(() => playback.start(), /只播放/);
    const matchId = south.matchId;
    owner.send({ type: 'export', matchId, roomId });
    assert.match((await owner.next('error')).message, /结算/);
    owner.send({
      type: 'move', roomId, matchId, command: 'submitPass', seat: 'west', round: south.state.roundNumber,
      revision: south.state.actionCount, value: west.state.self.hand.slice(0, 3),
    });
    assert.ok((await owner.next('error')).message);
    for (const [client, initial] of [[owner, south], [player, west]] as const) {
      client.send({
        type: 'move', roomId, matchId, command: 'submitPass', round: initial.state.roundNumber,
        revision: initial.state.actionCount, value: initial.state.self.hand.slice(0, 3),
      });
    }
    await owner.next('state', message => message.state.phase === 'playing');
    player.socket.terminate();
    await visitor.next('lobby', message => message.rooms.some((room: { id: string; onlinePlayers: number }) =>
      room.id === roomId && room.onlinePlayers === 1));
    const resumed = connect('poker-player', player.token);
    assert.equal((await resumed.next('lobby')).rooms.find((room: { id: string }) => room.id === roomId)?.canResume, true);
    resumed.send({ type: 'join', roomId });
    assert.equal((await resumed.next('room')).seat, 'west');
    await resumed.next('state', message => message.matchId === matchId);
    resumed.socket.close();
    owner.send({ type: 'leave', roomId });
    await owner.next('left');

    const landloadSettings = { mode: 'landload', rule: 'south', types: ['human', 'bot', 'bot'], botDelay: 0 };
    owner.send({ type: 'create', settings: landloadSettings });
    const landloadRoom = (await owner.next('room')).id;
    owner.send({ type: 'start', roomId: landloadRoom });
    const bidding = await owner.next('state');
    owner.send({
      type: 'move', roomId: landloadRoom, matchId: bidding.matchId,
      command: 'submitBid', revision: bidding.state.actionCount, value: 3,
    });
    const playing = await owner.next('state', message => message.state.phase === 'playing');
    assert.equal(playing.state.landlordId, 'south');
    assert.equal(playing.state.self.hand.length, 20);
    owner.send({ type: 'autoplay', roomId: landloadRoom, matchId: bidding.matchId, enabled: true });
    await owner.next('state', message => message.autoplay && message.state.actionCount > playing.state.actionCount);
    owner.send({ type: 'leave', roomId: landloadRoom });
    await owner.next('left');
    owner.send({ type: 'join', roomId: landloadRoom });
    await owner.next('room', message => message.id === landloadRoom);
    assert.ok((await owner.next('state', message => message.matchId === bidding.matchId)).state.playHistory.length);
    owner.send({ type: 'leave', roomId: landloadRoom });
    await owner.next('left');

    owner.send({
      type: 'create',
      settings: { mode: 'huolong', rule: {
        deckCount: 2, trumpMode: 'fixed', constantTrumpTwo: true, allowJokerPlanting: true, allowDowngrade: true,
      }, types: ['human', 'bot', 'bot', 'bot'], botDelay: 0 },
    });
    const huolongRoom = (await owner.next('room')).id;
    owner.send({ type: 'start', roomId: huolongRoom });
    const drawing = await owner.next('state');
    assert.equal(drawing.state.phase, 'drawing');
    assert.equal(drawing.state.rules.deckCount, 2);
    assert.equal(drawing.state.self.hand.length, 0);
    const drawn = await owner.next('state', message => message.state.self.hand.length > 0);
    assert.ok(drawn.state.drawRemaining < drawing.state.drawRemaining);
    assert.equal(drawn.state.players.some((seat: object) => 'hand' in seat), false);
    owner.send({ type: 'leave', roomId: huolongRoom });
    await owner.next('left');
  } finally {
    rooms.close();
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
  }
});
