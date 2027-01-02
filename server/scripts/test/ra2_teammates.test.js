import test from 'node:test';
import assert from 'node:assert/strict';
import { stagedError, stagedGameCount, stagedSchedule, stagedStandings } from '../../resources/scripts/common/games/ra2/ra2_stages.js';

const stage = (extra = {}) => ({
  name: '测试', system: 'league', teamSize: 2, melee: false, rounds: 1,
  groups: 1, advance: 0, maps: ['map'], mods: [], ...extra,
});

/** 每局按局内队号给出不同名次，支持逐局续赛。 */
function play(stages, count, seed = 123) {
  const games = [];
  for (let fixture; (fixture = stagedSchedule(stages, count, seed, games));) {
    assert.equal(new Set(fixture.players).size, fixture.players.length);
    assert.ok(games.length < 256);
    games.push({ ...fixture, winnerTeam: 1, ranks: fixture.teams.slice(), scores: fixture.players.map(() => 1) });
  }
  return { games, standings: stagedStandings(stages, count, seed, games) };
}

test('预设搭配按排列组队，按个人积分晋级且允许非整队晋级', () => {
  const stages = [stage({ partnerMode: 'preset', partners: [0, 2, 1, 3], advance: 3 }),
    stage({ teamSize: 1, partnerMode: 'preset' })];
  assert.equal(stagedError(stages, 4), null);
  const { games, standings } = play(stages, 4);
  assert.deepEqual(games[0].players, [0, 2, 1, 3]);
  assert.equal(standings[0].rows.length, 4);
  assert.equal(standings[0].rows.filter(r => r.qualified).length, 3);
  assert.deepEqual(standings[0].rows.slice(0, 2).map(r => r.points), [3, 3]);
});

test('固定队伍跨阶段保持组合，拒绝拆队或改变队伍人数', () => {
  const first = stage({ partnerMode: 'fixed', partners: [0, 2, 1, 3] });
  const second = stage({ partnerMode: 'fixed' });
  assert.equal(stagedError([first, second], 4), null);
  assert.equal(stagedError([first, stage()], 4), null);
  assert.match(stagedError([first, stage({ partnerMode: 'fixed', partners: [0, 2, 1, 3] })], 4), /拆分/);
  assert.match(stagedError([first, stage({ partnerMode: 'preset' })], 4), /固定/);
  const { games, standings } = play([first, second], 4);
  assert.equal(standings[0].rows.length, 2);
  assert.deepEqual(new Set(games[0].players.slice(0, 2)), new Set(games[1].players.slice(0, 2)));
});

test('每轮固定及每场随机可重现，名次积分归个人', () => {
  for (const partnerMode of ['round', 'game']) {
    const config = stage({ partnerMode, rounds: 4 });
    const { games, standings } = play([config], 6);
    assert.deepEqual(play([config], 6).games, games);
    assert.equal(standings[0].rows.length, 6);
    assert.equal(standings[0].rows.reduce((n, r) => n + r.played, 0), games.length * 4);
    if (partnerMode === 'round') {
      for (let round = 1; round <= 4; round++) {
        const pairs = new Map();
        for (const game of games.filter(g => g.round === round)) {
          for (let i = 0; i < game.players.length; i += 2) {
            const key = game.players.slice(i, i + 2).sort().join(',');
            for (const p of game.players.slice(i, i + 2)) {
              if (pairs.has(p)) assert.equal(pairs.get(p), key);
              pairs.set(p, key);
            }
          }
        }
      }
    }
  }
});

test('排名赛支持等分名次和最多256局，保持逐局续赛', () => {
  const config = stage({ system: 'ranking', melee: true, partnerMode: 'round',
    teamsPerGame: 3, placementPoints: [5, 5, 0], rounds: 3 });
  const { games, standings } = play([config], 6);
  assert.equal(games.length, 3);
  assert.equal(standings[0].rows.reduce((n, r) => n + r.points, 0), 60);
  assert.equal(stagedError([{ ...config, rounds: 256 }], 6), null);
  assert.equal(stagedGameCount([{ ...config, rounds: 256 }], 6), 256);
  assert.match(stagedError([{ ...config, rounds: 257 }], 6), /轮数/);
});

test('拒绝无效队友排列，旧版默认保持队伍计分', () => {
  assert.match(stagedError([stage({ partnerMode: 'preset', partners: [0, 1, 1, 3] })], 4), /排列/);
  assert.match(stagedError([stage({ partnerMode: 'game', partners: [0, 1, 2, 3] })], 4), /排列/);
  assert.equal(play([stage()], 4).standings[0].rows.length, 2);
});

test('256 局抽签混战在多地图间切换，断点前后各席出场相等，个人积分等于实际局分', () => {
  const maps = Array.from({ length: 80 }, (_, i) => 'arena' + i);
  const stages = [stage({ maps, system: 'ranking', melee: true, partnerMode: 'round',
    sampleTeams: 3, rounds: 256, placementPoints: [10, 6, 0] })];
  const seed = 8953;
  const { games, standings } = play(stages, 12, seed);
  assert.equal(games.length, 256);
  assert.ok(new Set(games.map(g => g.map)).size > 60);
  assert.ok(games.every(g => g.players.length === 6 && maps.includes(g.map)));
  for (const end of [128, 256]) {
    const saved = JSON.parse(JSON.stringify(games.slice(0, end)));
    const snapshot = stagedStandings(stages, 12, seed, saved);
    assert.equal(snapshot[0].complete, end === 256);
    assert.equal(snapshot[0].rows.length, 12);
    for (const row of snapshot[0].rows) {
      const id = row.players[0];
      const appearances = saved.filter(game => game.players.includes(id));
      assert.equal(appearances.length, end / 2);
      assert.equal(row.played, appearances.length);
      assert.equal(row.points, appearances.reduce((sum, g) =>
        sum + stages[0].placementPoints[g.ranks[g.players.indexOf(id)] - 1], 0));
    }
    if (end < games.length) {
      const { winnerTeam, ranks, scores, ...expected } = games[end];
      assert.deepEqual(stagedSchedule(stages, 12, seed, saved), expected);
    } else assert.deepEqual(snapshot, standings);
  }
});

test('抽选排名赛优先安排出场少的队伍，允许名单不能整分', () => {
  const config = stage({ system: 'ranking', melee: true, partnerMode: 'fixed',
    sampleTeams: 3, rounds: 8, placementPoints: [5, 3, 0] });
  assert.equal(stagedError([config], 10), null);
  assert.equal(stagedGameCount([config], 10), 8);
  const { games, standings } = play([config], 10);
  assert.equal(games.length, 8);
  assert.ok(games.every(g => g.players.length === 6));
  const counts = standings[0].rows.map(r => r.played);
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1);
  assert.match(stagedError([{ ...config, teamsPerGame: 5 }], 10), /抽选/);
  assert.match(stagedError([{ ...config, sampleTeams: 5 }], 10), /抽选/);
});

test('个人组队在各赛制中不复活已淘汰席位，联赛和瑞士轮保持出场数', () => {
  for (const partnerMode of ['game', 'round']) {
    for (const system of ['league', 'groups', 'swiss', 'single', 'double']) {
      const config = stage({ system, partnerMode, groups: system === 'groups' ? 2 : 1,
        rounds: ['single', 'double'].includes(system) ? 1 : 3 });
      const { games, standings } = play([config], 8);
      const rows = standings[0].rows;
      if (['league', 'groups', 'swiss'].includes(system)) {
        assert.equal(new Set(rows.map(r => r.played)).size, 1, system + ':' + partnerMode);
      } else {
        const eliminated = new Set();
        const losses = new Map();
        for (const game of games) {
          for (const p of game.players) assert.ok(!eliminated.has(p), system + ':' + partnerMode);
          for (const [i, p] of game.players.entries()) if (game.teams[i] !== game.winnerTeam) {
            losses.set(p, (losses.get(p) ?? 0) + 1);
            if (losses.get(p) >= (system === 'single' ? 1 : 2)) eliminated.add(p);
          }
        }
      }
    }
  }
});

test('抽选模式各队友规则下个人出场差不超过一局', () => {
  for (const partnerMode of ['preset', 'game', 'round', 'fixed']) {
    for (let seed = 0; seed < 10; seed++) {
      const config = stage({ system: 'ranking', melee: true, partnerMode, sampleTeams: 3, rounds: 9 });
      const { standings } = play([config], 10, seed);
      const counts = standings[0].rows.map(r => r.played);
      assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, partnerMode);
    }
  }
});

test('循环赛每局随机队友后恢复签表席位，每人场数相同', () => {
  const { games, standings } = play([stage({ partnerMode: 'game', rounds: 3 })], 10);
  assert.ok(standings[0].rows.every(row => row.played === 12));
  const partners = new Map();
  let changed = false;
  for (const game of games) for (let i = 0; i < game.players.length; i += 2) {
    const [a, b] = game.players.slice(i, i + 2);
    if (partners.has(a) && partners.get(a) !== b) changed = true;
    partners.set(a, b);
  }
  assert.ok(changed);
});
