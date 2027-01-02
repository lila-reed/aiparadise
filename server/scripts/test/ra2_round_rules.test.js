import test from 'node:test';
import assert from 'node:assert/strict';
import { stagedError, stagedGameCount, stagedSchedule, stagedStandings } from '../../resources/scripts/common/games/ra2/ra2_stages.js';
import { mapSlots } from '../../resources/scripts/common/games/shared/tournament_rounds.js';
import { ra2Schedule } from '../../resources/scripts/common/games/ra2/ra2_tournament.js';

const stage = (system, options = {}) => ({
  system, name: system, roundRules: true, teamSize: 1, rounds: 1, groups: 2, advance: 0,
  melee: system === 'ranking', maps: ['a', 'b', 'c'], mods: [], ...options,
});
function play(stages, n, winner = () => 1) {
  const games = [], limit = stagedGameCount(stages, n);
  let fixture;
  while ((fixture = stagedSchedule(stages, n, 17, games))) {
    assert.ok(games.length < limit);
    const win = winner(fixture);
    games.push({ ...fixture, winnerTeam: win, scores: fixture.teams.map(t => t === win ? 3 : 1),
      ranks: fixture.teams.map(t => t === win ? 1 : t < win ? t + 1 : t) });
  }
  const standings = stagedStandings(stages, n, 17, games);
  assert.equal(standings.at(-1).rows.filter(r => r.qualified).length, 1);
  return { games, standings };
}

test('排名赛每轮重复抽队且均衡出场，整轮共图并按实际局数累计积分', () => {
  for (const room of [{ sampleTeams: 3 }, { teamsPerGame: 3 }, {}]) {
    const settings = stage('ranking', { rounds: 4, gamesPerRound: 5, ...room, mapPlan: ['c', '', 'a'], balancedMaps: true });
    const { games, standings } = play([settings], 6);
    assert.equal(games.length, 20);
    assert.deepEqual(games.map(g => g.table), Array(4).fill([1, 2, 3, 4, 5]).flat());
    const maps = Array.from(Map.groupBy(games, g => g.round).values(), group => {
      assert.equal(new Set(group.map(g => g.map)).size, 1);
      return group[0].map;
    });
    assert.equal(maps[0], 'c');
    assert.notEqual(maps[1], 'c');
    assert.equal(maps[2], 'a');
    assert.equal(new Set(maps).size, 3);
    for (const row of standings[0].rows) {
      assert.equal(row.played, Object.keys(room).length ? 10 : 20);
      assert.equal(row.points, row.placements.reduce((sum, p) => sum + p.points, 0));
    }
  }
});

test('后续瑞士轮按上阶段名次分组，不虚增正式局，晋级淘汰组默认 BO3 且可分别覆盖', () => {
  const stages = [stage('ranking'), stage('swiss', { rounds: 4, swissSeed: true, swissBestOf: { '1-0': 5, '0-1': 3 } })];
  const { games, standings } = play(stages, 8);
  const prior = standings[0].rows.map(r => r.players[0]);
  const swiss = games.slice(1);
  const initial = stagedStandings(stages, 8, 17, games.slice(0, 1))[1].rows;
  assert.ok(initial.every(row => !row.played && row.swissWins === Number(prior.indexOf(row.players[0]) < 4)));
  for (const game of swiss) {
    if (game.round === 1) {
      const high = game.swissRecord === '1-0';
      assert.ok(game.players.every(p => (prior.indexOf(p) < 4) === high));
      assert.equal(game.bestOf, high ? 5 : 3);
    } else assert.equal(game.bestOf, game.swissRecord.includes('2') ? 3 : 1);
    const { winnerTeam, scores, ranks, ...expected } = game;
    assert.deepEqual(stagedSchedule(stages, 8, 17, games.slice(0, game.index)), expected);
  }
  for (const group of Map.groupBy(swiss, g => g.round).values()) assert.equal(new Set(group.map(g => g.map)).size, 1);
  assert.ok(standings[1].rows.every(row => row.swissWins === 3 || row.swissLosses === 3));
  assert.equal(swiss.filter(g => g.round === 1).length, 10);
});

test('单败双败按所需晋级数停赛，逐场指定地图，BO5 达第三胜即结束', () => {
  for (const system of ['single', 'double']) for (const melee of [true, false]) {
    const first = stage(system, { advance: 4, melee });
    const matches = mapSlots(first, 8);
    first.mapPlan = Array.from({ length: matches }, (_, i) => first.maps[i % 3]);
    const { games, standings } = play([first, stage('single', { bestOf: 1 })], 8);
    const qualifiers = standings[0].rows.filter(r => r.qualified);
    assert.equal(qualifiers.length, 4);
    assert.ok(qualifiers.every(row => !row.out));
    const opening = games.filter(g => !g.stageIndex);
    assert.equal(opening.length, matches * (melee ? 5 : 3));
    assert.ok(opening.every(g => g.map === first.mapPlan[g.seriesIndex - 1] && g.bestOf === 5 && g.bracket !== 'final'));
    assert.equal(games.length - opening.length, 3);
    assert.ok(games.slice(opening.length).every(g => g.players.every(p => qualifiers.some(row => row.players.includes(p)))));
  }
});

test('双败决赛重置、局间断点、BO 系列保持同一搭档和地图', () => {
  const s = stage('double', { bestOf: 3, teamSize: 2, partnerMode: 'game', balancedMaps: true });
  const { games } = play([s], 8, g => g.bracket === 'final' ? 2 : 1);
  assert.equal(games.at(-1).bracket, 'reset');
  for (const series of Map.groupBy(games, g => g.seriesIndex).values()) {
    assert.equal(series.length, 2);
    assert.deepEqual(series[0].players, series[1].players);
    assert.equal(series[0].map, series[1].map);
  }
  const altered = games.slice(0, 2);
  altered[1] = { ...altered[1], gameInSeries: 3 };
  assert.throws(() => stagedSchedule([s], 8, 17, altered), /签表/);
});

test('晋级人数、组别、每轮场数和地图的上下界由赛程统一校验', () => {
  const first = stage('league', { advance: 3 });
  assert.equal(stagedError([first, stage('ranking')], 4), null);
  for (const system of ['league', 'swiss', 'groups', 'single', 'double']) {
    assert.match(stagedError([first, stage(system)], 4), /偶数|至少分两组/);
  }
  assert.match(stagedError([stage('single', { advance: 2 })], 4), /冠军/);
  assert.match(stagedError([stage('ranking', { rounds: 32, gamesPerRound: 9 })], 4), /256/);
  assert.match(stagedError([stage('single', { mapPlan: ['x'] })], 4), /地图/);
  assert.match(stagedError([stage('single', { bestOf: 2 })], 4), /局数/);
  assert.match(stagedError([stage('swiss', { swissSeed: true })], 4), /继承/);
  assert.match(stagedError([stage('swiss', { swissBestOf: { '1-1': 3 } })], 4), /组别/);
  assert.match(stagedError([stage('swiss', { swissBestOf: { '0-0': 6 } })], 4), /局数/);
});

test('简易联赛也按轮锁图，旧赛程不增加系列小局', () => {
  const rules = { series: 'league', format: 'duel', rounds: 2, maps: ['a', 'b'], roundRules: true,
    mapPlan: ['b', 'a'], slots: Array(4).fill({ country: '?', position: -1 }) };
  const games = [];
  let fixture;
  while ((fixture = ra2Schedule(rules, 4, 12, games))) games.push(fixture);
  assert.deepEqual(games.map(g => g.map), [...Array(6).fill('b'), ...Array(6).fill('a')]);
  const legacy = stage('single', { roundRules: undefined });
  assert.equal(stagedGameCount([legacy], 4), 3);
});
