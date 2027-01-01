import assert from 'node:assert/strict';
import test from 'node:test';
import { stageCapacity, stagedError, stagedGameCount, stagedSchedule, stagedStandings } from '../../resources/scripts/common/games/ra2/ra2_stages.js';
import { ra2Schedule, ra2Standings, ra2RosterError } from '../../resources/scripts/common/games/ra2/ra2_tournament.js';
import { teamPlacements } from '../../resources/scripts/common/games/ra2/ra2_melee.js';

const stage = (options = {}) => ({
  name: '混战', system: 'ranking', melee: true, teamSize: 1, groups: 1, rounds: 1, advance: 0,
  maps: ['a', 'b'], mods: [], ...options,
});
const seed = 314;
function play(config, count, decide = fixture => fixture.teams) {
  const games = [];
  const limit = stagedGameCount([config], count);
  for (let fixture; (fixture = stagedSchedule([config], count, seed, games));) {
    assert.ok(games.length < limit);
    const ranks = decide(fixture);
    games.push({ ...fixture, winnerTeam: fixture.teams[ranks.indexOf(1)], ranks, scores: fixture.players.map(() => 0) });
  }
  return games;
}

test('混战名次按整队计分，并列占用最低奖励，胜者之外的同帧出局队伍记负', () => {
  const game = { teams: [1, 1, 2, 2, 3, 3, 4, 4], winnerTeam: 3, ranks: [2, 2, 2, 2, 1, 1, 4, 4],
    scores: [1, 2, 3, 4, 5, 6, 7, 8] };
  const rows = [...teamPlacements(game, [10, 6, 3, 0]).values()];
  assert.deepEqual(rows.map(r => [r.points, r.kills, r.outcome]), [
    [3, 3, 'losses'], [3, 7, 'losses'], [10, 11, 'wins'], [0, 15, 'losses'],
  ]);
  const tied = { ...game, winnerTeam: null, ranks: [1, 1, 1, 1, 3, 3, 4, 4] };
  assert.deepEqual([...teamPlacements(tied, [10, 6, 3, 0]).values()].map(r => r.points), [6, 6, 3, 0]);
  assert.deepEqual([...teamPlacements(tied).values()].map(r => r.points), [2, 2, 1, 0]);
});

test('六人搭档联赛支持 2v2v2，各局积分和队伍明细保持一致', () => {
  const rules = { series: 'league', format: 'pairs', maps: ['six'], rounds: 2, placementPoints: [7, 5, 0],
    slots: Array.from({ length: 6 }, () => ({ country: '?', position: -1 })) };
  assert.equal(ra2RosterError(rules, 6), null);
  const games = [];
  for (const ranks of [[1, 1, 2, 2, 3, 3], [3, 3, 2, 2, 1, 1]]) {
    const fixture = ra2Schedule(rules, 6, seed, games);
    assert.deepEqual(fixture.teams, [1, 1, 2, 2, 3, 3]);
    games.push({ ...fixture, ranks, winnerTeam: ranks[0], scores: Array(6).fill(1) });
  }
  const rows = ra2Standings(rules, 6, games);
  assert.deepEqual(rows.map(r => [r.team, r.rank, r.points]), [[2, 1, 10], [2, 1, 10], [1, 2, 7], [1, 2, 7], [3, 2, 7], [3, 2, 7]]);
  assert.deepEqual(rows[0].placements.map(p => [p.rank, p.points]), [[2, 5], [2, 5]]);
  assert.match(ra2RosterError({ ...rules, format: 'team2' }, 6), /混战/);
});

test('积分赛每轮等分成两场 2v2v2，分场和续赛不依赖本轮已结束场次的胜负', () => {
  const config = stage({ rounds: 4, teamSize: 2, teamsPerGame: 3, placementPoints: [10, 3, 0] });
  assert.equal(stageCapacity(config, 12), 6);
  const games = play(config, 12);
  assert.equal(games.length, 8);
  for (let round = 1; round <= 4; round++) {
    const batch = games.filter(g => g.round === round);
    assert.deepEqual(batch.map(g => g.table), [1, 2]);
    assert.equal(new Set(batch.flatMap(g => g.players)).size, 12);
    for (const game of batch) {
      assert.deepEqual(game.teams, [1, 1, 2, 2, 3, 3]);
      assert.ok(game.players.every((id, i) => i % 2 || id % 2 === 0 && game.players[i + 1] === id + 1));
    }
  }
  const reversed = play(config, 12, f => f.teams.map(n => 4 - n));
  assert.deepEqual(games.map(g => g.players), reversed.map(g => g.players));
  assert.notDeepEqual(new Set(games[0].players), new Set(games[2].players));
  for (const [i, game] of games.entries()) {
    const { ranks, scores, winnerTeam, ...fixture } = game;
    assert.deepEqual(stagedSchedule([config], 12, seed, games.slice(0, i)), fixture);
  }
  const [final] = stagedStandings([config], 12, seed, games);
  assert.ok(final.complete && final.rows.every(row => row.played === 4 && row.placements.length === 4));
  assert.equal(final.rows.reduce((sum, row) => sum + row.points, 0), 8 * 13);
  assert.throws(() => stagedSchedule([config], 12, seed, [{ ...games[0], table: 2 }]), /签表/);
});

test('混战瑞士轮依排名与交手记录换场，三场冠军次轮同组且每轮每人只打一局', () => {
  const config = stage({ system: 'swiss', teamsPerGame: 3, rounds: 3, placementPoints: [9, 3, 0] });
  const games = play(config, 9);
  assert.equal(games.length, 9);
  assert.deepEqual(games[3].players, [0, 3, 6]);
  const reversed = play(config, 9, f => f.teams.map(n => 4 - n));
  assert.deepEqual(reversed[3].players, [2, 5, 8]);
  for (const round of [1, 2, 3]) {
    const batch = games.filter(g => g.round === round);
    assert.equal(new Set(batch.flatMap(g => g.players)).size, 9);
  }
  assert.equal(stagedStandings([config], 9, seed, games)[0].rows[0].points, 27);
});

test('积分制混战分组后先比较组内名次，保留完整搭档晋级', () => {
  const config = stage({ system: 'groups', groups: 2, teamSize: 2, advance: 4, placementPoints: [5, 2, 1] });
  const games = play(config, 12);
  const [final] = stagedStandings([config], 12, seed, games);
  assert.deepEqual(final.rows.map(r => r.points), [5, 5, 2, 2, 1, 1]);
  assert.deepEqual(final.rows.filter(r => r.qualified).map(r => r.players), [[0, 1], [2, 3]]);
});

test('混战单双败逐轮取前半，败者组夺冠触发加赛，预算包含决胜局', () => {
  for (const count of [3, 4, 5, 6, 7, 8]) {
    for (const system of ['single', 'double']) {
      const config = stage({ system });
      const games = play(config, count, f => f.bracket === 'final' ? [2, 1] : f.teams);
      assert.equal(games.length, stagedGameCount([config], count));
      assert.equal(games[0].players.length, count);
      assert.equal(games[1].players.length, Math.ceil(count / 2));
      const [final] = stagedStandings([config], count, seed, games);
      assert.equal(final.rows[0].players[0], games.at(-1).players[0]);
      const dropped = Array(count).fill(0);
      for (const g of games) g.players.forEach((player, i) => {
        if (g.ranks[i] > Math.ceil(g.players.length / 2)) dropped[player]++;
      });
      assert.ok(final.rows.slice(1).every(row => dropped[row.players[0]] === (system === 'double' ? 2 : 1)));
      if (system === 'double') {
        assert.equal(games.at(-1).bracket, 'reset');
        assert.deepEqual(games.at(-1).players, games.at(-2).players.slice().reverse());
        assert.equal(play(config, count).length, games.length - 1);
      }
    }
  }
});

test('拒绝半队、无法均分、超出地图容量、不完整或递增的分值表与无效组合', () => {
  for (const [config, count] of [
    [{ teamSize: 2 }, 7], [{ teamsPerGame: 3 }, 8], [{ teamsPerGame: 2 }, 6], [{}, 2],
    [{ teamSize: 3 }, 9], [{ melee: false }, 4], [{ system: 'swiss' }, 6],
    [{ system: 'league', teamsPerGame: 3 }, 6], [{ system: 'single', placementPoints: [5, 4, 1, 0] }, 4],
    ...[[7, 1], [7, 1, 2, 0], [0, 0, 0, 0], [7, 3, 2, -1], [5, 2, 1.5, 0], [1001, 2, 1, 0]].map(placementPoints => [{ placementPoints }, 4]),
  ]) assert.ok(stagedError([stage(config)], count), JSON.stringify(config));
  assert.match(stagedError(Array(6).fill(stage({ teamsPerGame: 3, rounds: 12 })), 12), /256/);
});
