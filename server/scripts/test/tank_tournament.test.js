import test from "node:test";
import assert from "node:assert/strict";
import { TANK_FORMATS, tankFixtures, tankStandings } from "../../resources/scripts/common/games/tank/tank_tournament.js";

test("赛制声明和报名范围明确", () => {
  assert.deepEqual(Object.keys(TANK_FORMATS), ["duel", "team", "melee", "league"]);
  assert.deepEqual(Object.values(TANK_FORMATS).map(({ minPlayers, maxPlayers }) => [minPlayers, maxPlayers]), [[2, 2], [2, 6], [3, 6], [3, 6]]);
});

test("单挑和组队赛程可复现，组队补位并在次轮换边", () => {
  const duel = tankFixtures("duel", 2, 123);
  assert.deepEqual(duel, tankFixtures("duel", 2, 123));
  assert.deepEqual(duel[0].players, [0, 1]);
  assert.deepEqual(duel[0].teams, [0, 1]);

  const team = tankFixtures("team", 3, 77, 2);
  assert.equal(team.length, 2);
  assert.deepEqual(team[0].players, [0, 2, 1, -1]);
  assert.deepEqual(team[0].teams, [0, 0, 1, 1]);
  assert.deepEqual(team[1].players, [-1, 1, 2, 0]);
  assert.deepEqual(team[1].teams, [1, 1, 0, 0]);
  assert.equal(team[0].seed, team[1].seed);
});

test("混战与循环联赛正确配对，轮次种子规则稳定", () => {
  const melee = tankFixtures("melee", 5, 91, 3);
  assert.deepEqual(melee, tankFixtures("melee", 5, 91, 3));
  assert.equal(melee.length, 3);
  assert.deepEqual([...melee[0].players].sort(), [0, 1, 2, 3, 4]);
  assert.deepEqual(melee[1].players, [...melee[0].players].reverse());
  assert.equal(melee[0].seed, melee[1].seed);
  assert.notEqual(melee[2].seed, melee[0].seed);

  const league = tankFixtures("league", 4, 12, 2);
  assert.equal(league.length, 12);
  assert.deepEqual(league.slice(0, 6).map(({ players }) => players), [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]]);
  assert.deepEqual(league.slice(6).map(({ players }) => players), [[1, 0], [2, 0], [3, 0], [2, 1], [3, 1], [3, 2]]);
  assert.deepEqual(league.slice(0, 6).map(({ seed }) => seed), league.slice(6).map(({ seed }) => seed));
  assert.throws(() => tankFixtures("league", 3, 1, 3), RangeError);
});

test("参数和已完成对局数据严格校验", () => {
  assert.throws(() => tankFixtures("other", 2, 0), TypeError);
  assert.throws(() => tankFixtures("duel", 1, 0), RangeError);
  assert.throws(() => tankFixtures("duel", 2, -1), RangeError);
  assert.throws(() => tankFixtures("duel", 2, 1.5), RangeError);
  assert.throws(() => tankFixtures("duel", 2, 0, 0), RangeError);
  assert.throws(() => tankStandings("duel", 2, [{ players: [0, 1], teams: [0, 1], winnerTeam: 2, kills: [1, 0] }]), TypeError);
  assert.throws(() => tankStandings("duel", 2, [{ players: [0, 1], teams: [0, 1], winnerTeam: 0, kills: [1] }]), TypeError);
});

test("联赛积分击杀并列排名，组队队员共享团队排名", () => {
  const fixtures = tankFixtures("league", 3, 7);
  const games = fixtures.map((fixture, index) => ({
    ...fixture,
    winnerTeam: index === 0 ? 0 : index === 1 ? 1 : null,
    kills: [index + 1, 1],
  }));
  const standings = tankStandings("league", 3, games);
  assert.deepEqual(standings.map(({ player, points, kills, rank }) => [player, points, kills, rank]), [
    [2, 4, 2, 1], [0, 3, 3, 2], [1, 1, 4, 3],
  ]);

  const teamFixtures = tankFixtures("team", 4, 8);
  const teamStandings = tankStandings("team", 4, [{ ...teamFixtures[0], winnerTeam: 1, kills: [2, 1, 3, 2] }]);
  assert.deepEqual(teamStandings.map(({ player, team, played, wins, kills, points, rank }) => [player, team, played, wins, kills, points, rank]), [
    [1, 1, 1, 1, 5, 3, 1], [3, 1, 1, 1, 5, 3, 1], [0, 0, 1, 0, 3, 0, 2], [2, 0, 1, 0, 3, 0, 2],
  ]);
});

test("组队补位的击杀计入全队，轮换出生位时不重复计算队伍积分", () => {
  const plan = tankFixtures("team", 3, 33, 2);
  const results = tankStandings("team", 3, [
    { ...plan[0], winnerTeam: 0, kills: [1, 0, 0, 1] },
    { ...plan[1], winnerTeam: 1, kills: [1, 1, 1, 0] },
  ]);
  assert.deepEqual(results.map(({ player, played, points, kills, rank }) => [player, played, points, kills, rank]),
    [[1, 2, 3, 3, 1], [0, 2, 3, 2, 2], [2, 2, 3, 2, 2]]);
});
