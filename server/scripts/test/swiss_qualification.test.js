import test from 'node:test';
import assert from 'node:assert/strict';
import { swissOptions, swissGroups, prepareSwissStages } from '../../resources/scripts/common/games/shared/tournament_rounds.js';
import { stagedError, stagedSchedule, stagedStandings, stagedGameCount } from '../../resources/scripts/common/games/ra2/ra2_stages.js';
import { arenaStandings } from '../../resources/scripts/common/games/shared/arena.js';

const stage = (system, extra = {}) => ({
  system, name: system, teamSize: 1, groups: 1, melee: system === 'ranking',
  advance: 0, rounds: 1, maps: ['a', 'b'], mods: [], drawRules: true, roundRules: true, ...extra,
});

test('瑞士轮逐组整分，不用跨组、轮空或不足两轮的方案补足', () => {
  for (const seeded of [false, true]) {
    const two = { wins: 2, rounds: seeded ? 2 : 3 };
    const three = { wins: 3, rounds: seeded ? 4 : 5 };
    for (const n of [2, 3, 6, 7, 10, 14]) assert.deepEqual(swissOptions(n, 2, seeded), []);
    for (const n of [4, 8, 12]) assert.deepEqual(swissOptions(n, 2, seeded), [two]);
    assert.deepEqual(swissOptions(16, 2, seeded), [two, three]);
    assert.deepEqual(swissOptions(8, 4, seeded), [two]);
    assert.deepEqual(swissOptions(12, 3, seeded), []);
  }
});

function play(stages, n) {
  prepareSwissStages(stages, n);
  assert.equal(stagedError(stages, n), null);
  const limit = stagedGameCount(stages, n);
  const games = [];
  let game;
  while ((game = stagedSchedule(stages, n, 71, games))) {
    assert.ok(games.length < limit);
    if (game.swissRecord) {
      assert.match(game.swissRecord, /^\d-\d$/);
      assert.ok(!game.draw.byes?.length);
      const groups = swissGroups(stages[game.stageIndex], game.round);
      assert.equal(game.bestOf, groups.find(g => g.key === game.swissRecord).bestOf);
    }
    const winner = game.seriesIndex % 2 === 1 ? 1 : 2;
    games.push({ ...game, winnerTeam: winner, scores: game.players.map(p => p * 7),
      ranks: game.teams.map(t => t === winner ? 1 : t < winner ? t + 1 : t) });
  }
  return { games, tables: stagedStandings(stages, n, 71, games) };
}

for (const n of [8, 12, 16]) for (const seeded of [false, true]) {
  test(n + ' 人全员晋级转瑞士轮，继承战绩 ' + seeded + '，末阶段按负场并列', () => {
    const target = n === 16 ? 3 : 2;
    const rounds = 2 * target - 1 - Number(seeded);
    const stages = [stage('ranking', { teamsPerGame: 4 }), stage('swiss', { rounds, swissSeed: seeded,
      mapPlan: Array.from({ length: rounds }, (_, i) => i % 2 ? 'b' : 'a') })];
    const { games, tables } = play(stages, n);
    const swiss = games.filter(g => g.stageIndex === 1);
    const { rows } = tables[1];
    assert.equal(new Set(swiss.map(g => g.round)).size, rounds);
    assert.ok(swiss.every(g => g.map === (g.round % 2 ? 'a' : 'b')));
    assert.equal(rows.filter(r => r.qualified).length, n / 2);
    assert.ok(rows.every(r => (r.qualified ? r.swissWins : r.swissLosses) === target));
    assert.ok(rows.every(r => !r.byes));
    const first = swiss.filter(g => g.round === 1);
    if (seeded) {
      const upper = tables[0].rows.slice(0, n / 2).map(r => r.players[0]);
      assert.ok(first.every(g => g.players.every(p => upper.includes(p) === (g.swissRecord === '1-0'))));
    } else assert.ok(first.every(g => g.swissRecord === '0-0'));
    const rank = rows.filter(r => r.qualified).map(r => r.rank);
    assert.deepEqual(rank, n === 16 ? [1, 1, 3, 3, 3, 6, 6, 6] : n === 8 ? [1, 1, 3, 3] : [1, 1, 1, 4, 4, 4]);
    const overall = arenaStandings(stages, n, 71, games, 8, 'last');
    assert.deepEqual(overall.totals.slice(0, n / 2).map(r => r.rank), rank);
    const series = swiss.filter(g => g.gameInSeries === 1);
    for (const r of rows) assert.equal(series.filter(g => g.players.includes(r.players[0])).length,
      r.swissWins + r.swissLosses - Number(seeded));
  });
}

test('混战与固定或随机搭档瑞士轮均晋级一半，后续单败只接收晋级者', () => {
  for (const team of [{ teamSize: 2, partnerMode: 'fixed' }, { teamSize: 2, partnerMode: 'round' },
    { teamSize: 2, partnerMode: 'game' }, { melee: true, teamsPerGame: 4 }]) {
    const stages = [stage('swiss', { ...team, rounds: 3 }), stage('single', { teamSize: team.teamSize ?? 1, bestOf: 1 })];
    const { games, tables } = play(stages, 16);
    const passed = tables[0].rows.filter(r => r.qualified);
    const ids = passed.flatMap(r => r.players);
    assert.equal(ids.length, 8);
    assert.ok(passed.every(r => r.swissWins === 2));
    assert.ok(games.filter(g => g.stageIndex === 1).every(g => g.players.every(p => ids.includes(p))));
    assert.equal(tables[1].rows.filter(r => r.qualified).length, 1);
  }
});

test('新瑞士轮拒绝无解人数、错误轮数、错误晋级人数和不可能出现的战绩组', () => {
  const phase = stage('swiss', { rounds: 3, swissWinsRequired: 2, advance: 4 });
  for (const invalid of [{ rounds: 4 }, { rounds: 5, swissWinsRequired: 3 }, { advance: 1 }, { advance: 8 },
    { swissSeed: true }, { swissBestOf: { '2-1': 1 } }]) assert.ok(stagedError([{ ...phase, ...invalid }], 8));
  assert.ok(stagedError([stage('ranking'), { ...phase, swissSeed: true, rounds: 1 }], 8));
  assert.ok(stagedError([{ ...phase, teamSize: 2 }], 12));
  assert.ok(stagedError([{ ...phase, melee: true, teamsPerGame: 3, advance: 6 }], 12));
  assert.equal(stagedGameCount([phase], 8), 4 + 4 * 3 + 2 * 3);
});
