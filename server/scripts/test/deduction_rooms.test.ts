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
import { DEDUCTION_SOCKET_PATH } from '../../resources/scripts/common/games/deduction/deduction_online_protocol.js';
import { WerewolfGame } from '../../resources/scripts/common/games/deduction/werewolf/index.js';
import { AvalonGame } from '../../resources/scripts/common/games/deduction/avalon/index.js';
import { DeductionRooms } from '../game/deduction/deduction_rooms';
import { initializeLoginManager } from '../login/login_manager';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data';
import { initializeUploadManager } from '../utility/upload_manager';

test('推理房间以登录座位推进权威对局，隔离私有状态并保留离线座位', { timeout: 15_000 }, async () => {
  initializeSqliteManager(':memory:');
  initializeUploadManager(resolve('.bin/uploads'));
  initializeLoginManager();
  const db = getSqliteManager();
  const server = createServer();
  const rooms = new DeductionRooms(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const url = `ws://${host}${DEDUCTION_SOCKET_PATH}`;

  /** 创建可独立收发帧的访客或登录玩家连接。 */
  function connect(name?: string, existingUserId?: number) {
    const headers: Record<string, string> = { Origin: `http://${host}` };
    let userId: number | undefined;
    if (name) {
      const token = randomUUID();
      userId = existingUserId ?? db.createUser(name, EUserRole.OrdinaryUser).id;
      db.createLoginSession(token, userId);
      headers.Cookie = `${authConfig.tokenCookieName}=${token}`;
    }
    const socket = new WebSocket(url, { headers });
    const messages = on(socket, 'message', { close: ['close'] });
    return {
      socket,
      userId,
      send: (message: object) => socket.send(JSON.stringify(message)),
      /** 逐帧接收指定类型，等待异步广播完成。 */
      async next(type: string, predicate: (frame: any) => boolean = () => true) {
        for (;;) {
          const { value, done } = await messages.next();
          if (done) throw new Error(`连接在收到 ${type} 前关闭。`);
          const frame = JSON.parse(value[0].toString());
          if (frame.type === type && predicate(frame)) return frame;
        }
      },
    };
  }

  try {
    const visitor = connect();
    assert.equal((await visitor.next('lobby')).authenticated, false);
    visitor.send({ type: 'create' });
    assert.match((await visitor.next('error')).message, /登录/);
    const crossOrigin = new WebSocket(url, { origin: 'https://example.com' });
    const [error] = await once(crossOrigin, 'error');
    assert.match(error.message, /403/);

    const players = Array.from({ length: 6 }, (_, index) => connect(`deduction-${index}`));
    await Promise.all(players.map((player) => player.next('lobby')));
    let owner = players[0];
    owner.send({ type: 'create' });
    const { id: roomId } = await owner.next('room');
    visitor.send({ type: 'join', roomId });
    assert.match((await visitor.next('error')).message, /登录/);
    owner.send({ type: 'start', roomId });
    assert.match((await owner.next('error')).message, /到齐/);
    for (const [index, player] of players.slice(1).entries()) {
      player.send({ type: 'join', roomId });
      assert.equal((await player.next('room')).seat, `player-${index + 2}`);
    }
    players[1].send({ type: 'configure', roomId, settings: { mode: 'avalon', playerCount: 6 } });
    assert.match((await players[1].next('error')).message, /房主/);
    owner.send({ type: 'configure', roomId, settings: { mode: 'avalon', playerCount: 5 } });
    assert.match((await owner.next('error')).message, /保留/);
    owner.send({ type: 'start', roomId });
    const states = await Promise.all(players.map((player) => player.next('state')));
    assert.equal(states.every(({ state }) => state.players.every((entry: { role: unknown }) => entry.role === null)), true);
    const wolf = states.findIndex(({ state }) => state.self.request?.type === 'speak');
    const good = states.findIndex(({ state }) => state.self.faction === 'village');
    const { matchId } = states[wolf];
    const wolfId = states[wolf].state.self.playerId;
    const { id: requestId } = states[wolf].state.self.request;
    assert.equal(states[good].turn.playerId, wolfId);
    assert.equal(states[good].turn.topic, undefined);
    assert.equal(states[good].state.self.request, null);
    const playback = new WerewolfGame({ playerIds: states[wolf].state.players.map(({ playerId }: { playerId: string }) => playerId) });
    playback.applyNetworkState(wolfId, states[wolf].state);
    assert.equal(playback.getState(wolfId).self?.role, 'werewolf');
    assert.equal(playback.getState(good).self, null);
    assert.throws(() => playback.getObserverState(), /绑定/);
    assert.throws(() => playback.start(), /只播放/);

    owner.send({ type: 'export', roomId, matchId });
    assert.match((await owner.next('error')).message, /结束/);
    const speech = { type: 'move', roomId, matchId, requestId, decision: { type: 'speak', value: '狼队私聊' } };
    players[good].send({ ...speech, seat: wolfId });
    assert.match((await players[good].next('error')).message, /行动请求/);
    players[wolf].send(speech);
    const after = await Promise.all(players.map((player) => player.next('state')));
    assert.equal(after[wolf].lastSpeech.text, '狼队私聊');
    assert.equal(after[good].lastSpeech, null);
    assert.deepEqual(after[good].state.speechHistory, []);

    // 推进公开讨论与投票，直到首个狼人夜间请求，验证私有请求不会泄漏到其他座位。
    let nightFrames = after;
    for (let step = 0; step < 80 && !nightFrames.some(({ state }: any) => state.self.request?.type === 'wolf_vote'); step++) {
      const actorIndex = nightFrames.findIndex(({ state }: any) => state.self.request !== null);
      assert.notEqual(actorIndex, -1, '对局应持续产生合法行动请求');
      const frame: any = nightFrames[actorIndex];
      const request = frame.state.self.request;
      const choice = request.type === 'speak' ? '测试发言' : request.canPass ? null : request.targetIds[0];
      players[actorIndex].send({
        type: 'move', roomId, matchId: frame.matchId, requestId: request.id,
        decision: { type: request.type, value: choice },
      });
      nightFrames = await Promise.all(players.map((player) => player.next('state')));
    }
    const nightActor = nightFrames.findIndex(({ state }: any) => state.self.request?.type === 'wolf_vote');
    assert.notEqual(nightActor, -1, '首夜应产生狼人投票请求');
    const nightRequest = nightFrames[nightActor].state.self.request;
    for (const [index, frame] of nightFrames.entries()) {
      if (index !== nightActor) assert.equal(frame.state.self.request, null, '非行动座位不得收到夜间请求');
      assert.equal(frame.state.self.actionHistory.some((action: any) => action.type === 'wolf_vote'), false,
        '未结算的狼人投票不得出现在任何座位的行动记录中');
    }
    players[good].send({ type: 'move', roomId, matchId: nightFrames[good].matchId,
      requestId: nightRequest.id, decision: { type: 'wolf_vote', value: nightRequest.targetIds[0] } });
    assert.match((await players[good].next('error')).message, /行动请求/);

    // 同账号的新会话接管狼人座位；新连接必须恢复原对局与同一待处理夜间请求。
    const replacement = connect('deduction-wolf-replacement', players[nightActor].userId);
    await replacement.next('lobby');
    const oldClosed = once(players[nightActor].socket, 'close');
    replacement.send({ type: 'join', roomId });
    const resumedRoom = await replacement.next('room', ({ id }) => id === roomId);
    assert.equal(resumedRoom.seat, `player-${nightActor + 1}`);
    const resumed = await replacement.next('state', ({ matchId: resumedMatchId }) => resumedMatchId === matchId);
    assert.equal(resumed.state.self.request.id, nightRequest.id);
    assert.equal(resumed.state.self.request.type, 'wolf_vote');
    assert.equal((await oldClosed)[0], ROOM_CONNECTION_CLOSE.SessionExpired);

    replacement.send({ type: 'move', roomId, matchId, requestId: nightRequest.id,
      decision: { type: 'wolf_vote', value: nightRequest.targetIds[0] } });
    await Promise.all(players.map((player, index) =>
      index === nightActor ? Promise.resolve(null) : player.next('state')));
    const replacementAfterVote = await replacement.next('state', ({ matchId: resumedMatchId }) => resumedMatchId === matchId);
    assert.equal(replacementAfterVote.state.self.request, null);
    assert.equal(replacementAfterVote.state.self.actionHistory.some((action: any) => action.type === 'wolf_vote'), true);
    players[nightActor] = replacement;
    owner = players[0];

    players[5].socket.terminate();
    const afterDisconnect = await visitor.next('lobby', ({ rooms: items }) =>
      items.some(({ id, onlinePlayers, playing }: { id: string; onlinePlayers: number; playing: boolean }) =>
        id === roomId && onlinePlayers === 5 && playing));
    assert.equal(afterDisconnect.rooms.find(({ id }: { id: string }) => id === roomId)?.players, 6);

    const avalonPlayers = players.slice(0, 5);
    for (const player of avalonPlayers) player.send({ type: 'leave', roomId });
    await Promise.all(avalonPlayers.map(player => player.next('left')));
    owner.send({ type: 'create', settings: { mode: 'avalon', playerCount: 5 } });
    const avalon = await owner.next('room', ({ id }) => id !== roomId);
    assert.deepEqual(avalon.settings.optionalRoles, ['percival']);
    for (const player of avalonPlayers.slice(1)) {
      player.send({ type: 'join', roomId: avalon.id });
      await player.next('room', ({ id }) => id === avalon.id);
    }
    owner.send({ type: 'start', roomId: avalon.id });
    let frames = await Promise.all(avalonPlayers.map((player) => player.next('state')));
    // 连续否决五次，验证自然终局及主动导出。
    while (!frames[0].canExport) {
      const index = frames.findIndex(({ state }) => state.self.request !== null);
      assert.notEqual(index, -1);
      const { state, matchId: currentMatch } = frames[index];
      const request = state.self.request;
      const value = request.type === 'speak' ? null : request.type === 'propose_team' ? request.targetIds.slice(0, request.teamSize) : false;
      avalonPlayers[index].send({ type: 'move', roomId: avalon.id, matchId: currentMatch, requestId: request.id, decision: { type: request.type, value } });
      frames = await Promise.all(avalonPlayers.map((player) => player.next('state')));
    }
    assert.equal(frames[0].state.winner, 'evil');
    owner.send({ type: 'export', roomId: avalon.id, matchId: frames[0].matchId });
    const final = AvalonGame.createReplay((await owner.next('replay')).dataset);
    while (final.advanceReplay()) { /* 逐步复现裁判回放。 */ }
    assert.equal(final.getState().winner, 'evil');
  } finally {
    rooms.close();
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
  }
});
