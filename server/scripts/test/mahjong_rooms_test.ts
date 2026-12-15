import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import authConfig from '../../config/auth.json';
import { createWall, MahjongAction, MahjongGame, MahjongPhase } from '../../resources/scripts/common/games/mahjong/index.js';
import { MAHJONG_REPLAY_TESTING_TILE_SWAP } from '../../resources/scripts/common/games/mahjong/mahjong_game.js';
import { MAHJONG_SOCKET_PATH } from '../../resources/scripts/common/games/mahjong/mahjong_online_protocol.js';
import { getMahjongAutomaticDiscard } from '../../resources/scripts/common/games/mahjong/mahjong_turn.js';
import { MahjongRooms } from '../game/mahjong/mahjong_rooms';
import { initializeLoginManager } from '../login/login_manager';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data';
import { initializeUploadManager } from '../utility/upload_manager';

/** 给庄家固定听口，并安排下一轮摸入不能胡、不能杠的牌。 */
function readyWall(): number[] {
  const pool = createWall();
  const wall = Array<number | null>(pool.length).fill(null);
  const hand = [9, 10, 11, 12, 13, 14, 18, 19, 20, 27, 27, 5, 6];
  const draws = [33, 28, 29, 30, 32];
  const fixed = hand.map((tile, i) => [i === 12 ? 48 : Math.floor(i / 4) * 16 + i % 4, tile]);
  for (const [index, tile] of [...fixed, ...draws.map((tile, i) => [52 + i, tile])]) {
    wall[index] = tile;
    pool.splice(pool.indexOf(tile), 1);
  }
  let seed = 983;
  for (let i = pool.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = Math.floor(seed / 2 ** 32 * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return wall.map(tile => tile ?? pool.pop()!);
}

test('麻将房间校验登录、裁判合法动作和断线清理', { timeout: 30_000 }, async t => {
  initializeSqliteManager(':memory:');
  initializeUploadManager(resolve('.bin/uploads'));
  initializeLoginManager();
  const db = getSqliteManager();
  const server = createServer();
  const rooms = new MahjongRooms(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const url = `ws://${host}${MAHJONG_SOCKET_PATH}`;
  const tokens = new Map<string, string>();

  function connect(name?: string, gender = '女') {
    const headers: Record<string, string> = { Origin: `http://${host}` };
    if (name) {
      let token = tokens.get(name);
      if (!token) {
        token = randomUUID();
        db.createLoginSession(token, db.createUser(name, EUserRole.OrdinaryUser, {
          nickname: name, gender, avatarPath: '',
        }).id);
        tokens.set(name, token);
      }
      headers.Cookie = `${authConfig.tokenCookieName}=${token}`;
    }
    const socket = new WebSocket(url, { headers });
    const messages = on(socket, 'message', { close: ['close'] });
    return {
      socket,
      send: (message: object) => socket.send(JSON.stringify(message)),
      async next(type: string, predicate: (frame: any) => boolean = () => true) {
        for (;;) {
          const { value, done } = await messages.next();
          if (done) throw new Error(`连接在收到 ${type} 前关闭。`);
          const frame = JSON.parse(value[0].toString());
          if (type !== 'error' && frame.type === 'error') throw new Error(`麻将房间操作失败：${frame.message}`);
          if (frame.type === type && predicate(frame)) return frame;
        }
      },
    };
  }

  try {
    const visitor = connect();
    assert.equal((await visitor.next('lobby')).authenticated, false);
    visitor.send({ type: 'create', variant: 'basic', humanCount: 1 });
    assert.match((await visitor.next('error')).message, /登录/);

    const player = connect('mahjong-online', '男');
    await player.next('lobby');
    player.send({ type: 'create', variant: 'basic', humanCount: 1 });
    const roomFrame = await player.next('room');
    const roomId = roomFrame.room.id;
    assert.equal(roomFrame.room.seat, 0);
    assert.equal(roomFrame.room.capacity, 1);
    assert.equal(roomFrame.room.names[3], '麻将 Bot');
    assert.deepEqual(roomFrame.room.genders, ['男', '男', '男', '男']);
    player.send({ type: 'start', roomId });
    const initial = await player.next('state');
    assert.equal(initial.state.self.seat, 0);
    assert.ok(initial.state.self.hand.length > 0);
    player.send({ type: 'nextRound', roomId, matchId: initial.matchId });
    assert.match((await player.next('error')).message, /尚未结束/);

    player.send({ type: 'move', roomId, matchId: initial.matchId, revision: initial.revision - 1, decision: initial.state.self.legalActions[0] });
    assert.match((await player.next('error')).message, /过期/);
    player.send({ type: 'move', roomId, matchId: initial.matchId, revision: initial.revision, decision: { type: 'win' } });
    assert.match((await player.next('error')).message, /合法选项/);
    player.send({ type: 'move', roomId, matchId: initial.matchId, revision: initial.revision, decision: {
      type: MAHJONG_REPLAY_TESTING_TILE_SWAP, handTile: initial.state.self.drawnTile, wallTile: 0,
    } });
    assert.match((await player.next('error')).message, /合法选项/);
    player.send({ type: 'export', roomId });
    assert.match((await player.next('error')).message, /尚无/);

    const action = initial.state.self.legalActions[0];
    player.send({ type: 'move', roomId, matchId: initial.matchId, revision: initial.revision, decision: action });
    const updated = await player.next('state', frame => frame.revision > initial.revision);
    assert.ok(updated.revision > initial.revision);
    player.socket.terminate();
    const lobby = await visitor.next('lobby', frame => !frame.rooms.some((room: { id: string }) => room.id === roomId));
    assert.equal(lobby.rooms.some((room: { id: string }) => room.id === roomId), false);

    const players = Array.from({ length: 4 }, (_, seat) => connect(`mahjong-seat-${seat}`));
    const [hostPlayer, ...guests] = players;
    await Promise.all(players.map(client => client.next('lobby')));
    hostPlayer.send({ type: 'create', variant: 'basic', humanCount: 4, rules: { reserveTiles: 16 } });
    const sharedId = (await hostPlayer.next('room')).room.id;
    for (const [index, client] of guests.entries()) {
      client.send({ type: 'join', roomId: sharedId });
      assert.equal((await client.next('room')).room.seat, index + 1);
    }
    hostPlayer.send({ type: 'start', roomId: sharedId });
    let views = await Promise.all(players.map(client => client.next('state')));
    assert.ok(views.every(frame => frame.state.players.every((entry: object) => !Object.hasOwn(entry, 'hand'))));
    const firstMatch = views[0].matchId;
    for (let round = 1; round <= 2; round++) {
      for (let steps = 0; !views[0].state.result; steps++) {
        assert.ok(steps < 200);
        const activeSeat = views.findIndex(frame => frame.state.self.legalActions.length);
        assert.ok(activeSeat >= 0);
        const { matchId, revision, state } = views[activeSeat];
        const actions = state.self.legalActions as Array<{ type: string }>;
        const decision = actions.find(action => action.type === MahjongAction.Pass)
          ?? actions.find(action => action.type === MahjongAction.Discard);
        assert.ok(decision);
        players[activeSeat].send({ type: 'move', roomId: sharedId, matchId, revision, decision });
        views = await Promise.all(players.map(client => client.next('state', frame => frame.revision > revision)));
      }
      assert.equal(views[0].state.roundNumber, round);
      assert.equal(views[0].state.phase, MahjongPhase.RoundEnded);
      assert.ok(views.every((frame, seat) => frame.state.self.seat === seat
        && frame.state.players.every((entry: { hand?: number[] }) => Array.isArray(entry.hand))));
      if (round === 1) {
        guests[0].send({ type: 'nextRound', roomId: sharedId, matchId: 'old-match' });
        assert.match((await guests[0].next('error')).message, /小局已变化/);
        hostPlayer.send({ type: 'nextRound', roomId: sharedId, matchId: firstMatch });
        let roomViews = await Promise.all(players.map(client => client.next('room', frame => frame.room.phase === 'roundEnded'
          && frame.room.readySeats.length === 1 && frame.room.readySeats[0] === 0)));
        assert.deepEqual(roomViews.map(frame => frame.room.readySeats), [[0], [0], [0], [0]]);
        hostPlayer.send({ type: 'nextRound', roomId: sharedId, matchId: firstMatch });
        roomViews = await Promise.all(players.map(client => client.next('room', frame => frame.room.phase === 'roundEnded'
          && frame.room.readySeats.length === 1 && frame.room.readySeats[0] === 0)));
        assert.deepEqual(roomViews.map(frame => frame.room.readySeats), [[0], [0], [0], [0]]);
        guests[0].send({ type: 'nextRound', roomId: sharedId, matchId: firstMatch });
        roomViews = await Promise.all(players.map(client => client.next('room', frame => frame.room.phase === 'roundEnded'
          && frame.room.readySeats.length === 2 && frame.room.readySeats[0] === 0 && frame.room.readySeats[1] === 1)));
        assert.deepEqual(roomViews.map(frame => frame.room.readySeats), [[0, 1], [0, 1], [0, 1], [0, 1]]);
        const departed = once(guests[0].socket, 'close');
        guests[0].socket.terminate();
        await departed;
        guests[1].send({ type: 'nextRound', roomId: sharedId, matchId: firstMatch });
        guests[2].send({ type: 'nextRound', roomId: sharedId, matchId: firstMatch });
        const onlinePlayers = [hostPlayer, guests[1], guests[2]];
        roomViews = await Promise.all(onlinePlayers.map(client => client.next('room', frame => frame.room.readySeats.length === 4)));
        assert.ok(roomViews.every(frame => frame.room.matchId === firstMatch
          && frame.room.onlinePlayers === 3 && frame.room.readySeats.length === 4));

        const rejoined = connect('mahjong-seat-1');
        await rejoined.next('lobby');
        rejoined.send({ type: 'join', roomId: sharedId });
        players[1] = rejoined;
        guests[0] = rejoined;
        roomViews = await Promise.all(players.map(client => client.next('room', frame => frame.room.matchId !== firstMatch)));
        assert.ok(roomViews.every(frame => frame.room.readySeats.length === 0 && frame.room.onlinePlayers === 4));
        views = await Promise.all(players.map(client => client.next('state', frame => frame.matchId !== firstMatch)));
        assert.equal(views[0].state.roundNumber, 2);
        assert.ok(views.every((frame, seat) => frame.state.self.seat === seat
          && frame.state.phase === MahjongPhase.Discard
          && Array.isArray(frame.state.self.hand)
          && frame.state.players.every((entry: object) => !Object.hasOwn(entry, 'hand'))));
      }
    }
    const finalView = views[0];
    hostPlayer.send({ type: 'export', roomId: sharedId, matchId: finalView.matchId });
    const exported = await hostPlayer.next('replay');
    const replay = MahjongGame.createReplay(exported.dataset);
    while (replay.advanceReplay()) { /* 播放到第二局结算。 */ }
    assert.deepEqual(replay.getState(0), { ...finalView.state, isReplay: true, isReplayFinished: true });
    hostPlayer.send({ type: 'export', roomId: sharedId, matchId: firstMatch });
    const firstRound = MahjongGame.createReplay((await hostPlayer.next('replay')).dataset);
    while (firstRound.advanceReplay()) { /* 第一局回放应在第一局结算停住。 */ }
    assert.equal(firstRound.getState().roundNumber, 1);

    const initialStart = MahjongGame.prototype.start;
    t.mock.method(MahjongGame.prototype, 'start', function (this: MahjongGame) {
      return initialStart.call(this, readyWall());
    });
    const readyPlayer = connect('mahjong-ready-player');
    await readyPlayer.next('lobby');
    readyPlayer.send({ type: 'create', variant: 'basic', humanCount: 1 });
    const readyRoomId = (await readyPlayer.next('room')).room.id;
    readyPlayer.send({ type: 'start', roomId: readyRoomId });
    const readyInitial = await readyPlayer.next('state');
    const readyDecision = readyInitial.state.self.legalActions.find((action: {type:string, tile?:number}) =>
      action.type === MahjongAction.DeclareReady && action.tile === 33);
    assert.ok(readyDecision);
    readyPlayer.send({ type: 'move', roomId: readyRoomId, matchId: readyInitial.matchId,
      revision: readyInitial.revision, decision: readyDecision });
    const pending = await readyPlayer.next('state', frame => Boolean(getMahjongAutomaticDiscard(frame.state)));
    const pendingAt = performance.now();
    readyPlayer.send({ type: 'move', roomId: readyRoomId, matchId: pending.matchId,
      revision: pending.revision, decision: getMahjongAutomaticDiscard(pending.state) });
    assert.match((await readyPlayer.next('error')).message, /自动出牌/);
    // 由服务端追加摸切并推送，等待期间的手动请求不会推进回合。
    const automatic = await readyPlayer.next('state', frame => frame.state.players[0].discardHistory.length === 2);
    assert.ok(performance.now() - pendingAt >= 750, 'the room keeps the one-second timer after rejecting input');
    // Bot claims can change which wall tile the ready player draws next.
    assert.equal(automatic.state.players[0].discardHistory[0], 33);
    assert.equal(automatic.state.players[0].discardHistory.length, 2);
    assert.deepEqual(automatic.state.lastDiscard, { seat: 0, index: 1 });
    assert.ok(automatic.state.players[0].declaredReady);
  } finally {
    rooms.close();
    await new Promise<void>(done => server.close(() => done()));
    db.close();
  }
});
