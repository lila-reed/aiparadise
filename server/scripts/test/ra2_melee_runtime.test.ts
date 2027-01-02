import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { RA2_GAME, RA2_REPLAY_VERSION } from '../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { ra2MapError, ra2RulesFor, resolveRa2Modes } from '../features/agent_lab/ra2_configuration.js';
import { createRa2Runtime, type Ra2Recording, type Ra2Service } from '../features/agent_lab/ra2_simulation.js';
import configuration from '../../config/agents/ra2.json' with { type: 'json' };

const rules = {
  format: 'duel', series: 'stages', rounds: 1, maps: ['arena'], slots: [],
  stages: [
    { name: '混战积分赛', system: 'ranking', melee: true, teamSize: 2, rounds: 2,
      placementPoints: [10, 6, 3, 0], advance: 4, maps: ['arena'], mods: [] },
    { name: '决赛', system: 'single', melee: false, teamSize: 2, rounds: 1,
      groups: 1, advance: 0, maps: ['arena'], mods: [] },
  ],
} as const;

test('四支双人队按最大单场查图，阶段玩法整池校验，允许下阶段单独换玩法', () => {
  const maps = [
    { id: 'small', players: 6, title: '小地图', modes: ['standard'] },
    { id: 'large', players: 8, title: '大地图', modes: ['standard', 'unholy'] },
    { id: 'rich', players: 8, title: '巨富图', modes: ['megawealth'] },
  ];
  const stage = { ...rules.stages[0], advance: 0, maps: ['large'] };
  const plan = (first: object, rest: object[] = [], top = {}) => ra2RulesFor({
    ...rules, ...top, stages: [{ ...stage, ...first }, ...rest],
  }, 8);
  assert.match(ra2MapError(plan({ maps: ['large', 'small'] }), maps)!, /最多支持 6/);
  assert.equal(ra2MapError(plan({ sampleTeams: 3, placementPoints: [10, 4, 0], maps: ['small'] }), maps), null);
  assert.match(ra2MapError(plan({ maps: ['large', 'rich'] }), maps)!, /游戏模式/);
  assert.match(ra2MapError(plan({ maps: ['rich'] }, [], { gameMode: 'standard' }), maps)!, /游戏模式/);
  const different = plan({}, [{ ...stage, maps: ['rich'] }]);
  assert.equal(ra2MapError(different, maps), null);
  resolveRa2Modes(different, maps);
  assert.equal(different.stages![1].gameMode, 'megawealth');
  const override = plan({}, [{ ...stage, gameMode: 'megawealth', maps: ['rich'] }], {
    gameMode: 'standard', intermission: { minutes: 12, training: 2, every: 3 },
  });
  assert.equal(ra2MapError(override, maps), null);
  assert.deepEqual(override.stages?.map(s => s.gameMode), ['standard', 'megawealth']);
  assert.deepEqual(override.stages?.map(s => s.intermission?.every), [3, 3]);
  assert.throws(() => plan({ timeoutRule: 'cash' }));
  assert.throws(() => plan({ maxTicks: 108001 }));
  assert.throws(() => plan({ intermission: { minutes: 10, training: 1, every: 0 } }));
  assert.throws(() => plan({ opening: { minutes: 0, training: 1 } }));
  assert.doesNotThrow(() => plan({ opening: { minutes: 10, training: 64 } }));
  assert.throws(() => plan({ opening: { minutes: 10, training: 65 } }));
});

test('混战积分赛按每局队伍名次计分、晋级整队，并可从中断处续赛', async () => {
  const calls: number[][] = [];
  let rankingGames = 0;
  const service: Ra2Service = {
    async availability() {
      return { available: true, port: 1, maps: [{ id: 'arena', title: 'arena', players: 8 },
        { id: 'small', title: '小地图', players: 6 }], opponents: ['adaptive'], mods: [], message: 'online' };
    },
    async play(_settings, seats, map, seed, _ticks, signal) {
      signal.throwIfAborted();
      const teams = [...new Set(seats.map(s => s.team))];
      calls.push(teams);
      const isRanking = teams.length === 4;
      const ordinal = isRanking ? rankingGames++ : 0;
      const ordered = ordinal % 2 === 0 ? [1, 2, 3, 4] : [3, 1, 4, 2];
      // 两轮按全局报名队伍指定战果，局内队号可因换场而改变。
      const ranks = seats.map(s => isRanking && 'source' in s ? ordered.indexOf(Number(s.source)) + 1 : s.team);
      const roster = seats.map(({ country, position, team }) => ({ country, position, team }));
      const summary = {
        map, title: map, seed, roster, tick: 900, tickRate: 15,
        winnerTeam: seats[ranks.indexOf(1)].team, reason: 'elimination', ranks,
        scores: seats.map((_, i) => i + 1), botFailures: {},
        stats: roster.map(() => ({ accepted: 1, rejected: 0, produced: 1, kills: 1, losses: 0, income: 100, defeatedAt: null })),
      };
      const replay: Ra2Recording = { game: RA2_GAME, formatVersion: RA2_REPLAY_VERSION, summary, recording: 'RTS-LAB\n{}', samples: [], events: [], commandCount: 0 };
      return { summary, replay };
    },
  };
  const runtime = createRa2Runtime(configuration.simulation, service);
  const assigned = ra2RulesFor(rules, 8);
  const tooSmall = await runtime.preflight(new AbortController().signal,
    ra2RulesFor({ ...rules, stages: [{ ...rules.stages[0], maps: ['small'] }, rules.stages[1]] }, 8));
  assert.ok(tooSmall);
  assert.match(tooSmall.message, /最多支持 6 个席位/);
  assert.equal(await runtime.preflight(new AbortController().signal, assigned), null);

  const bots = Array.from({ length: 8 }, (_, i) => ({ nickname: 'Bot' + i, playerId: randomUUID(), source: String(Math.floor(i / 2) + 1) }));
  const saved = new Map<string, object>();
  const checkpoints: Record<string, unknown>[] = [];
  const workspace = {
    async readReplay(id: string) { const value = saved.get(id); if (!value) throw new Error('missing'); return JSON.stringify(value); },
  };
  const progress = (resumed?: Record<string, unknown>) => ({
    starting() {},
    async save(id: string, replay: object) { saved.set(id, replay); },
    async checkpoint(_seed: number, summary: Record<string, unknown>) {
      checkpoints.push(structuredClone(summary));
      if (checkpoints.length === 1) throw new Error('暂停续赛测试');
    },
    ...(resumed && { resumed: { workspace, summary: resumed } }),
  });
  await assert.rejects(runtime.simulateMatch(bots, '', rules, 900, 73, new AbortController().signal, progress()), /暂停续赛/);
  const partial = checkpoints[0];
  const first = partial.games as Record<string, unknown>[];
  assert.equal(first.length, 1);
  assert.deepEqual(first[0].teams, [1, 1, 2, 2, 3, 3, 4, 4]);

  const changed = structuredClone(partial);
  (changed.games as { scores: number[] }[])[0].scores[0]++;
  await assert.rejects(runtime.simulateMatch(bots, '', rules, 900, 73, new AbortController().signal, progress(changed)), /录像与赛程不符/);
  const result = await runtime.simulateMatch(bots, '', rules, 900, 73, new AbortController().signal, progress(partial));
  assert.equal(result.summary.games.length, 3);
  const standings = result.summary.stages;
  assert.equal(standings?.[0].rows.length, 4);
  assert.deepEqual(standings?.[0].rows.map(row => [row.players.length, row.points, row.qualified]), [
    [2, 16, true], [2, 13, true], [2, 6, false], [2, 3, false],
  ]);
  assert.deepEqual(result.summary.games[2].players, [0, 1, 4, 5]);
  assert.deepEqual(calls.map(x => x.length), [4, 4, 2]);
  assert.equal(assigned.stages?.[0].placementPoints?.[0], 10);
});
