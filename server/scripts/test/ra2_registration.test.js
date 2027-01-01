import test from 'node:test';
import assert from 'node:assert/strict';
import { inviteRa2, probeRa2, registerRa2, renewRa2Seat } from '../features/agent_lab/ra2_admin.mjs';
import { matchesRa2Room } from '../features/agent_lab/ra2_replay.mjs';

const savedEnv = { ...process.env };
const savedFetch = globalThis.fetch;
function resetEnv() {
  for (const key of ['RA2_ADMIN_KEY', 'RA2_ADMIN_PORT', 'RA2_WEB_ORIGIN', 'RA2_PARENT_ORIGIN']) delete process.env[key];
  Object.assign(process.env, savedEnv);
}

test('battle-port health probe preserves the no-key fallback and fails closed with a configured key', async t => {
  t.after(() => { resetEnv(); globalThis.fetch = savedFetch; });
  delete process.env.RA2_ADMIN_KEY;
  assert.deepEqual(await probeRa2(3111), { available: false, extensions: undefined });
  process.env.RA2_ADMIN_KEY = 'local-test-secret';
  globalThis.fetch = async () => { throw new Error('offline'); };
  await assert.rejects(probeRa2(3111), /能力探测失败/);
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'http://127.0.0.1:3111/health');
    assert.equal(init.redirect, 'error');
    return Response.json({ extensions: { version: 1, identities: true, spectator: '/embed/spectator' } });
  };
  assert.deepEqual(await probeRa2(3111), {
    available: true, extensions: { version: 1, identities: true, spectator: '/embed/spectator' },
  });
});

test('register and reconnect requests use loopback, bearer auth, and the specified original seat', async t => {
  t.after(() => { resetEnv(); globalThis.fetch = savedFetch; });
  process.env.RA2_ADMIN_KEY = 'a-local-test-key';
  process.env.RA2_ADMIN_PORT = '4317';
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) });
    return Response.json({ gameId: 'g1', roomId: 'r1', tickets: [] });
  };
  const registration = { gameId: 'g1', invited: false, entries: [{ seat: 3, entryId: 'e3', connectionUser: 'ap-3', identity: { username: 'user', nickname: 'Player' } }] };
  assert.equal((await registerRa2(registration)).roomId, 'r1');
  await renewRa2Seat('g1', 'r1', 3);
  assert.deepEqual(calls.map(call => call.url), [
    'http://127.0.0.1:4317/register', 'http://127.0.0.1:4317/seat',
  ]);
  assert.deepEqual(calls.map(call => call.body), [registration, { gameId: 'g1', roomId: 'r1', seat: 3 }]);
  assert.ok(calls.every(call => call.init.headers.authorization === 'Bearer a-local-test-key'));
  assert.ok(calls.every(call => call.init.redirect === 'error'));
});

test('invite enforces trusted configured origins and asks for full-map plus every actual player', async t => {
  t.after(() => { resetEnv(); globalThis.fetch = savedFetch; });
  process.env.RA2_ADMIN_KEY = 'a-local-test-key';
  process.env.RA2_WEB_ORIGIN = 'https://game.example';
  process.env.RA2_PARENT_ORIGIN = 'https://ap.example';
  const calls = [];
  const invitation = {
    gameId: 'g2', roomId: 'r2', ticket: 'private-ticket', expiresInSeconds: 60,
    grant: { readOnly: true, focus: 0, choices: [0, 1, 2] }, ignored: 'must not escape',
  };
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) });
    return Response.json(invitation);
  };
  const live = { gameId: 'g2', roomId: 'r2', players: [1, 2], webOrigin: 'https://game.example', parentOrigin: 'https://ap.example' };
  assert.deepEqual(await inviteRa2(live), {
    gameId: 'g2', roomId: 'r2', ticket: 'private-ticket', expiresInSeconds: 60,
    grant: { readOnly: true, focus: 0, choices: [0, 1, 2] },
  });
  assert.equal(calls[0].init.redirect, 'error');
  assert.deepEqual(calls[0], {
    url: 'http://127.0.0.1:3022/invite', init: calls[0].init,
    body: { gameId: 'g2', roomId: 'r2', parentOrigin: 'https://ap.example', requestedFocus: 0, choices: [0, 1, 2] },
  });
  await assert.rejects(inviteRa2({ ...live, parentOrigin: 'https://evil.example' }), /来源不匹配/);
  await assert.rejects(inviteRa2({ ...live, players: [0, 1] }), /上下文无效/);
  assert.equal(calls.length, 1);
  globalThis.fetch = async () => Response.json({ ...invitation, expiresInSeconds: 121 });
  await assert.rejects(inviteRa2(live), /响应无效/);
});

test('available v1 registration failures remain errors and never downgrade', async t => {
  t.after(() => { resetEnv(); globalThis.fetch = savedFetch; });
  process.env.RA2_ADMIN_KEY = 'a-local-test-key';
  globalThis.fetch = async () => Response.json({ code: 'NAME_IN_USE' }, { status: 400 });
  await assert.rejects(registerRa2({ gameId: 'g3', entries: [] }), /NAME_IN_USE/);
});

test('registered replay requires the native competition manifest and verifies its seat identity mapping', () => {
  const roster = [
    { seat: 1, player: 1, country: 'americans', position: 0, team: 1 },
    { seat: 2, player: 2, country: 'russians', position: 1, team: 2 },
  ];
  const options = {
    map: 'test-map', seed: 77,
    seats: [
      { country: 'americans', position: 0, team: 1 },
      { country: 'russians', position: 1, team: 2 },
    ],
  };
  const expected = {
    gameId: 'game-77', roomId: 'room-77',
    seats: [
      { seat: 1, player: 1, entryId: 'entry-a', identity: { username: 'a', nickname: 'A' }, ...roster[0] },
      { seat: 2, player: 2, entryId: 'entry-b', identity: { username: 'b', nickname: 'B' }, ...roster[1] },
    ],
  };
  const file = {
    kind: 'replay', seed: 77, bots: ['manual', 'manual'],
    launch: { map: { name: 'test-map', hash: 'hash' }, options: { teams: '1,2', sides: 'americans,russians', slots: '0,1' } },
    competition: expected,
  };
  assert.equal(matchesRa2Room(file, roster, options, { hash: 'hash', players: 2 }, expected), true);
  assert.equal(matchesRa2Room({ ...file, competition: undefined }, roster, options, { hash: 'hash', players: 2 }, expected), false);
  const wrong = structuredClone(file);
  wrong.competition.seats[1].identity.nickname = 'impostor';
  assert.equal(matchesRa2Room(wrong, roster, options, { hash: 'hash', players: 2 }, expected), false);
});
