import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import auth from '../../config/auth.json';
import { BOARD_SOCKET_PATH } from '../../resources/scripts/common/games/board/board_online_protocol.js';
import { BoardGame } from '../../resources/scripts/common/games/board/board_game.js';
import { BoardBotQueue } from '../game/board/board_bot_queue';
import { BoardRooms } from '../game/board/board_rooms';
import { initializeLoginManager } from '../login/login_manager';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data';
import { initializeUploadManager } from '../utility/upload_manager';

type Message = Record<string, any>;

/** 每条连接独立排队，测试按帧到达顺序验证协议。 */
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

/** 隐藏牌只能存在于 BoardGame 内部，任何座位和旁观快照都不应出现该字段。 */
function assertNoClosed(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) assertNoClosed(item);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  assert.equal(Object.hasOwn(value, 'closed'), false);
  for (const item of Object.values(value)) assertNoClosed(item);
}

test('棋馆 Bot 工作线程取消运行中和排队中的搜索后仍可处理下一局', { timeout: 15_000 }, async () => {
  const queue = new BoardBotQueue();
  const position = new BoardGame({ variant: 'chess' }).getState().position;
  const abort = new AbortController();
  const pending = Array.from({ length: 4 }, () =>
    queue.search({ variant: 'chess', position, level: 'expert' }, abort.signal));
  abort.abort();
  assert.deepEqual(await Promise.all(pending), [null, null, null, null]);
  const next = await queue.search({
    variant: 'gomoku', position: new BoardGame().getState().position, level: 'easy',
  }, new AbortController().signal);
  assert.deepEqual(next, { from: -1, to: 112 });
});

test('棋馆联机校验座位、观战、版本、回房、认输、回放、续局、解散和 Bot 工作线程',
  { timeout: 30_000 }, async t => {
    initializeSqliteManager(':memory:');
    initializeUploadManager(tmpdir());
    initializeLoginManager();
    const db = getSqliteManager();
    const server = createServer();
    const rooms = new BoardRooms(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    const origin = `http://${host}`;
    const serverUrl = `ws://${host}${BOARD_SOCKET_PATH}`;

    function createIdentity(name: string) {
      const userId = db.createUser(`${name}-${randomUUID()}`, EUserRole.OrdinaryUser).id;
      const token = randomUUID();
      db.createLoginSession(token, userId);
      return token;
    }
    function connect(token?: string) {
      const socket = new WebSocket(serverUrl, {
        headers: {
          Origin: origin,
          ...(token ? { Cookie: `${auth.tokenCookieName}=${token}` } : {}),
        },
      });
      return { socket, client: connection(socket) };
    }

    const ownerToken = createIdentity('board-room-owner');
    const secondToken = createIdentity('board-room-second');
    const viewerToken = createIdentity('board-room-viewer');
    const guest = connect();
    let ownerSocket: WebSocket;
    let ownerClient: ReturnType<typeof connection>;
    const secondInitial = connect(secondToken);
    const viewer = connect(viewerToken);
    let secondSocket = secondInitial.socket;
    let secondClient = secondInitial.client;
    try {
      assert.equal((await guest.client.next('lobby')).authenticated, false);
      await Promise.all([secondClient.next('lobby'), viewer.client.next('lobby')]);

      const ownerInitial = connect(ownerToken);
      ownerSocket = ownerInitial.socket;
      ownerClient = ownerInitial.client;
      await ownerClient.next('lobby');
      ownerClient.send({ type: 'create', variant: 'junqi', humanCount: 2, seat: 0, level: 'expert' });
      const created = await ownerClient.next('room');
      const roomId = created.room.id;
      assert.equal(created.room.seat, 0);
      assert.equal(created.room.isHost, true);
      assert.equal(created.room.phase, 'waiting');

      ownerClient.send({ type: 'start', roomId });
      assert.match((await ownerClient.next('error')).message, /等待所有真人玩家/);

      // 断线后用同一账号恢复保留席位及房主权限。
      const ownerClosed = once(ownerSocket, 'close');
      ownerSocket.close();
      await ownerClosed;
      const ownerReconnected = connect(ownerToken);
      ownerSocket = ownerReconnected.socket;
      ownerClient = ownerReconnected.client;
      await ownerClient.next('lobby');
      ownerClient.send({ type: 'join', roomId });
      const resumedHost = await ownerClient.next('room');
      assert.equal(resumedHost.room.seat, 0);
      assert.equal(resumedHost.room.isHost, true);

      secondClient.send({ type: 'join', roomId });
      const joinedSecond = await secondClient.next('room');
      assert.equal(joinedSecond.room.seat, 1);
      viewer.client.send({ type: 'join', roomId, spectator: true });
      const joinedViewer = await viewer.client.next('room');
      assert.equal(joinedViewer.room.seat, null);
      assert.equal(joinedViewer.room.spectators, 1);

      ownerClient.send({ type: 'start', roomId });
      const [startHost, startSecond, startViewer] = await Promise.all([
        ownerClient.next('state', frame => frame.roomId === roomId),
        secondClient.next('state', frame => frame.roomId === roomId),
        viewer.client.next('state', frame => frame.roomId === roomId),
      ]);
      const matchId = startHost.matchId;
      assert.equal(startSecond.matchId, matchId);
      assert.equal(startViewer.matchId, matchId);
      assert.equal(startHost.state.position.turn, 0);
      assert.equal(startHost.state.self.seat, 0);
      assert.equal(startSecond.state.self.seat, 1);
      assert.equal(startViewer.state.self, null);
      assert.ok(startHost.state.position.board.includes(99));
      assertNoClosed(startHost.state);
      assertNoClosed(startSecond.state);
      assertNoClosed(startViewer.state);

      const firstMove = startHost.state.self.legalActions[0];
      assert.deepEqual(firstMove, { from: -1, to: firstMove.to });
      ownerClient.send({ type: 'move', roomId, matchId, revision: startHost.revision - 1, decision: firstMove });
      assert.match((await ownerClient.next('error')).message, /过期/);
      ownerClient.send({ type: 'move', roomId, matchId, revision: startHost.revision, decision: { from: 80, to: 0 } });
      assert.match((await ownerClient.next('error')).message, /棋步/);
      secondClient.send({ type: 'move', roomId, matchId, revision: startSecond.revision, decision: firstMove });
      assert.match((await secondClient.next('error')).message, /尚未轮到/);
      viewer.client.send({ type: 'move', roomId, matchId, revision: startViewer.revision, decision: firstMove });
      assert.match((await viewer.client.next('error')).message, /观战席/);

      ownerClient.send({ type: 'move', roomId, matchId, revision: startHost.revision, decision: firstMove });
      const [afterHost, afterSecond, afterViewer] = await Promise.all([
        ownerClient.next('state', frame => frame.roomId === roomId && frame.revision === startHost.revision + 1),
        secondClient.next('state', frame => frame.roomId === roomId && frame.revision === startHost.revision + 1),
        viewer.client.next('state', frame => frame.roomId === roomId && frame.revision === startHost.revision + 1),
      ]);
      assert.equal(afterHost.state.position.turn, 1);
      assert.equal(afterViewer.state.self, null);
      assert.equal(afterHost.state.position.board[firstMove.to] === 99, false);
      assertNoClosed(afterHost.state);

      // leave 保留座位，原账号可回房并获得当前局面。
      secondClient.send({ type: 'leave', roomId });
      assert.equal((await secondClient.next('left')).roomId, roomId);
      secondClient.send({ type: 'join', roomId });
      const returnedRoom = await secondClient.next('room');
      assert.equal(returnedRoom.room.seat, 1);
      const returnedState = await secondClient.next('state', frame => frame.roomId === roomId);
      assert.equal(returnedState.matchId, matchId);
      assert.equal(returnedState.revision, afterSecond.revision);
      assert.deepEqual(returnedState.state.position, afterSecond.state.position);

      ownerClient.send({ type: 'move', roomId, matchId, revision: startHost.revision, decision: firstMove });
      assert.match((await ownerClient.next('error')).message, /过期/);
      secondClient.send({ type: 'resign', roomId, matchId, revision: returnedState.revision });
      const [finishedHost, finishedSecond, finishedViewer] = await Promise.all([
        ownerClient.next('state', frame => frame.roomId === roomId && frame.state.position.result),
        secondClient.next('state', frame => frame.roomId === roomId && frame.state.position.result),
        viewer.client.next('state', frame => frame.roomId === roomId && frame.state.position.result),
      ]);
      assert.equal(finishedHost.state.position.result.winner, 0);
      assert.equal(finishedSecond.state.position.result.winner, 0);
      assert.equal(finishedViewer.state.self, null);

      secondClient.send({ type: 'export', roomId, matchId });
      const exported = await secondClient.next('replay');
      assert.equal(exported.dataset.variant, 'junqi');
      assert.equal(exported.dataset.actions.length, 2);
      assert.equal(exported.dataset.actions[0].type, 'move');
      assert.equal(exported.dataset.actions[0].reveal, finishedSecond.state.position.board[firstMove.to]);
      assertNoClosed(exported.dataset);

      secondClient.send({ type: 'rematch', roomId, matchId });
      await secondClient.next('room', frame => frame.room.readySeats.includes(1));
      ownerClient.send({ type: 'rematch', roomId, matchId });
      const [rematchHost, rematchSecond, rematchViewer] = await Promise.all([
        ownerClient.next('state', frame => frame.roomId === roomId && frame.matchId !== matchId),
        secondClient.next('state', frame => frame.roomId === roomId && frame.matchId !== matchId),
        viewer.client.next('state', frame => frame.roomId === roomId && frame.matchId !== matchId),
      ]);
      assert.equal(rematchHost.revision, 0);
      assert.equal(rematchSecond.matchId, rematchHost.matchId);
      assert.equal(rematchViewer.state.self, null);
      ownerClient.send({ type: 'close', roomId });
      await Promise.all([
        ownerClient.next('ended', frame => frame.roomId === roomId),
        secondClient.next('ended', frame => frame.roomId === roomId),
        viewer.client.next('ended', frame => frame.roomId === roomId),
      ]);

      // 单人房选择后手时由工作线程先下五子棋天元。
      ownerClient.send({ type: 'create', variant: 'gomoku', humanCount: 1, seat: 1, level: 'easy' });
      const botRoom = await ownerClient.next('room');
      const botRoomId = botRoom.room.id;
      assert.equal(botRoom.room.seat, 1);
      // 让首局搜索等到认输，续局再启动真正的工作线程，避免依赖机器快慢。
      let cancelled = false;
      t.mock.method(BoardBotQueue.prototype, 'search', (_input: object, signal: AbortSignal) =>
        new Promise<null>(resolve => signal.addEventListener('abort', () => {
          cancelled = true;
          resolve(null);
        }, { once: true })), { times: 1 });
      ownerClient.send({ type: 'start', roomId: botRoomId });
      const thinking = await ownerClient.next('state', frame => frame.roomId === botRoomId);
      ownerClient.send({ type: 'resign', roomId: botRoomId, matchId: thinking.matchId, revision: thinking.revision });
      await ownerClient.next('state', frame => frame.roomId === botRoomId && frame.state.position.result);
      assert.ok(cancelled);
      ownerClient.send({ type: 'rematch', roomId: botRoomId, matchId: thinking.matchId });
      const botOpening = await ownerClient.next('state', frame => frame.roomId === botRoomId
        && frame.state.position.board.some((stone: number) => stone !== 0));
      assert.notEqual(botOpening.matchId, thinking.matchId);
      assert.equal(botOpening.state.position.board[112], 1);
      assert.equal(botOpening.revision, 1);
      assertNoClosed(botOpening.state);
      ownerClient.send({ type: 'close', roomId: botRoomId });
      await ownerClient.next('ended', frame => frame.roomId === botRoomId);

      // 观战房主可在开局前往返切换身份，且仍保有配置与开局权限。
      ownerClient.send({ type: 'create', variant: 'halma', playerCount: 4, botSeats: [1, 3], spectator: true, level: 'easy' });
      const hostWatch = await ownerClient.next('room');
      const multiRoomId = hostWatch.room.id;
      assert.equal(hostWatch.room.seat, null);
      assert.equal(hostWatch.room.isHost, true);
      assert.equal(hostWatch.room.playerCount, 4);
      ownerClient.send({ type: 'configure', roomId: multiRoomId, variant: 'halma', playerCount: 4,
        botSeats: [1, 3], level: 'easy', forbidden: false, warnThree: false, warnFour: false });
      assert.deepEqual((await ownerClient.next('room')).room.botSeats, [1, 3]);
      const watchedHostSocket = ownerSocket!;
      const watchedHostClosed = once(watchedHostSocket, 'close');
      watchedHostSocket.close();
      await watchedHostClosed;
      const watchedHostReconnect = connect(ownerToken);
      ownerSocket = watchedHostReconnect.socket;
      ownerClient = watchedHostReconnect.client;
      await ownerClient.next('lobby');
      ownerClient.send({ type: 'join', roomId: multiRoomId });
      const resumedWatcherHost = await ownerClient.next('room');
      assert.equal(resumedWatcherHost.room.seat, null);
      assert.equal(resumedWatcherHost.room.isHost, true);
      ownerClient.send({ type: 'join', roomId: multiRoomId, seat: 0 });
      assert.equal((await ownerClient.next('room')).room.seat, 0);
      ownerClient.send({ type: 'watch', roomId: multiRoomId });
      const hostWatchingAgain = await ownerClient.next('room');
      assert.equal(hostWatchingAgain.room.seat, null);
      assert.equal(hostWatchingAgain.room.isHost, true);

      secondClient.send({ type: 'join', roomId: multiRoomId, seat: 2 });
      const multiSecond = await secondClient.next('room');
      assert.equal(multiSecond.room.seat, 2);
      for (const type of ['configure', 'start', 'close']) {
        secondClient.send({ type, roomId: multiRoomId });
        assert.match((await secondClient.next('error')).message, /只有房主/);
      }
      viewer.client.send({ type: 'join', roomId: multiRoomId, seat: 0 });
      assert.equal((await viewer.client.next('room')).room.seat, 0);
      ownerClient.send({ type: 'configure', roomId: multiRoomId, variant: 'halma', playerCount: 4,
        botSeats: [0, 1], level: 'easy' });
      assert.match((await ownerClient.next('error')).message, /保留已入座/);
      ownerClient.send({ type: 'start', roomId: multiRoomId });
      const [multiHostState, multiSecondState, multiViewerState] = await Promise.all([
        ownerClient.next('state', frame => frame.roomId === multiRoomId),
        secondClient.next('state', frame => frame.roomId === multiRoomId),
        viewer.client.next('state', frame => frame.roomId === multiRoomId),
      ]);
      assert.equal(multiHostState.state.self, null);
      assert.equal(multiSecondState.state.self.seat, 2);
      assert.equal(multiViewerState.state.self.seat, 0);
      assert.equal(multiHostState.matchId, multiSecondState.matchId);
      const multi = { roomId: multiRoomId, matchId: multiHostState.matchId };
      ownerClient.send({ ...multi, type: 'join' });
      assert.match((await ownerClient.next('error')).message, /开局后不能更换席位/);
      ownerClient.send({ ...multi, type: 'resign', revision: multiHostState.revision });
      assert.match((await ownerClient.next('error')).message, /观战席/);
      viewer.client.send({ ...multi, type: 'move', revision: multiViewerState.revision,
        decision: multiViewerState.state.self.legalActions[0] });
      const thirdTurn = await secondClient.next('state', frame => frame.matchId === multi.matchId && frame.state.position.turn === 2);
      secondClient.send({ ...multi, type: 'move', revision: thirdTurn.revision, decision: thirdTurn.state.self.legalActions[0] });
      const observed = await ownerClient.next('state', frame => frame.matchId === multi.matchId && frame.state.lastMove?.seat === 2);
      assert.equal(observed.state.self, null);
      assert.equal(observed.state.position.turn, 3);
      ownerClient.send({ type: 'close', roomId: multiRoomId });
      await Promise.all([
        ownerClient.next('ended', frame => frame.roomId === multiRoomId),
        secondClient.next('ended', frame => frame.roomId === multiRoomId),
        viewer.client.next('ended', frame => frame.roomId === multiRoomId),
      ]);

      // 全 Bot 房也可由观战房主启动，并由在线观众驱动下一步搜索。
      ownerClient.send({ type: 'create', variant: 'gomoku', playerCount: 2, botSeats: [0, 1], spectator: true,
        level: 'easy', forbidden: true, warnThree: false });
      const allBotRoom = await ownerClient.next('room');
      assert.equal(allBotRoom.room.seat, null);
      assert.equal(allBotRoom.room.names.length, 2);
      assert.equal(allBotRoom.room.online.length, 2);
      ownerClient.send({ type: 'start', roomId: allBotRoom.room.id });
      const allBotStart = await ownerClient.next('state', frame => frame.roomId === allBotRoom.room.id);
      assert.deepEqual(allBotStart.state.options, { playerCount: 2, forbidden: true, warnThree: false, warnFour: true });
      const allBotMove = await ownerClient.next('state', frame => frame.roomId === allBotRoom.room.id
        && frame.revision > allBotStart.revision);
      assert.ok(allBotMove.revision > allBotStart.revision);
      ownerClient.send({ type: 'close', roomId: allBotRoom.room.id });
      await ownerClient.next('ended', frame => frame.roomId === allBotRoom.room.id);
    } finally {
      guest.socket.terminate();
      ownerSocket!.terminate();
      secondSocket.terminate();
      viewer.socket.terminate();
      rooms.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
      db.close();
    }
  });
