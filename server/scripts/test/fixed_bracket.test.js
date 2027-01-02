import test from 'node:test';
import assert from 'node:assert/strict';
import { stagedSchedule, stagedStandings, stagedError } from '../../resources/scripts/common/games/shared/tournament_stages.js';

for (const system of ['single', 'double']) for (const count of system === 'single' ? [4, 8, 16] : [4, 8, 12, 16]) {
  test(system + ' 固定签表 ' + count + ' 队可按路线恢复', () => {
    const stage = { name: '淘汰', system, teamSize: 1, melee: false, groups: 1, rounds: 1,
      advance: 0, maps: ['A'], mods: [], roundRules: true, drawRules: true, fixedBracket: true, bestOf: 1 };
    assert.equal(stagedError([stage], count, 8, true), null);
    const games = [], winners = new Map(), losers = new Map();
    let routes;
    for (let guard = 0; guard < 100; guard++) {
      const fixture = stagedSchedule([stage], count, 123, games, 8, true);
      if (!fixture) break;
      if (games.length) {
        assert.equal(fixture.draw.seed, games[0].draw.seed);
        assert.equal(fixture.draw.routes, undefined);
      }
      routes ??= fixture.draw.routes;
      assert.ok(routes?.length);
      const route = routes.find(r => r.series === fixture.seriesIndex);
      assert.ok(route);
      const expected = route.slots.map(slot => slot.players?.[0] ?? (slot.winner ? winners.get(slot.winner) : losers.get(slot.loser)));
      assert.deepEqual([...fixture.players].sort((a,b) => a-b), expected.sort((a,b) => a-b));
      const winnerTeam = guard % 3 === 0 ? fixture.teams[1] : fixture.teams[0];
      winners.set(fixture.seriesIndex, fixture.players[fixture.teams.indexOf(winnerTeam)]);
      losers.set(fixture.seriesIndex, fixture.players[fixture.teams.findIndex(t => t !== winnerTeam)]);
      games.push({ ...fixture, winnerTeam, ranks: fixture.teams.map(t => t === winnerTeam ? 1 : 2), scores: [0, 0] });
    }
    assert.ok(games.length >= count - 1);
    assert.equal(stagedSchedule([stage], count, 123, games, 8, true), null);
    assert.equal(stagedStandings([stage], count, 123, games, 8, true)[0].rows.length, count);
  });
}
