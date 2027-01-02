import test from 'node:test';
import assert from 'node:assert/strict';
import {
  stagedError, stagedGameCount, stagedSchedule, stagedStandings, stagedUpcoming,
} from '../../resources/scripts/common/games/shared/tournament_stages.js';
import { placementError, placementScale, teamPlacements } from '../../resources/scripts/common/games/shared/tournament_melee.js';
import { arenaError, arenaStage, arenaStandings } from '../../resources/scripts/common/games/shared/arena.js';

const stage = (extra = {}) => ({
  name: 'mixed ranking', system: 'ranking', teamSize: 1, melee: true, rounds: 1, groups: 1,
  advance: 0, maps: ['map-a', 'map-b', 'map-c'], mods: [], ...extra,
});

function finishAll(stages, count, seed, maxSeats) {
  const results = [];
  for (let guard = 0; guard < 256; guard++) {
    const fixture = stagedSchedule(stages, count, seed, results, maxSeats);
    if (!fixture) return results;
    const ranks = fixture.players.map((_, i) => i + 1);
    results.push({ ...fixture, ranks, scores: fixture.players.map((_, i) => i), winnerTeam: fixture.teams[0] });
  }
  throw new Error('fixture budget should terminate');
}

function playArena(stages, count, seed, maxSeats, scoreFixture = fixture => fixture.players.map((_, i) => i + 1)) {
  const games = [];
  for (let guard = 0; guard < 256; guard++) {
    const fixture = stagedSchedule(stages, count, seed, games, maxSeats);
    if (!fixture) return games;
    const ranks = scoreFixture(fixture, games);
    const first = ranks.indexOf(Math.min(...ranks));
    const winnerTeam = new Set(ranks).size === 1 ? null : fixture.teams[first];
    games.push({ ...fixture, winnerTeam, ranks, scores: fixture.players.map((player, seat) => (player + seat) % 4),
      stats: fixture.players.map((player, seat) => ({ kills: (player + seat) % 4, shots: seat + 1, survived: 1 })) });
  }
  throw new Error('arena schedule exceeded 256 games');
}

test('签表预览与实际赛果逐局对齐，瑞士轮不提前猜配对，淘汰赛不预设晋级者', () => {
  for (const system of ['ranking', 'groups', 'league', 'swiss', 'single', 'double']) {
    const knockout = system === 'single' || system === 'double';
    const rules = [stage({ system, groups: system === 'groups' ? 2 : 1, rounds: knockout ? 1 : 3,
      melee: ['ranking', 'groups'].includes(system), rotateSeats: true, rotateMaps: true })];
    const games = finishAll(rules, 6, 341, 6);
    for (let n = 0; n <= games.length; n++) {
      const past = games.slice(0, n);
      const expected = games.slice(n, knockout ? n + 1 : undefined)
        .filter(g => system !== 'swiss' || g.round === games[n].round)
        .map(({ winnerTeam, scores, ranks, ...fixture }) => fixture);
      assert.deepEqual(stagedUpcoming(rules, 6, 341, past, 6), expected);
      assert.equal(stagedStandings(rules, 6, 341, past, 6)[0].rows.reduce((sum, r) => sum + r.played, 0),
        past.reduce((sum, g) => sum + g.players.length, 0));
    }
  }
});

test('shared schedule applies a configurable per-game limit while keeping the 16-player roster limit', () => {
  const rules = [stage({ teamsPerGame: 3, rounds: 4, placementPoints: [9, 4, 0] })];
  assert.equal(stagedError(rules, 12, 6), null);
  assert.equal(stagedError(rules, 17, 6)?.includes('报名人数'), true);
  assert.equal(stagedError([stage()], 9, 8)?.includes('席位'), true);
  assert.equal(stagedGameCount(rules, 12, 6), 16);
  const games = finishAll(rules, 12, 88, 6);
  assert.equal(games.length, 16);
  assert.ok(games.every(game => game.players.length === 3));
  assert.equal(stagedStandings(rules, 12, 88, games, 6)[0].rows.length, 12);
});

test('ranking seat rotation gives every team every starting position over a full field cycle', () => {
  const count = 7;
  const rules = [stage({ rounds: count, rotateSeats: true, rotateMaps: true })];
  const games = finishAll(rules, count, 314, count);
  assert.equal(games.length, count);
  const appearances = Array.from({ length: count }, () => Array(count).fill(0));
  for (const game of games) {
    for (const [seat, teamPlayer] of game.players.entries()) appearances[teamPlayer][seat]++;
    assert.equal(game.map, rules[0].maps[(game.round - 1) % rules[0].maps.length]);
  }
  assert.ok(appearances.every(row => row.every(n => n === 1)), JSON.stringify(appearances));
});

test('split ranking tables keep the same draw and rotate player order inside each table', () => {
  const rotated = [stage({ rounds: 4, teamsPerGame: 4, rotateSeats: true, rotateMaps: true })];
  const fixed = [stage({ rounds: 4, teamsPerGame: 4, rotateSeats: false, rotateMaps: true })];
  const rotatedGames = finishAll(rotated, 8, 33, 8);
  const fixedGames = finishAll(fixed, 8, 33, 8);
  assert.deepEqual(rotatedGames.map(game => [...game.players].sort((a, b) => a - b)),
    fixedGames.map(game => [...game.players].sort((a, b) => a - b)));
  assert.ok(rotatedGames.some((game, i) => game.players.some((player, seat) => player !== fixedGames[i].players[seat])));
  for (const game of rotatedGames) assert.equal(game.map, rotated[0].maps[(game.round - 1) % rotated[0].maps.length]);
});

test('melee group rounds rotate every participant across all positions in that group', () => {
  const rules = [stage({ system: 'groups', groups: 2, rounds: 3, rotateSeats: true, rotateMaps: true })];
  const games = finishAll(rules, 6, 332, 6);
  assert.equal(games.length, 6);
  for (const group of [1, 2]) {
    const players = [...new Set(games.filter(row => row.group === group).flatMap(row => row.players))];
    const appearances = Array.from({ length: 3 }, () => Array(3).fill(0));
    for (const game of games.filter(row => row.group === group)) {
      for (const [seat, player] of game.players.entries()) appearances[players.indexOf(player)][seat]++;
      assert.equal(game.map, rules[0].maps[(game.round - 1) % rules[0].maps.length]);
    }
    assert.ok(appearances.every(row => row.every(n => n === 1)), JSON.stringify(appearances));
  }
});

test('double-round-robin league exchanges seats for both one-player and four two-player teams', () => {
  const singles = [stage({ system: 'league', melee: false, groups: 1, rounds: 2, rotateSeats: true })];
  const singlesGames = finishAll(singles, 2, 12, 8);
  assert.deepEqual(singlesGames.map(game => game.players), [[0, 1], [1, 0]]);

  const pairs = [stage({ system: 'league', melee: false, teamSize: 2, groups: 1, rounds: 2, rotateSeats: true })];
  const pairGames = finishAll(pairs, 8, 12, 8);
  const firstRound = pairGames.filter(game => game.round === 1);
  const secondRound = pairGames.filter(game => game.round === 2);
  assert.equal(firstRound.length, 6);
  assert.equal(secondRound.length, 6);
  for (const first of firstRound) {
    const returnGame = secondRound.find(game => [...game.players].sort((a, b) => a - b)
      .join(',') === [...first.players].sort((a, b) => a - b).join(','));
    assert.ok(returnGame);
    assert.deepEqual(returnGame.players.slice(0, 2), first.players.slice(2, 4));
    assert.deepEqual(returnGame.players.slice(2, 4), first.players.slice(0, 2));
  }
});

test('rotation flags leave map and seat selection reproducible when disabled', () => {
  const rules = [stage({ rounds: 4 })];
  const explicitLegacy = [stage({ rounds: 4, rotateSeats: false, rotateMaps: false })];
  const first = finishAll(rules, 6, 77, 6);
  const second = finishAll(rules, 6, 77, 6);
  assert.deepEqual(first, second);
  assert.deepEqual(first, finishAll(explicitLegacy, 6, 77, 6),
    'omitted flags preserve the historical RA2 seating and map sequence');
  assert.notDeepEqual(first.map(game => game.players), first.map(game => game.players.map((_, i) => i)));
});

test('generic placement points support twelve team seats and aggregate team placements', () => {
  const points = placementScale(12);
  assert.equal(placementError(points, 12, 12), null);
  assert.match(placementError(points, 12, 8), /每局/);
  const game = { teams: Array.from({ length: 12 }, (_, i) => i + 1), ranks: Array.from({ length: 12 }, (_, i) => i + 1),
    scores: Array(12).fill(1), winnerTeam: 1 };
  const rows = [...teamPlacements(game, points).values()];
  assert.equal(rows.length, 12);
  assert.equal(rows[0].points, 11);
  assert.equal(rows.at(-1).points, 0);
});

test('Snake 12-seat ranking uses all seats, rotates maps, and aggregates the two-stage four-round points', () => {
  const maps = ['board'];
  const rules = { system: 'ranking', teamSize: 1, melee: true, rounds: 4, groups: 1, advance: 0,
    maps, mods: [], placementPoints: [3, 2, 1, 0], rotateSeats: true, rotateMaps: true };
  const stages = [rules, { ...rules }];
  assert.equal(arenaError(stages, 4, 12, 'sum'), null);
  assert.equal(arenaError(stages, 17, 12, 'sum')?.includes('报名'), true);
  const games = playArena(stages, 4, 2031, 12, fixture => fixture.players.map(player => player + 1));
  assert.equal(games.length, 8);
  const report = arenaStandings(stages, 4, 2031, games, 12, 'sum');
  assert.deepEqual(report.totals.map(row => row.points), [24, 16, 8, 0]);
  assert.deepEqual(report.totals.map(row => row.rank), [1, 2, 3, 4]);
  assert.ok(report.totals.every(row => row.played === 8 && row.stats.shots > 0));
  for (const phase of [games.slice(0, 4), games.slice(4)]) {
    const seats = Array.from({ length: 4 }, () => Array(4).fill(0));
    for (const game of phase) for (const [position, player] of game.players.entries()) seats[player][position]++;
    assert.ok(seats.every(row => row.every(n => n === 1)));
  }
});

test('Tank eight entrants can advance whole 2v2 teams from groups into a league and retain eliminated placements', () => {
  const groups = stage({ system: 'groups', melee: false, teamSize: 2, groups: 2, rounds: 2, advance: 4,
    rotateSeats: true, rotateMaps: true });
  const league = stage({ system: 'league', melee: false, teamSize: 2, groups: 1, rounds: 3, advance: 0,
    rotateSeats: true, rotateMaps: true });
  assert.equal(arenaError([groups, league], 8, 6, 'last'), null);
  assert.match(arenaError([groups, league], 8, 8, 'sum'), /累计积分/);
  const games = playArena([groups, league], 8, 510, 8);
  const standings = arenaStandings([groups, league], 8, 510, games, 6, 'last');
  assert.equal(games.length, 7);
  assert.equal(standings.tables[0].rows.length, 4);
  assert.equal(standings.tables[1].rows.length, 2);
  assert.ok(standings.totals.every(row => row.rank > 0 && row.played > 0));
  assert.deepEqual(standings.totals.map(row => row.rank).sort((a, b) => a - b), [1, 1, 3, 3, 5, 5, 7, 7]);
  assert.ok(standings.totals.every(row => row.stats.shots > 0));
});

test('Swiss and single/double elimination support second-stage advancement and produce complete final placements', () => {
  const swiss = stage({ system: 'swiss', melee: false, teamSize: 1, groups: 1, rounds: 3, advance: 4 });
  const single = stage({ system: 'single', melee: false, teamSize: 1, groups: 1, rounds: 1, advance: 0 });
  const double = { ...single, system: 'double' };
  for (const finish of [single, double]) {
    const stages = [swiss, finish];
    assert.equal(arenaError(stages, 8, 8, 'last'), null);
    const games = playArena(stages, 8, finish.system === 'single' ? 71 : 72, 8,
      fixture => fixture.bracket === 'final'
        ? [2, 1] : fixture.players.map((player, seat) => player + seat + 1));
    const result = arenaStandings(stages, 8, finish.system === 'single' ? 71 : 72, games, 8, 'last');
    assert.equal(result.tables[0].rows.length, 8);
    assert.equal(result.tables[1].rows.length, 4);
    assert.ok(result.totals.every(row => Number.isInteger(row.rank) && row.rank >= 1 && row.rank <= 8));
    assert.deepEqual(result.totals.map(row => row.player).sort((a, b) => a - b), Array.from({ length: 8 }, (_, i) => i));
    assert.equal(result.tables[1].complete, true);
  }
});

test('Snake 12-seat and Tank eight-entrant rosters trace each supported tournament system offline', () => {
  for (const { count, maxSeats, game } of [{ count: 12, maxSeats: 12, game: 'snake' }, { count: 8, maxSeats: 6, game: 'tank' }]) {
    for (const system of ['league', 'groups', 'swiss', 'single', 'double', 'ranking']) {
      const teamSize = game === 'tank' && ['league', 'groups', 'single', 'double'].includes(system) ? 2 : 1;
      const melee = game === 'snake' || system === 'ranking' || system === 'groups';
      const extra = {
        system, melee, teamSize, groups: system === 'groups' ? 2 : 1,
        rounds: ['single', 'double'].includes(system) ? 1 : 2,
        teamsPerGame: system === 'swiss' && melee ? 3 : system === 'ranking' && game === 'tank' ? 4 : undefined,
        rotateSeats: true, rotateMaps: true, maps: ['field-a', 'field-b'],
      };
      const rules = [stage(extra)];
      const label = game + ' ' + system + ' (' + count + ')';
      assert.equal(arenaError(rules, count, maxSeats, 'last'), null, label);
      let games;
      try {
        games = playArena(rules, count, 90210 + count, maxSeats,
          fixture => fixture.bracket === 'final'
            ? fixture.teams.map(team => team === fixture.teams[0] ? 2 : 1)
            : fixture.players.map((_, i) => i + 1));
      } catch (error) {
        throw new Error(label + ': ' + error.message, { cause: error });
      }
      assert.ok(games.length <= stagedGameCount(rules, count, maxSeats));
      assert.ok(games.length > 0 && games.length <= 256);
      const { tables, totals } = arenaStandings(rules, count, 90210 + count, games, maxSeats, 'last');
      assert.equal(tables[0].rows.length, count / teamSize);
      assert.equal(totals.length, count);
      assert.ok(totals.every(row => row.rank > 0 && Number.isFinite(row.kills)));
    }
  }
});

test('tied melee placements preserve shared points and do not invent a winner', () => {
  const game = { teams: [1, 2, 3, 4], ranks: [1, 1, 3, 4], scores: [5, 7, 3, 1], winnerTeam: null };
  const rows = [...teamPlacements(game, [3, 2, 1, 0]).values()];
  assert.deepEqual(rows.map(row => [row.rank, row.points, row.outcome]), [
    [1, 2, 'draws'], [1, 2, 'draws'], [3, 1, 'losses'], [4, 0, 'losses'],
  ]);
});

test('stage validation rejects malformed rotation and impossible tank/snake formats before simulation', () => {
  const base = stage();
  assert.match(stagedError([{ ...base, rotateSeats: 1 }], 4, 8), /轮换配置/);
  assert.match(stagedError([{ ...base, rotateMaps: 'yes' }], 4, 8), /轮换配置/);
  assert.match(arenaError([stage({ teamSize: 3, melee: true, teamsPerGame: 3 })], 9, 8, 'last'), /席位/);
  assert.match(arenaError([stage({ system: 'league', teamSize: 2, melee: false, advance: 3 })], 8, 8, 'last'), /完整队伍/);
  assert.match(arenaError([base], 4, 8, 'invalid'), /排名方式/);
  assert.ok(arenaStage(2, ['board']).system === 'league');
  for (let count = 2; count <= 12; count++) {
    const snake = arenaStage(count, ['board']);
    assert.equal(arenaError([snake], count, 12, 'last'), null, 'Snake roster ' + count);
  }
  for (let count = 2; count <= 8; count++) {
    const tank = count <= 6 ? arenaStage(count, ['depot']) : stage({ system: 'groups', groups: 2, melee: true });
    assert.equal(arenaError([tank], count, 6, 'last'), null, 'Tank roster ' + count);
  }
});

test('ranking supports twelve Snake players while tank allows eight entrants across six-seat games', () => {
  const snake = { ...stage({ rounds: 2, rotateMaps: true }), teamsPerGame: 3 };
  const snakeGames = playArena([snake], 12, 555, 12);
  assert.equal(snakeGames.length, 8);
  assert.ok(snakeGames.every(game => game.players.length === 3));
  const tank = { ...stage({ rounds: 2 }), teamsPerGame: 4 };
  assert.equal(stagedError([tank], 8, 6), null);
  assert.match(stagedError([{ ...tank, teamSize: 2, teamsPerGame: 4 }], 8, 6), /席位/);
});

test('legacy archived arena games without newer stats remain readable', () => {
  const stages = [stage({ rounds: 1 })];
  const [game] = playArena(stages, 3, 1234, 8);
  delete game.stats;
  const result = arenaStandings(stages, 3, 1234, [game], 8, 'sum');
  assert.ok(result.totals.every(row => Number.isFinite(row.kills) && Object.keys(row.stats).length === 0));
});
