import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { playSnakeArena, readSnakeArenaReplay, snakeBattleHighlights } from '../features/agent_lab/snake_arena.js';
import { readSnakeSimulation } from '../features/agent_lab/snake_configuration.js';
import agents from '../../lilanode/server/config/agents/games/snake01.json' with { type: 'json' };

const entry = agents[0];
const settings = readSnakeSimulation(entry.simulation);
const seats = [
  { playerId: 'one', username: 'one', nickname: '一号', source: null },
  { playerId: 'two', username: 'two', nickname: '二号', source: null },
  { playerId: 'three', username: 'three', nickname: '三号', source: null },
];

test('Snake01 arena produces rank, seat statistics, and native replay', async () => {
  const live: unknown[] = [];
  const result = await playSnakeArena(settings, entry.rules, seats, {
    teams: [1, 2, 3], seed: 8181, map: 'board',
  }, new AbortController().signal, item => live.push(item));
  assert.equal((live[0] as { tick: number }).tick, 1);
  assert.equal((live[0] as { stats: unknown[] }).stats.length, seats.length);
  assert.ok(!JSON.stringify(live).includes('source'));
  assert.equal(result.summary.ranks.length, 3);
  assert.equal(result.summary.scores.length, 3);
  assert.equal(result.summary.stats.length, 3);
  assert.deepEqual(result.summary.highlights, snakeBattleHighlights(result.replay));
  for (const [i, item] of result.summary.highlights!.entries()) {
    assert.equal(item.reason === 'survived', Boolean(result.summary.stats[i].alive));
    assert.equal(Boolean(item.lastBean), result.summary.stats[i].beans > 0);
  }
  assert.ok(result.summary.ranks.every(rank => Number.isInteger(rank) && rank >= 1));
  assert.ok(result.summary.stats.every(stat => ['kills', 'beans', 'length', 'survival', 'health']
    .every(key => Number.isFinite(stat[key]))));
  const replay = result.replay;
  assert.equal((replay.players as unknown[]).length, 3);
  const analysis = readSnakeArenaReplay(replay, 0, 1, 10) as {
    game: string;
    frames: Array<{ turn: number; players: Array<{ playerId: string; x: number; y: number; alive: boolean; direction: number }>;
      targetPlayer: { playerId: string; x: number; y: number; alive: boolean; direction: number } | null;
      targetAction: unknown; nearby: Array<{ playerId: string; distance: number; segments: unknown[] }> }>;
  };
  assert.equal(analysis.game, 'snake01');
  assert.ok(analysis.frames.length > 0);
  assert.ok(analysis.frames.every(frame => frame.players.length === 3 && frame.targetPlayer?.playerId === 'one'
    && Number.isFinite(frame.targetPlayer.x) && Number.isFinite(frame.targetPlayer.y)
    && typeof frame.targetPlayer.alive === 'boolean' && Number.isInteger(frame.targetPlayer.direction)
    && frame.nearby.length <= 2));
  assert.throws(() => readSnakeArenaReplay(replay, 0, 0, 2), /范围无效/);
});

test('Snake01 arena validates isolated source and melee-only seats', async () => {
  const bot = await readFile(new URL('../../resources/scripts/common/games/snake01/snakeGameBotExample.js', import.meta.url), 'utf8');
  const source = bot.replace('export class SnakeGameBotExample', 'export default class SnakeGameBotExample');
  const result = await playSnakeArena(settings, entry.rules,
    [{ ...seats[0], source }, ...seats.slice(1)],
    { teams: [1, 2, 3], seed: 8182, map: 'board' }, new AbortController().signal);
  assert.deepEqual(result.summary.botFailures, {});
  await assert.rejects(playSnakeArena(settings, entry.rules, seats,
    { teams: [1, 1, 3], seed: 1, map: 'board' }, new AbortController().signal), /单人队伍/);
  await assert.rejects(playSnakeArena(settings, entry.rules, seats,
    { teams: [1, 2, 3], seed: 1, map: 'unknown' }, new AbortController().signal), /地图/);
});

test('replay analysis drops arbitrary fields and clamps requested frame count', () => {
  const safe = readSnakeArenaReplay({
    formatVersion: 1, width: 20, height: 20, turnCount: 2,
    source: 'must not leak', players: [{ playerId: 'a', isAlive: true, x: 2, y: 3, length: 1 }],
    turns: Array.from({ length: 40 }, (_, index) => ({
      turnNumber: index + 1, players: [{ playerId: 'a', isAlive: true, x: 2, y: 3, length: 1 }],
      beans: [{ x: 1, y: 1 }], playerTurns: [{ playerId: 'a', toX: 2, toY: 3 }],
      promptInjection: 'must not leak',
    })),
  }, 0, 1, 999) as Record<string, unknown>;
  assert.equal((safe.frames as unknown[]).length, 12);
  assert.equal('source' in safe, false);
  assert.equal(JSON.stringify(safe).includes('promptInjection'), false);
});

test('replay analysis preserves pre-move health, bean recovery, nearby bodies, and collision cause', () => {
  const replay = readSnakeArenaReplay({
    formatVersion: 1, width: 20, height: 20, maximumHealth: 100,
    players: [
      { playerId: 'a', nickname: '参赛者', initialX: 2, initialY: 3, initialDirection: 1 },
      { playerId: 'b', nickname: '对手', initialX: 5, initialY: 3, initialDirection: 3 },
    ],
    turns: [
      { turnNumber: 1, players: [
        { playerId: 'a', isAlive: true, x: 3, y: 3, direction: 1, health: 95, length: 3, segments: [{ x: 3, y: 3 }] },
        { playerId: 'b', isAlive: true, x: 5, y: 3, direction: 3, health: 95, length: 3, segments: [{ x: 5, y: 3 }, { x: 4, y: 3 }] },
      ], playerTurns: [] },
      { turnNumber: 2, beans: [{ x: 4, y: 3 }], players: [
        { playerId: 'a', isAlive: false, x: 4, y: 3, direction: 1, health: 99, length: 3, segments: [] },
        { playerId: 'b', isAlive: true, x: 5, y: 2, direction: 0, health: 94, length: 3, segments: [{ x: 5, y: 2 }, { x: 5, y: 3 }, { x: 4, y: 3 }] },
      ], playerTurns: [
        { playerId: 'a', fromX: 3, fromY: 3, toX: 4, toY: 3, direction: 1, ateBean: true,
          healthRestored: 5, wasEliminated: true, eliminationReason: 'bodyCollision', eliminatedPlayerIds: [] },
        { playerId: 'b', fromX: 5, fromY: 3, toX: 5, toY: 2, direction: 0, ateBean: false,
          healthRestored: 0, wasEliminated: false, eliminationReason: 'unknown', eliminatedPlayerIds: ['a'] },
      ] },
    ],
  }, 0, 2, 1) as {
    players: Array<{ spawn: { x: number; y: number } | null }>;
    frames: Array<{ targetAction: Record<string, unknown>; nearby: Array<{ playerId: string; action: { eliminatedPlayerIds: string[] }; segments: Array<{ x: number; y: number }> }> }>;
  };
  assert.deepEqual(replay.players[0].spawn, { x: 2, y: 3 });
  assert.equal(replay.frames[0].targetAction.healthBefore, 95);
  assert.equal(replay.frames[0].targetAction.healthAfter, 99);
  assert.equal(replay.frames[0].targetAction.healthChange, 4);
  assert.equal(replay.frames[0].targetAction.healthRestored, 5);
  assert.equal(replay.frames[0].targetAction.reason, 'bodyCollision');
  assert.equal(replay.frames[0].targetAction.eliminated, true);
  assert.equal(replay.frames[0].nearby[0].playerId, 'b');
  assert.deepEqual(replay.frames[0].nearby[0].action.eliminatedPlayerIds, ['a']);
  assert.ok(replay.frames[0].nearby[0].segments.some(segment => segment.x === 4 && segment.y === 3));
});
