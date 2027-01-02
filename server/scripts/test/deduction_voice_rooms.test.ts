import { recording } from './fixtures/game_recording.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import auth from '../../config/auth.json';
import { DEDUCTION_SOCKET_PATH } from '../../resources/scripts/common/games/deduction/deduction_online_protocol.js';
import { DeductionRooms } from '../game/deduction/deduction_rooms';
import type { GameSpeech } from '../game/game_voice.js';
import { initializeLoginManager } from '../login/login_manager';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data';
import { initializeUploadManager } from '../utility/upload_manager';

type Frame = Record<string, any>;

/** 每个连接独立保留完整收件记录，用于断言被屏蔽的数据没有到达客户端。 */
function connect(socket: WebSocket) {
  const queue: Frame[] = [];
  const pending: Array<(frame: Frame) => void> = [];
  const history: Frame[] = [];
  socket.on('message', raw => {
    const frame = JSON.parse(raw.toString()) as Frame;
    history.push(frame);
    const waiter = pending.shift();
    if (waiter) waiter(frame);
    else queue.push(frame);
  });
  return {
    history,
    send(frame: object) { socket.send(JSON.stringify(frame)); },
    async next(type: string, predicate: (frame: Frame) => boolean = () => true) {
      for (;;) {
        const frame = queue.length ? queue.shift()! : await new Promise<Frame>(resolve => pending.push(resolve));
        if (frame.type === 'error' && type !== 'error') assert.fail(frame.message);
        if (frame.type === type && predicate(frame)) return frame;
      }
    },
  };
}

/** 等待状态推送，不依赖外部 ASR 或 TTS 服务。 */
test('狼人杀语音按公开频道和狼队听众隔离，观众重连与回放仍遵守权限', { timeout: 15_000 }, async () => {
  initializeSqliteManager(':memory:');
  initializeUploadManager('.bin/uploads');
  initializeLoginManager();
  const db = getSqliteManager();
  const server = createServer();
  const speech: GameSpeech = {
    listGameASR: () => [{ id: 1, name: 'offline ASR', model: 'mock-asr' }],
    hasGameVoice: () => true,
    async transcribeGameAudio() {
      assert.fail('纯真人局不应调用 ASR');
    },
    async synthesizeGameVoice(_userId, text) {
      assert.ok(text.length > 0);
      return Buffer.from('offline-mp3');
    },
  };
  const rooms = new DeductionRooms(server, { speech });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${address.port}`;
  const path = `ws://127.0.0.1:${address.port}${DEDUCTION_SOCKET_PATH}`;
  const clients: Array<{ socket: WebSocket; client: ReturnType<typeof connect>; userId: number }> = [];
  function player(name: string) {
    const userId = db.createUser(name, EUserRole.OrdinaryUser).id;
    const token = randomUUID();
    db.createLoginSession(token, userId);
    const socket = new WebSocket(path, { headers: { Origin: origin, Cookie: `${auth.tokenCookieName}=${token}` } });
    const entry = { socket, client: connect(socket), userId };
    clients.push(entry);
    return entry;
  }
  try {
    const players = Array.from({ length: 6 }, (_, index) => player(`voice-player-${index}`));
    const viewer = player('voice-spectator');
    await Promise.all([...players, viewer].map(({ client }) => client.next('lobby')));
    players[0].client.send({ type: 'create', settings: { mode: 'werewolf', playerCount: 6 } });
    const room = await players[0].client.next('room');
    const roomId = room.id;
    for (const person of players.slice(1)) {
      person.client.send({ type: 'join', roomId });
      await person.client.next('room', frame => frame.id === roomId);
    }
    players[0].client.send({ type: 'start', roomId });
    let frames = await Promise.all(players.map(person => person.client.next('state', frame => frame.roomId === roomId)));
    const matchId = frames[0].matchId;
    viewer.client.send({ type: 'watch', roomId });
    await viewer.client.next('room', frame => frame.id === roomId);
    const observed = await viewer.client.next('state', frame => frame.roomId === roomId);
    assert.equal(observed.state.self, null);
    assert.equal(observed.spectator, true);
    const wolf = frames.findIndex(frame => frame.state.self?.role === 'werewolf'
      && frame.state.self.request?.type === 'speak');
    assert.notEqual(wolf, -1);
    const wolfId = frames[wolf].state.self.playerId;
    const wolfTeammate = frames.findIndex((frame, index) => index !== wolf
      && frame.state.self?.role === 'werewolf');
    assert.notEqual(wolfTeammate, -1);
    const requestId = frames[wolf].state.self.request.id;
    const privateAudio = recording();
    players[wolf].client.send({ type: 'voice', roomId, matchId, requestId, audio: privateAudio });
    frames = await Promise.all(players.map(person => person.client.next('state', frame => frame.roomId === roomId)));
    const wolfFrame = frames[wolf];
    assert.equal(wolfFrame.lastSpeech?.text, '【语音发言】');
    assert.equal(wolfFrame.voiceClips.some((clip: Frame) => clip.channel === 'private'), true);
    assert.equal(frames[wolfTeammate].voiceClips.some((clip: Frame) => clip.playerId === wolfId), true);
    for (const [index, frame] of frames.entries()) {
      if (index === wolf || index === wolfTeammate) continue;
      assert.equal(frame.voiceClips.some((clip: Frame) => clip.playerId === wolfId), false);
      assert.equal(frame.lastSpeech, null);
    }
    const spectatorPrivate = await viewer.client.next('state', frame => frame.roomId === roomId);
    assert.equal(spectatorPrivate.voiceClips.some((clip: Frame) => clip.playerId === wolfId), false);
    assert.doesNotMatch(JSON.stringify(spectatorPrivate), /【语音发言】/);
    const live = await players[wolfTeammate].client.next('voice');
    assert.equal(live.clip.playerId, wolfId);
    assert.equal(live.clip.audio.data, privateAudio.data);
    const privateClipId = frames[wolfTeammate].voiceClips.find((clip: Frame) => clip.playerId === wolfId).id;
    const notWolf = players.findIndex((_, index) => index !== wolf && index !== wolfTeammate);
    players[notWolf].client.send({ type: 'replay_voice', roomId, matchId, clipId: privateClipId });
    assert.match((await players[notWolf].client.next('error')).message, /权限|重播|语音/);
    viewer.client.send({ type: 'replay_voice', roomId, matchId, clipId: privateClipId });
    assert.match((await viewer.client.next('error')).message, /观战|权限|重播/);
    players[wolfTeammate].client.send({ type: 'replay_voice', roomId, matchId, clipId: privateClipId });
    const replayedPrivate = await players[wolfTeammate].client.next('voice', frame => frame.manual);
    assert.equal(replayedPrivate.clip.playerId, wolfId);

    // 狼队友重连后仍能重听自己的私聊。
    const teammateIndex = wolfTeammate;
    players[teammateIndex].socket.terminate();
    const teammateToken = randomUUID();
    db.createLoginSession(teammateToken, players[teammateIndex].userId);
    const teammateSocket = new WebSocket(path, {
      headers: { Origin: origin, Cookie: `${auth.tokenCookieName}=${teammateToken}` },
    });
    const teammateClient = connect(teammateSocket);
    clients.push({ socket: teammateSocket, client: teammateClient, userId: players[teammateIndex].userId });
    await teammateClient.next('lobby');
    teammateClient.send({ type: 'join', roomId });
    await teammateClient.next('room', frame => frame.id === roomId);
    const teammateResume = await teammateClient.next('state', frame => frame.roomId === roomId);
    assert.ok(teammateResume.voiceClips.some((clip: Frame) => clip.playerId === wolfId && clip.channel === 'private'));
    players[teammateIndex] = { ...players[teammateIndex], socket: teammateSocket, client: teammateClient };

    // 结束狼人私聊和夜间技能，直到白天公开发言。
    for (let step = 0; step < 60 && !frames.some(frame => frame.state.phase === 'day_discussion'); step++) {
      const actor = frames.findIndex(frame => frame.state.self?.request);
      assert.notEqual(actor, -1, 'night should have an active request');
      const active = frames[actor];
      const req = active.state.self.request;
      const value = req.type === 'speak' ? null : req.type === 'witch' ? null
        : req.canPass ? null : req.targetIds[0];
      players[actor].client.send({ type: 'move', roomId, matchId, requestId: req.id,
        decision: { type: req.type, value } });
      const nextPlayers = Promise.all(players.map(person => person.client.next('state', frame => frame.roomId === roomId)));
      const nextViewer = viewer.client.next('state', frame => frame.roomId === roomId);
      frames = await nextPlayers;
      await nextViewer;
    }
    const dayActor = frames.findIndex(frame => frame.state.phase === 'day_discussion'
      && frame.state.self?.request?.type === 'speak');
    assert.notEqual(dayActor, -1, 'day discussion should have an active speaker');
    const dayPlayerId = frames[dayActor].state.self.playerId;
    const publicRequest = frames[dayActor].state.self.request;
    players[dayActor].client.send({ type: 'voice', roomId, matchId, requestId: publicRequest.id, audio: recording() });
    frames = await Promise.all(players.map(person => person.client.next('state', frame => frame.roomId === roomId)));
    assert.equal(frames[dayActor].lastSpeech?.channel, 'public');
    assert.equal(frames[dayActor].lastSpeech?.text, '【语音发言】');
    const publicWatch = await viewer.client.next('state', frame => frame.roomId === roomId
      && frame.voiceClips.some((clip: Frame) => clip.playerId === dayPlayerId));
    assert.ok(publicWatch.voiceClips.some((clip: Frame) => clip.playerId === dayPlayerId));
    const livePublic = await viewer.client.next('voice');
    assert.equal(livePublic.clip.playerId, dayPlayerId);
    assert.equal(livePublic.clip.channel, 'public');
    // 所有连接均已收到后续的白天状态，可检查此前是否有私聊误发或本人回声。
    for (const [index, player] of [...players, viewer].entries()) {
      if (index === wolfTeammate) continue;
      assert.ok(!player.client.history.some(frame => frame.type === 'voice' && frame.clip?.channel === 'private'));
    }

    // 观众断线重连后，只收到可听到的公开语音目录。
    viewer.socket.terminate();
    const token = randomUUID();
    db.createLoginSession(token, viewer.userId);
    const reconnectSocket = new WebSocket(path, { headers: { Origin: origin, Cookie: `${auth.tokenCookieName}=${token}` } });
    const reconnect = connect(reconnectSocket);
    clients.push({ socket: reconnectSocket, client: reconnect, userId: viewer.userId });
    await reconnect.next('lobby');
    reconnect.send({ type: 'watch', roomId });
    await reconnect.next('room', frame => frame.id === roomId && frame.spectator);
    const resumed = await reconnect.next('state', frame => frame.roomId === roomId);
    assert.equal(resumed.state.self, null);
    assert.equal(resumed.voiceClips.some((clip: Frame) => clip.channel === 'private'), false);
    assert.ok(resumed.voiceClips.every((clip: Frame) => clip.channel === 'public'));
    reconnect.send({ type: 'replay_voice', roomId, matchId, clipId: resumed.voiceClips[0].id });
    assert.equal((await reconnect.next('voice')).clip.channel, 'public');
  } finally {
    for (const { socket } of clients) socket.terminate();
    rooms.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  }
});
