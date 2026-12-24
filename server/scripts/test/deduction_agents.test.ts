import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import authConfig from '../../config/auth.json';
import { DEDUCTION_SOCKET_PATH } from '../../resources/scripts/common/games/deduction/deduction_online_protocol.js';
import { fallbackDeductionDecision, type DeductionView } from '../game/deduction/deduction_prompt.js';
import type { PlayerProfile } from '../game/game_players.js';
import { DeductionRooms } from '../game/deduction/deduction_rooms';
import { initializeLoginManager } from '../login/login_manager';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data';
import { initializeUploadManager } from '../utility/upload_manager';

test('推理房间为真人与 AI 分配座位，AI 按当前私有请求参与阿瓦隆和狼人杀', { timeout: 25_000 }, async t => {
  initializeSqliteManager(':memory:');
  initializeUploadManager(tmpdir());
  initializeLoginManager();
  const db = getSqliteManager();
  const calls: Array<{ mode: string; type: string; profiles: readonly PlayerProfile[]; playerId: string }> = [];
  const characters = Array.from({ length: 6 }, (_, index) => db.createUser(
    `deduction-agent-${index}-${randomUUID()}`, EUserRole.AIAgent,
    { nickname: `圆桌角色${index}`, avatarPath: `/agent-${index}.png` },
  ));
  const ordinary = db.createUser(`deduction-ordinary-${randomUUID()}`, EUserRole.OrdinaryUser);
  const agents = {
    list: () => characters.map(user => ({ id: user.id, name: user.nickname, avatarPath: user.avatar_path, modes: ['werewolf' as const, 'avalon' as const] })),
    requirePlayer(id: number) {
      const user = characters.find(character => character.id === id);
      if (!user) throw new Error('unsupported AI user');
      return { id: user.id, name: user.nickname, avatarPath: user.avatar_path };
    },
    async decide(id: number, mode: string, view: DeductionView, _signal: AbortSignal, profiles: readonly PlayerProfile[] = []) {
      assert.ok(view.self?.request);
      assert.ok(!('observer' in view));
      const { playerId, request: { type } } = view.self;
      calls.push({ mode, type, playerId, profiles });
      if (type === 'speak') return { type, value: `座位 ${playerId} 发言，来自角色 ${id}。` };
      return fallbackDeductionDecision(view);
    },
  };
  const server = createServer();
  const rooms = new DeductionRooms(server, { agents });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;

  function connect(name: string, userId?: number) {
    const token = randomUUID();
    const id = userId ?? db.createUser(`deduction-human-${name}-${randomUUID()}`, EUserRole.OrdinaryUser).id;
    db.createLoginSession(token, id);
    const socket = new WebSocket(`ws://${host}${DEDUCTION_SOCKET_PATH}`, {
      headers: { Origin: `http://${host}`, Cookie: `${authConfig.tokenCookieName}=${token}` },
    });
    const messages = on(socket, 'message', { close: ['close'], signal: t.signal });
    return {
      socket, id,
      send(message: object) { socket.send(JSON.stringify(message)); },
      async next(type: string, predicate: (frame: any) => boolean = () => true) {
        for (;;) {
          const { value, done } = await messages.next();
          assert.equal(done, false);
          const frame = JSON.parse(value[0].toString());
          if (frame.type === 'error' && type !== 'error') assert.fail(frame.message);
          if (frame.type === type && predicate(frame)) return frame;
        }
      },
    };
  }

  const owner = connect('owner');
  const guest = connect('guest');
  try {
    await Promise.all([owner.next('lobby'), guest.next('lobby')]);
    owner.send({ type: 'ai_users' });
    const listed = await owner.next('ai_users');
    assert.ok(listed.users.some((user: any) => user.id === characters[0].id));
    owner.send({ type: 'create', settings: { mode: 'avalon', playerCount: 5,
      aiUserIds: [characters[0].id, characters[1].id, characters[2].id, characters[3].id, null] } });
    assert.equal((await owner.next('error')).type, 'error', 'the host seat cannot be replaced by an AI');
    owner.send({ type: 'create', settings: { mode: 'avalon', playerCount: 5,
      aiUserIds: [null, ordinary.id, characters[1].id, characters[2].id, null] } });
    assert.equal((await owner.next('error')).type, 'error', 'ordinary accounts cannot be assigned as AI seats');
    owner.send({ type: 'create', settings: { mode: 'avalon', playerCount: 5,
      aiUserIds: [null, characters[0].id, characters[0].id, null, null] } });
    assert.match((await owner.next('error')).message, /同一 AI/);
    owner.send({ type: 'create', settings: { mode: 'avalon', playerCount: 5, aiUserIds: [null, characters[0].id, characters[1].id, characters[2].id, null] } });
    const room = await owner.next('room');
    assert.equal(room.seats[0].ai, undefined);
    assert.equal(room.seats[1].ai, true);
    assert.equal(room.seats[1].online, true);
    assert.equal(room.seats[1].name, characters[0].nickname);
    assert.equal(room.seats[4].ai, undefined);
    guest.send({ type: 'join', roomId: room.id });
    await guest.next('room', frame => frame.id === room.id);
    guest.send({ type: 'configure', roomId: room.id, settings: room.settings });
    assert.match((await guest.next('error')).message, /房主/);
    guest.send({ type: 'leave', roomId: room.id });
    await guest.next('left');
    owner.send({ type: 'configure', roomId: room.id,
      settings: { ...room.settings, aiUserIds: [null, ...characters.slice(0, 4).map(ai => ai.id)] } });
    assert.match((await owner.next('error')).message, /离线座位/);
    guest.send({ type: 'join', roomId: room.id });
    assert.equal((await guest.next('room')).seat, 'player-5');
    assert.equal(calls.length, 0);
    owner.send({ type: 'start', roomId: room.id });

    let completed = false;
    let lastOwnerFrame: any;
    for (let step = 0; step < 160 && !completed; step++) {
      const frame = await owner.next('state', value => value.roomId === room.id);
      lastOwnerFrame = frame;
      completed = frame.state.winner !== null;
      const ownerFrame = frame;
      const guestFrame = await guest.next('state', value => value.roomId === room.id);
      for (const [client, current] of [[owner, ownerFrame], [guest, guestFrame]] as const) {
        if (current.state.self?.request) {
          const decision = fallbackDeductionDecision(current.state);
          client.send({ type: 'move', roomId: room.id, matchId: current.matchId,
            requestId: current.state.self.request.id, decision });
        }
      }
    }
    assert.ok(calls.some(call => call.mode === 'avalon'));
    assert.ok(calls.some(call => call.type === 'speak'));
    assert.ok(calls.some(call => call.type === 'team_vote'));
    assert.ok(calls.every(call => call.profiles.length === 4 && call.profiles.every(profile => profile.playerId !== call.playerId)));
    assert.ok(lastOwnerFrame.state.speechHistory.some((line: { text: string | null }) => line.text?.includes('座位 player-2 发言')));
    assert.ok(completed, 'AI and human actions reached an Avalon result');
    owner.send({ type: 'export', roomId: room.id, matchId: lastOwnerFrame.matchId });
    const replay = await owner.next('replay');
    assert.equal(replay.dataset.gameId, 'avalon');
    assert.equal(replay.dataset.aiNames['player-2'], characters[0].nickname);
    assert.match(JSON.stringify(replay.dataset.actions), /座位 player-2 发言/);
    assert.doesNotMatch(JSON.stringify(replay.dataset), /aiUserIds|gameProfiles|avatarPath|aiFallbackCount/);

    // 同一服务继续处理狼人杀请求。
    owner.send({ type: 'leave', roomId: room.id });
    await owner.next('left');
    guest.send({ type: 'leave', roomId: room.id });
    await guest.next('left');
    owner.send({ type: 'create', settings: { mode: 'werewolf', playerCount: 6,
      aiUserIds: [null, characters[3].id, characters[4].id, characters[5].id, null, characters[0].id] } });
    const wolfRoom = await owner.next('room', frame => frame.id !== room.id);
    guest.send({ type: 'join', roomId: wolfRoom.id });
    await guest.next('room', frame => frame.id === wolfRoom.id);
    owner.send({ type: 'start', roomId: wolfRoom.id });
    let wolfFinished = false;
    for (let step = 0; step < 160 && !wolfFinished; step++) {
      const frames = await Promise.all([
        owner.next('state', frame => frame.roomId === wolfRoom.id),
        guest.next('state', frame => frame.roomId === wolfRoom.id),
      ]);
      wolfFinished = frames[0].state.winner !== null;
      for (const [client, current] of [[owner, frames[0]], [guest, frames[1]]] as const) {
        assert.ok(current.state.self);
        assert.equal(current.state.observer, undefined);
        if (current.state.self.role !== 'werewolf') {
          assert.ok(current.state.speechHistory.every((line: { channel: string }) => line.channel === 'public'));
          assert.notEqual(current.lastSpeech?.channel, 'private');
        }
        if (current.state.self.request) client.send({ type: 'move', roomId: wolfRoom.id, matchId: current.matchId,
          requestId: current.state.self.request.id, decision: fallbackDeductionDecision(current.state) });
      }
    }
    assert.ok(calls.some(call => call.mode === 'werewolf'));
    assert.ok(wolfFinished);
  } finally {
    owner.socket.terminate();
    guest.socket.terminate();
    rooms.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    db.close();
  }
});
