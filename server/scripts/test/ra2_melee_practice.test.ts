import test from 'node:test';
import assert from 'node:assert/strict';
import configuration from '../../config/agents/ra2.json' with { type: 'json' };
import { RA2_GAME, RA2_REPLAY_VERSION } from '../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { createRa2Runtime, type Ra2Seat, type Ra2Service } from '../features/agent_lab/ra2_simulation.js';
import { ra2CompetitionPrompt, ra2EntryError, ra2MapError, ra2RulesFor } from '../features/agent_lab/ra2_configuration.js';

const maps = ['arena'];
const rules = ra2RulesFor({ format: 'duel', series: 'stages', rounds: 1, maps, stages: [
  { name: '搭档', system: 'ranking', maps, mods: ['ww:yr'], teamSize: 2, teamsPerGame: 3, placementPoints: [10, 4, 0], advance: 4 },
  { name: '个人', system: 'ranking', maps, teamSize: 1 },
  { name: '单挑', system: 'league', maps, teamSize: 1 },
] }, 12);
rules.slots[0] = { country: 'russians', position: 2 };

test('混战训练按各阶段最大阵容选择搭档和对手，不会抢占指定出生位', async () => {
  const calls: Ra2Seat[][] = [];
  const service: Ra2Service = {
    async availability() { throw new Error('未使用'); },
    async play(_settings, seats, map, seed, _ticks, _signal, _progress, _broadcast, mods) {
      calls.push(seats);
      const ranks = [[2, 2, 1, 1, 3, 3], [1, 1, 3, 4], [1, 2]][calls.length - 1];
      const roster = seats.map(({ country, position, team }) => ({ country, position, team }));
      const summary = { map, title: map, seed, roster, tick: 90, tickRate: 15, ranks, scores: seats.map(() => 0),
        winnerTeam: [2, null, 1][calls.length - 1], reason: 'test', botFailures: {}, mods,
        stats: seats.map(() => ({ accepted: 1, rejected: 0, produced: 1, kills: 0, losses: 0, income: 0, defeatedAt: null })) };
      return { summary, replay: { game: RA2_GAME, formatVersion: RA2_REPLAY_VERSION, recording: 'test', summary,
        samples: [], events: [], commandCount: 0 } };
    },
  };
  const runtime = createRa2Runtime(configuration.simulation, service, { ...rules, slot: rules.slots[0] });
  const workspace = { writeReplayBatch: async () => {} };
  const matches = [];
  for (const batch of [1, 2, 3]) {
    const report = await runtime.benchmark('draft', '', 1, AbortSignal.timeout(1000), workspace, undefined, batch);
    matches.push(report.matches[0]);
  }
  assert.deepEqual(calls.map(seats => seats.map(s => s.team)), [[1, 1, 2, 2, 3, 3], [1, 2, 3, 4], [1, 2]]);
  for (const seats of calls) {
    assert.ok('source' in seats[0] && seats[0].position === 2 && seats[0].country === 'russians');
    assert.ok(seats.slice(1).every(s => 'bot' in s && s.bot === 'adaptive' && s.position !== 2 && !s.identity));
  }
  assert.deepEqual(matches.map(g => [g.result, g.teamRank, g.points]), [['负', 2, 4], ['平', 1, 2], ['胜', undefined, undefined]]);
  assert.deepEqual(matches[0].mods, ['ww:yr']);
  assert.equal(matches[0].winnerTeam, 2);
});

test('报名、地图和参赛提示词按每场队数校验，原版六人搭档混战也能用六人图', () => {
  assert.equal(ra2EntryError(rules, 12), null);
  const small = [{ id: 'arena', title: '战场', players: 6 }];
  assert.equal(ra2MapError(rules, small, [{ id: 'ww:yr', version: '1' }]), null);
  const prompt = ra2CompetitionPrompt(rules, 12, 0, 1000);
  assert.match(prompt, /3 队混战.*10\/4\/0.*晋级 4 人/);
  assert.match(prompt, /最多 4 队混战/);
  assert.match(prompt, /含搭档/);
  const pairs = ra2RulesFor({ format: 'pairs', series: 'league', maps, rounds: 2, placementPoints: [7, 2, 0] }, 6);
  assert.equal(ra2MapError(pairs, small), null);
  assert.match(ra2MapError(pairs, [{ ...small[0], players: 5 }]) ?? '', /最多支持 5/);
  assert.match(ra2EntryError({ ...pairs, placementPoints: [3, 4, 0] }, 6) ?? '', /名次/);
  assert.match(ra2CompetitionPrompt(pairs, 6, 0, 900), /7\/2\/0/);
});
