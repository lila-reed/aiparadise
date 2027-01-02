import test from "node:test";
import assert from "node:assert/strict";
import { stagedError, stagedGameCount, stagedSchedule, stagedStandings } from "../../resources/scripts/common/games/ra2/ra2_stages.js";

const stage = (system, extra = {}) => ({ name: system, system, teamSize: 1, melee: false, rounds: 1, groups: 2, advance: 0, maps: ["map-a", "map-b"], mods: [], ...extra });
const fixtureTeams = fixture => [...new Set(fixture.teams)];
const settle = (fixture, winner = 1, { ranks, scores } = {}) => ({
  ...fixture,
  winnerTeam: winner,
  ranks: ranks || fixture.teams.map(team => team === winner ? 1 : 2),
  scores: scores || fixture.players.map((_, i) => i + 1),
});
function play(stages, count, settleFixture = fixture => settle(fixture), seed = 77) {
  const results = [];
  for (let guard = 0; guard < 256; guard++) {
    const fixture = stagedSchedule(stages, count, seed, results);
    if (!fixture) return results;
    results.push(settleFixture(fixture, results));
  }
  throw new Error("schedule did not terminate within 256 fixtures");
}

test("validates seat limits, whole-team advancement, minimum teams, group sizes, and game upper bound", () => {
  assert.equal(stagedError([stage("league", { melee: true })], 5), null);
  assert.match(stagedError([stage("swiss")], 17), /报名人数/);
  assert.match(stagedError(Array(13).fill(stage("league")), 2), /阶段/);
  assert.match(stagedError([stage("swiss", { melee: true })], 6), /混战/);
  assert.match(stagedError([stage("league", { melee: true })], 9), /席位/);
  assert.match(stagedError([stage("league", { teamSize: 2 })], 2), /至少两支|至少2支|队伍/);
  assert.match(stagedError([stage("groups", { groups: 4 })], 4), /小组|组数|单队|每组至少两队/);
  assert.match(stagedError([stage("league", { advance: 5 }), stage("league", { teamSize: 2 })], 4), /晋级|整组|队伍人数/);
  assert.match(stagedError([stage("league", { advance: 5 })], 4), /晋级|人数/);
  assert.throws(() => stagedSchedule([stage("league", { rounds: 4 })], 12, 1, []), /256/);
  assert.ok(stagedGameCount([stage("league", { rounds: 2 })], 8) <= 256);
});

test("all five systems finish with globally continuous fixture indices", () => {
  const stages = [
    stage("league", { rounds: 1 }),
    stage("groups", { groups: 2 }),
    stage("swiss", { rounds: 2 }),
    stage("single", { system: "single" }),
    stage("double", { system: "double" }),
  ];
  assert.ok(stagedGameCount(stages, 8) <= 256);
  const results = play(stages, 8);
  assert.ok(results.length > 0);
  assert.deepEqual(results.map(row => row.stageIndex), results.map((_, i) => {
    let remaining = i;
    for (let stageIndex = 0; stageIndex < stages.length; stageIndex++) {
      const count = results.filter(r => r.stageIndex === stageIndex).length;
      if (remaining < count) return stageIndex;
      remaining -= count;
    }
    return -1;
  }));
  assert.deepEqual(results.map(row => row.index), Array.from({ length: results.length }, (_, i) => i));
  for (const fixture of results) {
    const resumed = stagedSchedule(stages, 8, 77, results.slice(0, results.indexOf(fixture)));
    const { winnerTeam, ranks, scores, ...identity } = fixture;
    assert.deepEqual(resumed, identity);
  }
  assert.equal(stagedSchedule(stages, 8, 77, results), null);
});

test("group winners qualify ahead of every group runner-up", () => {
  const stages = [stage("groups", { groups: 2, advance: 2 }), stage("league")];
  const results = play(stages, 6, fixture => {
    // Contiguous groups are [0, 2, 4] and [1, 3, 5]. The first team in each group wins each match.
    const firstTeamPlayer = fixture.players[fixture.teams.indexOf(1)];
    const firstTeam = fixtureTeams(fixture).find(team => fixture.players[fixture.teams.indexOf(team)] === firstTeamPlayer);
    return settle(fixture, firstTeam);
  });
  const nextStage = results.find(row => row.stageIndex === 1);
  assert.ok(nextStage);
  assert.deepEqual(nextStage.players, [0, 1]);
  assert.equal(stagedStandings(stages, 6, 77, results)[0].rows.filter(row => row.qualified).length, 2);
});

test("Swiss odd field gives each player at most one game per round, awards one three-point bye, and avoids repeats and repeat byes", () => {
  const stages = [stage("swiss", { rounds: 4 })];
  const results = play(stages, 5, fixture => settle(fixture, 1));
  assert.equal(results.length, 8);
  const pairs = new Set();
  const byeCounts = new Map(Array.from({ length: 5 }, (_, player) => [player, 0]));
  for (let round = 1; round <= 4; round++) {
    const games = results.filter(row => row.round === round);
    const appearances = new Map();
    for (const game of games) {
      const ids = fixtureTeams(game).map(local => game.players[game.teams.indexOf(local)]);
      assert.equal(ids.length, 2);
      const key = ids.slice().sort((a, b) => a - b).join(":");
      assert.ok(!pairs.has(key), `repeat pairing ${key}`);
      pairs.add(key);
      for (const player of ids) appearances.set(player, (appearances.get(player) || 0) + 1);
    }
    assert.ok([...appearances.values()].every(n => n <= 1));
    assert.equal(5 - appearances.size, 1, "exactly one bye in each odd-player round");
    const bye = [...byeCounts.keys()].find(player => !appearances.has(player));
    assert.equal(byeCounts.get(bye), 0, "the same player must not receive another bye");
    byeCounts.set(bye, byeCounts.get(bye) + 1);
  }
  assert.equal([...byeCounts.values()].filter(n => n === 1).length, 4);
  const standings = stagedStandings(stages, 5, 77, results)[0].rows;
  for (const row of standings) {
    const wins = results.filter(result => result.winnerTeam === result.teams.find((team, seat) => result.players[seat] === row.players[0])).length;
    assert.equal(row.points, wins * 3 + byeCounts.get(row.players[0]) * 3);
  }
});

test("single elimination uses match winners instead of score totals to determine its champion", () => {
  const stages = [stage("single", { system: "single" })];
  const results = play(stages, 5, fixture => {
    const winner = 1;
    const scores = fixture.players.map((_, i) => i === 0 ? 0 : 1000 + i);
    return settle(fixture, winner, { scores });
  });
  assert.equal(results.length, 4);
  const standings = stagedStandings(stages, 5, 77, results)[0].rows;
  const finalists = results.at(-1);
  const winnerPlayer = finalists.players[finalists.teams.indexOf(finalists.winnerTeam)];
  assert.equal(standings.filter(row => row.rank === 1).length, 1);
  assert.equal(standings.find(row => row.rank === 1).players[0], winnerPlayer);
});

test("double elimination has one champion, gives a reset when the undefeated finalist loses, and eliminates every other team at two losses", () => {
  const stages = [stage("double", { system: "double" })];
  let resetTriggered = false;
  let resetPair = null;
  const results = play(stages, 4, (fixture, prior) => {
    const losses = new Map(Array.from({ length: 4 }, (_, id) => [id, 0]));
    for (const result of prior) {
      const teams = fixtureTeams(result);
      const winnerPlayer = result.players[result.teams.indexOf(result.winnerTeam)];
      const winnerId = Math.floor(winnerPlayer);
      const winnerLocal = teams.find(team => result.players[result.teams.indexOf(team)] === winnerPlayer);
      const loserId = Math.floor(result.players[result.teams.findIndex(team => team !== winnerLocal)]);
      losses.set(loserId, losses.get(loserId) + 1);
      assert.ok(Number.isFinite(winnerId));
    }
    const globalIds = fixtureTeams(fixture).map(local => fixture.players[fixture.teams.indexOf(local)]);
    let winner = 1;
    const currentLosses = globalIds.map(id => losses.get(id));
    if (!resetTriggered && currentLosses.includes(0) && currentLosses.includes(1)) {
      // The one-loss finalist beats the undefeated finalist, forcing the bracket reset.
      winner = currentLosses[0] === 1 ? 1 : 2;
      resetTriggered = true;
      resetPair = globalIds.slice().sort((a, b) => a - b).join(":");
    } else if (resetTriggered && resetPair === globalIds.slice().sort((a, b) => a - b).join(":")) {
      winner = currentLosses[0] === 0 ? 1 : currentLosses[1] === 0 ? 2 : 1;
    }
    return settle(fixture, winner);
  });
  assert.ok(resetTriggered, "test path must make the undefeated finalist lose");
  assert.ok(results.some((row, index) => index > 0 && fixtureTeams(row).map(local => row.players[row.teams.indexOf(local)]).sort((a, b) => a - b).join(":") === resetPair), "reset must append a rematch");
  const losses = new Map(Array.from({ length: 4 }, (_, id) => [id, 0]));
  for (const result of results) {
    const ids = fixtureTeams(result);
    const loserLocal = ids.find(local => local !== result.winnerTeam);
    const loserPlayer = result.players[result.teams.indexOf(loserLocal)];
    losses.set(loserPlayer, losses.get(loserPlayer) + 1);
  }
  const standings = stagedStandings(stages, 4, 77, results)[0].rows;
  assert.equal(standings.filter(row => row.rank === 1).length, 1);
  const champion = standings.find(row => row.rank === 1).players[0];
  for (let player = 0; player < 4; player++) if (player !== champion) assert.equal(losses.get(player), 2);
});

test("league and team-size stages preserve grouped player seats and deterministic resumption", () => {
  const stages = [stage("groups", { melee: true, groups: 2, advance: 4 }), stage("league", { teamSize: 2, advance: 0 })];
  const first = stagedSchedule(stages, 8, 77, []);
  assert.deepEqual(stagedSchedule(stages, 8, 77, []), first);
  const results = play(stages, 8);
  const secondStageFixture = results.find(result => result.stageIndex === 1);
  assert.ok(secondStageFixture);
  assert.equal(secondStageFixture.stageIndex, 1);
  assert.deepEqual(secondStageFixture.teams, [1, 1, 2, 2]);
  assert.deepEqual(stagedSchedule(stages, 8, 77, results), null);
});

test("odd-team single elimination is reproducible and finishes", () => {
  const stages = [stage("single", { system: "single" })];
  const first = play(stages, 7);
  const second = play(stages, 7);
  assert.deepEqual(first, second);
  assert.equal(first.length, 6);
  assert.equal(stagedSchedule(stages, 7, 77, first), null);
});

test('没有晋级门槛的旧瑞士轮仍按原轮数和末阶段冠军规则复盘', () => {
  const stages = [stage('swiss', { rounds: 4, roundRules: true, drawRules: true })];
  const games = play(stages, 8);
  assert.equal(games.at(-1).round, 4);
  assert.ok(games.some(g => g.swissRecord.includes(' / ')));
  const [table] = stagedStandings(stages, 8, 77, games);
  assert.equal(table.rows.filter(r => r.qualified).length, 1);
  assert.deepEqual(table.rows.map(r => r.rank), [1, 2, 3, 4, 5, 6, 7, 8]);
});
