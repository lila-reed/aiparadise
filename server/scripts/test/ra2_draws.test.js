import test from 'node:test';
import assert from 'node:assert/strict';
import { stagedError, stagedSchedule, stagedStandings } from '../../resources/scripts/common/games/ra2/ra2_stages.js';

/** 构造启用新抽签规则的阶段。 */
const stage = (system, options = {}) => ({
  system, name: system, roundRules: true, drawRules: true, teamSize: 1,
  rounds: 1, groups: 2, advance: 0, melee: system === 'ranking',
  maps: ['a', 'b'], mods: [], ...options,
});

/** 用固定名次生成离线赛果，保留每局签表供断点续赛核对。 */
function play(stages, count, seed) {
  const games = [];
  let fixture;
  while ((fixture = stagedSchedule(stages, count, seed, games))) {
    assert.ok(games.length < 256);
    const winnerTeam = fixture.teams[0];
    games.push({ ...fixture, winnerTeam, scores: fixture.teams.map(t => t === winnerTeam ? 3 : 1),
      ranks: fixture.teams.map(t => t) });
  }
  return { games, standings: stagedStandings(stages, count, seed, games) };
}

test('后续双败按上阶段名次分入胜败组，分母支持二和三', () => {
  for (const divisor of [2, 3]) {
    const stages = [stage('ranking'), stage('double', { upperDivisor: divisor, bestOf: 1 })];
    const { games, standings } = play(stages, 6, 37);
    const order = standings[0].rows.map(row => row.players[0]);
    const upper = games.find(g => g.stageIndex === 1 && g.bracket === 'upper');
    const lower = games.find(g => g.stageIndex === 1 && g.bracket === 'lower');
    assert.ok(upper && lower);
    assert.ok(upper.players.every(p => order.slice(0, 6 / divisor).includes(p)));
    assert.ok(lower.players.every(p => order.slice(6 / divisor).includes(p)));
    assert.ok(upper.draw && typeof upper.draw === 'object');
    assert.ok(Number.isInteger(upper.draw.seed));
    assert.equal(standings[1].rows.filter(row => row.qualified).length, 1);
  }
});

test('后续单败首轮按名次分档，前档对后档，其余互相配对', () => {
  for (const divisor of [2, 4]) {
    const stages = [stage('ranking'), stage('single', { opponentDivisor: divisor, bestOf: 1 })];
    const { games, standings } = play(stages, 8, 61);
    const order = standings[0].rows.map(row => row.players[0]);
    const opening = games.filter(g => g.stageIndex === 1 && g.round === 1);
    const high = order.slice(0, 8 / divisor), low = order.slice(8 - 8 / divisor);
    const middle = order.slice(8 / divisor, 8 - 8 / divisor);
    assert.equal(opening.length, 4);
    for (const game of opening) {
      assert.ok(game.draw && typeof game.draw === 'object');
      assert.ok(Number.isInteger(game.draw.seed));
      const [a, b] = game.players;
      assert.ok(high.includes(a) && low.includes(b) || high.includes(b) && low.includes(a)
        || middle.includes(a) && middle.includes(b));
    }
    assert.equal(standings[1].rows.filter(row => row.qualified).length, 1);
  }
});

test('抽签可按种子重现并从任意已完成小局续赛', () => {
  const stages = [stage('ranking'), stage('single', { opponentDivisor: 4, bestOf: 3 })];
  const { games } = play(stages, 8, 71);
  assert.deepEqual(play(stages, 8, 71).games, games);
  for (let i = 0; i < games.length; i++) {
    const { winnerTeam, scores, ranks, ...fixture } = games[i];
    assert.deepEqual(stagedSchedule(stages, 8, 71, games.slice(0, i)), fixture);
    if (fixture.gameInSeries > 1) assert.deepEqual(fixture.players, games[i - 1].players);
  }
  const openings = Array.from({ length: 8 }, (_, i) => play(stages, 8, i + 1).games
    .filter(g => g.stageIndex === 1 && g.round === 1).map(g => g.players.slice().sort((a, b) => a - b).join('-')).sort().join(','));
  assert.ok(new Set(openings).size > 1);
});

test('拒绝非法分档、不可整除人数和非二次幂单败签位', () => {
  const first = stage('ranking');
  const invalid = [
    [[stage('double', { upperDivisor: 2 })], 8],
    [[stage('single', { opponentDivisor: 2 })], 8],
    [[first, stage('double', { upperDivisor: 4 })], 8],
    [[first, stage('single', { opponentDivisor: 3 })], 8],
    [[first, stage('double', { upperDivisor: 3 })], 8],
    [[first, stage('single', { opponentDivisor: 4 })], 6],
    [[stage('single')], 6],
    [[stage('single', { advance: 3 }), stage('ranking')], 8],
    [[first, stage('single', { melee: true, opponentDivisor: 2 })], 8],
    [[first, stage('double', { opponentDivisor: 2 })], 8],
  ];
  for (const [stages, count] of invalid) assert.ok(stagedError(stages, count));
});

test('随机队友不穿越首尾档，整轮公示与每场实际上阵人员相符', () => {
  for (const partnerMode of ['round', 'game']) {
    for (const system of ['single', 'double', 'swiss']) {
      const phase = stage(system, { teamSize: 2, partnerMode,
        ...(system === 'single' ? { opponentDivisor: 2 } : system === 'double' ? { upperDivisor: 2 }
          : { swissSeed: true, rounds: 2 }) });
      const stages = [stage('ranking'), phase];
      const { games, standings } = play(stages, 8, 53);
      const high = new Set(standings[0].rows.slice(0, 4).map(r => r.players[0]));
      const rounds = Map.groupBy(games.filter(g => g.stageIndex === 1 && !['final', 'reset'].includes(g.bracket)), g => g.round);
      for (const [round, results] of rounds) {
        const { tables, byes, partners } = results[0].draw;
        assert.equal(partners, partnerMode);
        const playing = results.filter(g => g.gameInSeries === 1);
        assert.equal(tables.length, playing.length);
        assert.deepEqual(tables.map(t => t.teams.flat()), playing.map(g => g.players));
        const people = [...tables.flatMap(t => t.teams.flat()), ...byes.flat()];
        assert.equal(new Set(people).size, people.length);
        if (round === 1) {
          assert.equal(people.length, 8);
          for (const table of tables) for (const team of table.teams) {
            assert.equal(high.has(team[0]), high.has(team[1]));
          }
        }
      }
    }
  }
});

test('不接受跨档的预设搭档、不均分的小组和奇数签位的双队瑞士轮', () => {
  const first = stage('ranking');
  const partners = [0, 4, 1, 5, 2, 6, 3, 7];
  assert.match(stagedError([first, stage('double', { upperDivisor: 2, teamSize: 2, partnerMode: 'preset', partners })], 8), /跨越/);
  assert.match(stagedError([stage('groups', { groups: 3 })], 8), /等分/);
  assert.match(stagedError([stage('swiss', { teamSize: 2 })], 6), /偶数/);
  assert.match(stagedError([stage('single', { teamSize: 2, advance: 6 }), stage('ranking')], 8), /整数次方/);
  assert.equal(stagedError([stage('single', { teamSize: 2, advance: 4 }), stage('league', {teamSize: 2})], 8), null);
});

test('双败 12 进 4 时胜败分组可容纳在八席地图，按剩余名额停赛', () => {
  const stages = [stage('ranking', { teamsPerGame: 4 }), stage('double', { upperDivisor: 3, melee: true, advance: 4 }),
    stage('single', { bestOf: 1 })];
  const result = play(stages, 12, 235);
  const field = result.games.filter(g => g.stageIndex === 1);
  assert.ok(field.every(g => g.players.length <= 8));
  assert.deepEqual(field[0].draw.tables.map(table => table.teams.length), [4, 8]);
  assert.equal(result.standings[1].rows.filter(r => !r.out).length, 4);
});
