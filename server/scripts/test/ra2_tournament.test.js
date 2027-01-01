import test from "node:test";
import assert from "node:assert/strict";
import { RA2_FORMATS, RA2_SERIES, ra2GameCount, ra2RosterError, ra2Schedule, ra2Standings } from "../../resources/scripts/common/games/ra2/ra2_tournament.js";

const base = (format, series = "single", rounds = 1) => ({ format, series, rounds, maps: ["map-a", "map-b"], slots: Array.from({ length: 8 }, (_, position) => ({ country: "random", position })) });
const settle = (fixture, winner = 1, ranks = null, scores = null) => {
  const teams = [...new Set(fixture.teams)];
  const ranksByTeam = new Map(teams.map(team => [team, team === winner ? 1 : 2]));
  return { ...fixture, winnerTeam: winner, ranks: ranks || fixture.teams.map(team => ranksByTeam.get(team)), scores: scores || fixture.players.map((_, index) => index + 1) };
};

test("形式、系列、人数和规则边界正确校验", () => {
  assert.deepEqual(Object.keys(RA2_FORMATS), ["duel", "melee", "pairs", "team2", "team3", "team4"]);
  assert.deepEqual(Object.keys(RA2_SERIES), ["single", "league", "cup", "stages"]);
  for (const [format, count] of [["duel", 2], ["melee", 8], ["pairs", 8], ["team2", 4], ["team3", 6], ["team4", 8]]) assert.equal(ra2RosterError(base(format), count), null);
  assert.match(ra2RosterError(base("team2"), 6), /需要4名/);
  assert.equal(ra2RosterError(base("pairs", "league"), 6), null);
  assert.match(ra2RosterError(base("pairs", "league"), 7), /6 或 8/);
  assert.equal(ra2RosterError(base("team2", "league", 2), 8), null);
  assert.equal(ra2RosterError(base("melee", "league", 5), 7), null);
  assert.match(ra2RosterError(base("melee", "league", 1), 4), /2至5轮/);
  assert.match(ra2RosterError(base("duel", "league", 4), 4), /1至3轮/);
  assert.match(ra2RosterError(base("duel", "cup", 2), 4), /固定设置为1轮/);
  const randomSlot = base("duel");
  randomSlot.slots[0].position = -1;
  assert.equal(ra2RosterError(randomSlot, 2), null);
  assert.match(ra2RosterError({ ...base("duel"), maps: [] }, 2), /地图池/);
});

test("确定性地图、种子和连续报名组队", () => {
  const rules = base("team2");
  const fixture = ra2Schedule(rules, 4, 123, []);
  assert.deepEqual(fixture, ra2Schedule(rules, 4, 123, []));
  assert.deepEqual(fixture.players, [0, 1, 2, 3]);
  assert.deepEqual(fixture.teams, [1, 1, 2, 2]);
  assert.ok(rules.maps.includes(fixture.map));
  assert.equal(ra2Schedule(rules, 4, 123, [settle(fixture)]), null);
  assert.deepEqual(ra2Schedule(base("pairs"), 8, 9, []).teams, [1, 1, 2, 2, 3, 3, 4, 4]);
});

test("组队赛可报名三支以上战队，多个轮次仍受单局房间容量限制", () => {
  for (const format of ["team2", "team3", "team4"]) {
    for (const series of ["league", "cup"]) {
      const rules = { ...base(format, series, series === "league" ? 2 : 1),
        slots: Array.from({ length: 12 }, () => ({ country: "?", position: -1 })) };
      const games = [];
      for (let fixture; (fixture = ra2Schedule(rules, 12, 13256, games));) {
        assert.equal(fixture.players.length, RA2_FORMATS[format].maxPlayers);
        games.push(settle(fixture, null, null, Array(fixture.players.length).fill(0)));
      }
      assert.equal(games.length, ra2GameCount(rules, 12));
      const rows = ra2Standings(rules, 12, games);
      if (series === "cup") {
        assert.equal(games.at(-1).stage, "决赛");
        assert.equal(rows.filter(r => r.rank === 1).length, RA2_FORMATS[format].teamSize);
      } else assert.ok(rows.every(r => r.draws === 2 * (12 / RA2_FORMATS[format].teamSize - 1)));
    }
  }
});

test("duel 和 2v2 联赛以完整队伍两两循环对阵", () => {
  const rules = base("team2", "league", 1);
  const fixtures = [];
  const results = [];
  for (let index = 0; index < 6; index++) {
    const fixture = ra2Schedule(rules, 8, 44, results);
    assert.ok(fixture);
    fixtures.push(fixture);
    results.push(settle(fixture));
  }
  assert.equal(ra2Schedule(rules, 8, 44, results), null);
  assert.deepEqual(fixtures.map(fixture => fixture.players), [[0, 1, 2, 3], [0, 1, 4, 5], [0, 1, 6, 7], [2, 3, 4, 5], [2, 3, 6, 7], [4, 5, 6, 7]]);
});

test("两队积分胜3平1负0，组队成员共享聚合战果", () => {
  const rules = base("team2", "league", 1);
  const first = ra2Schedule(rules, 4, 2, []);
  const results = [settle(first, null, [1, 1, 1, 1], [4, 6, 2, 3])];
  const rows = ra2Standings(rules, 4, results);
  assert.deepEqual(rows.map(({ player, team, played, draws, points, score, rank }) => [player, team, played, draws, points, score, rank]), [
    [0, 1, 1, 1, 1, 10, 1], [1, 1, 1, 1, 1, 10, 1], [2, 2, 1, 1, 1, 5, 2], [3, 2, 1, 1, 1, 5, 2],
  ]);
  const decisive = [settle(first, 2)];
  assert.deepEqual(ra2Standings(rules, 4, decisive).slice(0, 2).map(row => [row.team, row.wins, row.points]), [[2, 1, 3], [2, 1, 3]]);
});

test("混战使用击败队数积分，同名次按同分计", () => {
  const rules = base("melee");
  const fixture = ra2Schedule(rules, 4, 8, []);
  const results = [{ ...fixture, winnerTeam: null, ranks: [1, 1, 3, 3], scores: [7, 7, 2, 4] }];
  const rows = ra2Standings(rules, 4, results);
  assert.deepEqual(rows.map(({ player, points, score, draws, rank }) => [player, points, score, draws, rank]), [
    [0, 2, 7, 1, 1], [1, 2, 7, 1, 1], [3, 0, 4, 1, 3], [2, 0, 2, 1, 4],
  ]);
});

test("单败淘汰支持轮空、局内到全局队伍映射和最终冠军", () => {
  const rules = base("duel", "cup", 1);
  const results = [];
  const seen = [];
  while (true) {
    const fixture = ra2Schedule(rules, 5, 2024, results);
    if (!fixture) break;
    seen.push(fixture);
    results.push(settle(fixture, 1));
  }
  assert.equal(seen.length, 4);
  assert.deepEqual(seen.map(fixture => fixture.round), [1, 2, 2, 3]);
  assert.deepEqual(seen.at(-1).players, [0, 3]);
  const rows = ra2Standings(rules, 5, results);
  assert.equal(rows[0].player, 0);
  assert.equal(rows[0].rank, 1);
  assert.equal(rows[1].player, 3);
  assert.equal(rows[1].rank, 2);
});

test("2v2淘汰赛在每局重新映射局内胜队到正确全局队伍", () => {
  const rules = base("team2", "cup", 1);
  const results = [];
  const seen = [];
  while (true) {
    const fixture = ra2Schedule(rules, 8, 71, results);
    if (!fixture) break;
    seen.push(fixture);
    results.push(settle(fixture, 1));
  }
  assert.deepEqual(seen.map(fixture => fixture.players), [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 4, 5]]);
  const standings = ra2Standings(rules, 8, results);
  assert.equal(standings[0].team, 1);
  assert.equal(standings[0].rank, 1);
  assert.equal(standings.find(row => row.team === 3).rank, 2);
});

test("混战和搭档杯逐轮淘汰过半队伍，最终阶段决定冠亚军", () => {
  for (const [format, count] of [["melee", 5], ["pairs", 8]]) {
    const rules = base(format, "cup", 1);
    const results = [];
    const rounds = [];
    while (true) {
      const fixture = ra2Schedule(rules, count, 333, results);
      if (!fixture) break;
      rounds.push(fixture.round);
      const ranked = new Map([...new Set(fixture.teams)].map(team => [team, team]));
      results.push({ ...fixture, winnerTeam: 1, ranks: fixture.teams.map(team => ranked.get(team)), scores: fixture.players.map((_, index) => index) });
    }
    assert.deepEqual(rounds, format === "melee" ? [1, 2, 3] : [1, 2]);
    const standings = ra2Standings(rules, count, results);
    assert.equal(standings[0].rank, 1);
    assert.equal(standings[0].team, 1);
    assert.equal(standings.find(row => row.team === 2).rank, 2);
  }
});
