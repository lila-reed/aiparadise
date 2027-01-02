import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import authConfig from '../../config/auth.json';
import undercoverBank from '../../resources/config/undercover_words.json';
import { INTERACTION_SPEAK } from '../../resources/scripts/common/games/interaction/index.js';
import {
  INTERACTION_EVENT,
  INTERACTION_REQUEST,
  INTERACTION_SOCKET_PATH,
} from '../../resources/scripts/common/games/interaction/interaction_online_protocol.js';
import {
  UndercoverDecisionType,
  UndercoverGame,
  UndercoverPhase,
} from '../../resources/scripts/common/games/interaction/undercover/index.js';
import {
  HedbanzBinaryAnswer,
  HedbanzDecisionType,
  HedbanzGame,
  HedbanzPhase,
} from '../../resources/scripts/common/games/interaction/hedbanz/index.js';
import { POKER_SOCKET_PATH } from '../../resources/scripts/common/games/poker/poker_online_protocol.js';
import { InteractionRooms } from '../game/interaction/interaction_rooms.js';
import { PokerRooms } from '../game/poker/poker_rooms.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { initializeUploadManager } from '../utility/upload_manager.js';

test('互动房间校验身份与视角隔离，驱动谁是卧底和额头猜词联机并支持积分累计与回放', { timeout: 15000 }, async () => {
  initializeSqliteManager(':memory:');
  initializeUploadManager(resolve('.bin/uploads'));
  initializeLoginManager();
  const db = getSqliteManager();
  const server = createServer();
  const pokerRooms = new PokerRooms(server, { attachUpgrade: false });
  const interactionRooms = new InteractionRooms(server, { attachUpgrade: false });
  server.on('upgrade', (request, socket, head) => {
    if (pokerRooms.handleUpgrade(request, socket, head) || interactionRooms.handleUpgrade(request, socket, head)) {
      return;
    }
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const url = `ws://${host}${INTERACTION_SOCKET_PATH}`;
  const pokerUrl = `ws://${host}${POKER_SOCKET_PATH}`;

  /** 创建独立连接的辅助函数并按消息类型等待服务器事件。 */
  function connect(name?: string, socketUrl = url) {
    const headers: Record<string, string> = { Origin: `http://${host}` };
    if (name) {
      const token = randomUUID();
      db.createLoginSession(token, db.createUser(name, EUserRole.OrdinaryUser).id);
      headers.Cookie = `${authConfig.tokenCookieName}=${token}`;
    }
    const socket = new WebSocket(socketUrl, { headers });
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

  /** 完赛房间消息先于该局最终状态广播，独立监听以保留事件顺序。 */
  async function waitForFinishedRoom(socket: WebSocket, matchCount: number) {
    for await (const [data] of on(socket, 'message', { close: ['close'] })) {
      const message = JSON.parse(data.toString());
      if (message.type === INTERACTION_EVENT.Room && message.finished && message.matchCount === matchCount) return message;
    }
    throw new Error('连接在完赛前关闭。');
  }

  try {
    // 验证同源扑克房间与互动房间路由互不冲突，且拒绝跨站升级。
    const pokerCheck = connect(undefined, pokerUrl);
    assert.equal((await pokerCheck.next('lobby')).authenticated, false);
    pokerCheck.socket.close();

    const crossOrigin = new WebSocket(url, { origin: 'https://example.com' });
    const [originError] = await once(crossOrigin, 'error');
    assert.match(originError.message, /403/);

    const visitor = connect();
    assert.equal((await visitor.next(INTERACTION_EVENT.Lobby)).authenticated, false);
    visitor.send({
      type: INTERACTION_REQUEST.Create,
      settings: { mode: 'undercover', playerCount: 4, undercoverCount: 1, types: ['human', 'human', 'bot', 'bot'], botDelay: 0 },
    });
    assert.match((await visitor.next(INTERACTION_EVENT.Error)).message, /登录/);

    const owner = connect('interaction-host');
    const player = connect('interaction-player');
    assert.equal((await owner.next(INTERACTION_EVENT.Lobby)).authenticated, true);
    await player.next(INTERACTION_EVENT.Lobby);

    // 1. 测试谁是卧底（2 真人 + 2 Bot）
    const undercoverSettings = {
      mode: 'undercover',
      playerCount: 4,
      undercoverCount: 1,
      types: ['human', 'human', 'bot', 'bot'],
      botDelay: 0,
    };
    owner.send({ type: INTERACTION_REQUEST.Create, settings: undercoverSettings });
    const createdRoom = await owner.next(INTERACTION_EVENT.Room);
    const roomId = createdRoom.id;
    assert.equal(createdRoom.seat, 'player-1');

    const lobbyForPlayer = await player.next(
      INTERACTION_EVENT.Lobby,
      (message) => message.rooms.some((room: { id: string }) => room.id === roomId),
    );
    assert.deepEqual(lobbyForPlayer.rooms[0].openSeats, ['player-2']);

    owner.send({ type: INTERACTION_REQUEST.Start, roomId });
    assert.match((await owner.next(INTERACTION_EVENT.Error)).message, /坐满/);

    player.send({ type: INTERACTION_REQUEST.Join, roomId, seat: 'player-2' });
    assert.equal((await player.next(INTERACTION_EVENT.Room)).seat, 'player-2');

    player.send({ type: INTERACTION_REQUEST.Configure, roomId, settings: undercoverSettings });
    assert.match((await player.next(INTERACTION_EVENT.Error)).message, /房主/);

    owner.send({ type: INTERACTION_REQUEST.Start, roomId });
    const seat1Init = await owner.next(INTERACTION_EVENT.State);
    const seat2Init = await player.next(INTERACTION_EVENT.State);
    assert.equal(seat1Init.state.self.playerId, 'player-1');
    assert.equal(seat2Init.state.self.playerId, 'player-2');
    assert.equal(seat1Init.state.self.role, null);
    assert.equal(seat2Init.state.self.role, null);
    assert.ok(typeof seat1Init.state.self.word === 'string' && seat1Init.state.self.word.length > 0);
    assert.ok(seat1Init.state.players.every((p: { role: unknown; word: unknown }) => p.role === null && p.word === null));
    assert.equal(seat1Init.canExport, false);

    // 验证前端网络镜像保护。
    const mirror = new UndercoverGame({ playerIds: ['player-1', 'player-2', 'player-3', 'player-4'] });
    mirror.applyNetworkState(seat1Init.state);
    assert.equal(mirror.getState('player-1').self?.word, seat1Init.state.self.word);
    assert.equal(mirror.getState('player-2').self, null);
    assert.throws(() => mirror.start(), /只播放/);

    // 推进谁是卧底直到完赛（真人发言和投票，Bot 自动响应）。
    const undercoverFinished = waitForFinishedRoom(owner.socket, 1);
    let seat1State = seat1Init;
    let seat2State = seat2Init;
    let safetySteps = 0;
    while (seat1State.state.phase !== UndercoverPhase.Finished && safetySteps < 60) {
      safetySteps += 1;
      const req1 = seat1State.state.self?.request;
      const req2 = seat2State.state.self?.request;
      if (req1) {
        const decision = req1.type === INTERACTION_SPEAK
          ? { type: INTERACTION_SPEAK, value: '联机玩家描述1' }
          : { type: UndercoverDecisionType.Vote, value: req1.targetIds[0] };
        owner.send({ type: INTERACTION_REQUEST.Move, roomId, matchId: seat1State.matchId, requestId: req1.id, decision });
        seat1State = await owner.next(INTERACTION_EVENT.State);
        seat2State = await player.next(INTERACTION_EVENT.State);
        continue;
      }
      if (req2) {
        const decision = req2.type === INTERACTION_SPEAK
          ? { type: INTERACTION_SPEAK, value: '联机玩家描述2' }
          : { type: UndercoverDecisionType.Vote, value: req2.targetIds[0] };
        player.send({ type: INTERACTION_REQUEST.Move, roomId, matchId: seat2State.matchId, requestId: req2.id, decision });
        seat1State = await owner.next(INTERACTION_EVENT.State);
        seat2State = await player.next(INTERACTION_EVENT.State);
        continue;
      }
      seat1State = await owner.next(INTERACTION_EVENT.State);
      seat2State = await player.next(INTERACTION_EVENT.State);
    }
    assert.equal(seat1State.state.phase, UndercoverPhase.Finished);
    assert.equal(seat1State.canExport, true);

    const finishedRoom = await undercoverFinished;
    assert.equal(finishedRoom.matchCount, 1);
    const totalPointsAwarded = Object.values(finishedRoom.scores as Record<string, number>).reduce((a, b) => a + b, 0);
    assert.ok(totalPointsAwarded > 0);

    owner.send({ type: INTERACTION_REQUEST.Export, roomId, matchId: seat1State.matchId });
    const replayPayload = await owner.next(INTERACTION_EVENT.Replay);
    const replayedUndercover = UndercoverGame.createReplay(replayPayload.dataset);
    while (replayedUndercover.advanceReplay()) { /* 回放至终局。 */ }
    assert.equal(replayedUndercover.getState().phase, UndercoverPhase.Finished);
    assert.equal(replayedUndercover.getState().socialHistory.length, 4);
    const result = replayedUndercover.getState();
    const group = undercoverBank.find(entry => entry.words.includes(result.civilianWord!)
      && entry.words.includes(result.undercoverWord!) && entry.category === result.category);
    assert.ok(group);
    if (group.clues?.length) {
      const botSpeech = result.speechHistory.find(entry => entry.playerId === 'player-3');
      assert.ok(botSpeech?.text && group.clues.includes(botSpeech.text));
    }

    // 2. 房主返回设置并切换为额头猜词（2 名真人玩家）
    owner.send({ type: INTERACTION_REQUEST.ReturnSetup, roomId });
    const resetRoom = await owner.next(INTERACTION_EVENT.Room, (msg) => msg.matchId === null);
    assert.equal(resetRoom.matchCount, 1);

    owner.send({
      type: INTERACTION_REQUEST.Configure,
      roomId,
      settings: { mode: 'hedbanz', playerCount: 2, maxGuesses: 3, types: ['human', 'human'], botDelay: 0 },
    });
    await owner.next(INTERACTION_EVENT.Room, (msg) => msg.settings.mode === 'hedbanz');
    await player.next(INTERACTION_EVENT.Room, (msg) => msg.settings.mode === 'hedbanz');

    owner.send({ type: INTERACTION_REQUEST.Start, roomId });
    const h1Init = await owner.next(INTERACTION_EVENT.State);
    const h2Init = await player.next(INTERACTION_EVENT.State);

    // 验证额头猜词视角隔离：看不到自己的词，但看得到对方的词。
    const wordOfP1 = h2Init.state.players.find((p: { playerId: string }) => p.playerId === 'player-1').word;
    const wordOfP2 = h1Init.state.players.find((p: { playerId: string }) => p.playerId === 'player-2').word;
    assert.equal(h1Init.state.self.word, null);
    assert.equal(h1Init.state.players.find((p: { playerId: string }) => p.playerId === 'player-1').word, null);
    assert.equal(h2Init.state.self.word, null);
    assert.equal(h2Init.state.players.find((p: { playerId: string }) => p.playerId === 'player-2').word, null);
    assert.ok(typeof wordOfP1 === 'string' && typeof wordOfP2 === 'string' && wordOfP1 !== wordOfP2);

    // player-1 提问 -> player-2 看到 targetWord === wordOfP1 并二元回答 -> player-1 直接猜中 wordOfP1 夺得第 1 名！
    owner.send({
      type: INTERACTION_REQUEST.Move,
      roomId,
      matchId: h1Init.matchId,
      requestId: h1Init.state.self.request.id,
      decision: { type: HedbanzDecisionType.AskQuestion, value: { question: '是常见名词吗？', targetId: 'player-2' } },
    });
    const h2AnswerState = await player.next(INTERACTION_EVENT.State, (msg) => msg.state.phase === HedbanzPhase.AnswerQuestion);
    assert.equal(h2AnswerState.state.self.request.targetWord, wordOfP1);

    player.send({
      type: INTERACTION_REQUEST.Move,
      roomId,
      matchId: h2AnswerState.matchId,
      requestId: h2AnswerState.state.self.request.id,
      decision: { type: HedbanzDecisionType.AnswerQuestion, value: HedbanzBinaryAnswer.Yes },
    });
    const h1GuessState = await owner.next(INTERACTION_EVENT.State, (msg) => msg.state.phase === HedbanzPhase.GuessWord);

    const hedbanzFinished = waitForFinishedRoom(owner.socket, 2);
    owner.send({
      type: INTERACTION_REQUEST.Move,
      roomId,
      matchId: h1GuessState.matchId,
      requestId: h1GuessState.state.self.request.id,
      decision: { type: HedbanzDecisionType.GuessWord, value: wordOfP1 },
    });
    for (const peer of [owner, player]) {
      const speaking = await peer.next(INTERACTION_EVENT.State, msg =>
        msg.state.phase === HedbanzPhase.Reflection && msg.state.self?.request?.type === INTERACTION_SPEAK);
      peer.send({ type: INTERACTION_REQUEST.Move, roomId, matchId: speaking.matchId,
        requestId: speaking.state.self.request.id, decision: { type: INTERACTION_SPEAK, value: '我的感言' } });
    }
    const h1Finished = await owner.next(INTERACTION_EVENT.State, (msg) => msg.state.phase === HedbanzPhase.Finished);
    assert.deepEqual(h1Finished.state.winnerIds, ['player-1']);

    const hedbanzRoomDone = await hedbanzFinished;
    assert.equal(hedbanzRoomDone.lastMatchScores['player-1'], 1);
    assert.equal(hedbanzRoomDone.lastMatchScores['player-2'], 0);

    // 验证回放与断线通知。
    owner.send({ type: INTERACTION_REQUEST.Export, roomId, matchId: h1Finished.matchId });
    const hReplay = await owner.next(INTERACTION_EVENT.Replay);
    const replayedHedbanz = HedbanzGame.createReplay(hReplay.dataset);
    while (replayedHedbanz.advanceReplay()) { /* 回放额头猜词。 */ }
    assert.equal(replayedHedbanz.getState().phase, HedbanzPhase.Finished);
    assert.equal(replayedHedbanz.getState().socialHistory.length, 2);

    // 房主点再来一局，随后 player-2 断线但仍保留原座位。
    owner.send({ type: INTERACTION_REQUEST.Restart, roomId });
    const restarted = await owner.next(INTERACTION_EVENT.State, (msg) => msg.matchId !== h1Finished.matchId);
    player.socket.terminate();
    const remaining = await owner.next(INTERACTION_EVENT.Room, msg =>
      msg.matchId === restarted.matchId && msg.seats.some((seat: { id: string; online: boolean }) => seat.id === 'player-2' && !seat.online));
    assert.equal(remaining.seats[1].occupied, true);
  } finally {
    pokerRooms.close();
    interactionRooms.close();
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
  }
});

