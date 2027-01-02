import { settleArenaTimeout } from '../features/agent_lab/arena_game.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import snake from '../../lilanode/server/config/agents/games/snake01.json' with { type: 'json' };
import { arenaCapacity, ARENA_ENTRY, validateArena, type ArenaGame } from '../features/agent_lab/arena_field.js';
import { arenaStage, arenaStandings } from '../../resources/scripts/common/games/shared/arena.js';
import { mapSlots, stageRoundLimit } from '../../resources/scripts/common/games/shared/tournament_rounds.js';
import { stagedSchedule } from '../../resources/scripts/common/games/shared/tournament_stages.js';
import { TANK_ARENAS } from '../../resources/scripts/common/games/tank/tank_protocol.js';

/** 构造与比赛入口相同的配置，赛果仅用于验证签表。 */
function entry(game: ArenaGame, stages: object[], count = 8) {
  return ARENA_ENTRY.parse({ name: game, scoring: 'last', seed: 73, stages,
    seats: Array.from({ length: count }, (_, i) => ({ aiUserId: i + 1, runtime: 'mastra' })) });
}

function stage(game: ArenaGame, count: number) {
  return { ...arenaStage(count, game === 'tank' ? Object.keys(TANK_ARENAS).slice(0, 2) : ['board', 'wide'],
    game === 'snake01' ? snake[0].rules : {}), roundRules: true, drawRules: true };
}

/** 每局固定让首队获胜，同时核对从各检查点恢复后的下一场。 */
function play(stages: ReturnType<typeof entry>['stages'], count: number, game: ArenaGame) {
  const games: Array<Record<string, any>> = [];
  const capacity = arenaCapacity(game);
  for (;;) {
    const fixture = stagedSchedule(stages, count, 73, games as never, capacity, true);
    if (!fixture) break;
    assert.ok(games.length < 256);
    const teamIds = [...new Set(fixture.teams)];
    games.push({ ...fixture, winnerTeam: teamIds[0], ranks: fixture.teams.map(t => teamIds.indexOf(t) + 1),
      scores: fixture.teams.map(t => Number(t === teamIds[0])), stats: fixture.players.map(() => ({ kills: 1 })) });
  }
  return games;
}

for (const game of ['snake01', 'tank'] as const) {
  test(game + ' 排名晋级、随机组队系列赛与阶段预览可复现', () => {
    const first = { ...stage(game, 8), system: 'ranking', melee: true, rounds: 2, advance: 4,
      sampleTeams: 4, gamesPerRound: 2, balancedMaps: true };
    const second = { ...stage(game, 4), system: 'single', melee: false, teamSize: 2, rounds: 1,
      partnerMode: 'game', bestOf: 3, mapPlan: [game === 'tank' ? Object.keys(TANK_ARENAS)[0] : 'wide'],
      balancedMaps: true };
    const parsed = entry(game, [first, second]);
    assert.equal(validateArena(game, parsed), undefined);
    const games = play(parsed.stages, 8, game);
    assert.deepEqual(play(parsed.stages, 8, game), games);
    const capacity = arenaCapacity(game);
    for (const [index, { winnerTeam, ranks, scores, stats, ...fixture }] of games.entries()) {
      assert.deepEqual(stagedSchedule(parsed.stages, 8, 73, games.slice(0, index) as never, capacity, true), fixture);
    }
    const full = arenaStandings(parsed.stages, 8, 73, games, capacity, 'last');
    const qualified = full.tables[0].rows.filter((row: { qualified: boolean }) => row.qualified)
      .flatMap((row: { players: number[] }) => row.players);
    const later = games.filter(g => g.stageIndex === 1);
    assert.equal(qualified.length, 4);
    assert.ok(later.length >= 2);
    assert.ok(later.every(g => g.players.every((p: number) => qualified.includes(p))));
    assert.deepEqual(later[0].players, later[1].players);
    assert.equal(later[0].map, later[1].map);
    assert.equal(later[0].bestOf, 3);
    assert.ok(later[0].draw);
    const firstGames = games.filter(g => g.stageIndex === 0);
    const preview = arenaStandings(parsed.stages, 8, 73, firstGames, capacity, 'last', 0);
    assert.equal(preview.tables.length, 1);
    assert.deepEqual(preview.tables[0], full.tables[0]);
    assert.equal(preview.totals.reduce((sum: number, row: { played: number }) => sum + row.played, 0),
      firstGames.reduce((sum, g) => sum + g.players.length, 0));
    assert.equal(full.totals.length, 8);
  });

  test(game + ' 拒绝不合法地图、系列局数和抽签配置', () => {
    const base = stage(game, 8);
    const invalid = [
      [{ ...base, maps: ['unknown'] }],
      [{ ...base, system: 'single', melee: false, rounds: 1, bestOf: 2 }],
      [{ ...base, system: 'swiss', swissSeed: true }],
      [{ ...base, system: 'ranking', gamesPerRound: 0 }],
      [{ ...base, mapPlan: ['unknown'] }],
      [{ ...base, system: 'double', melee: false, rounds: 1, upperDivisor: 2 }],
    ];
    for (const stages of invalid) {
      const parsed = ARENA_ENTRY.safeParse({ ...entry(game, [base]), stages });
      assert.ok(!parsed.success || validateArena(game, parsed.data));
    }
  });

  test(game + ' 末阶段瑞士轮自动晋级一半，8 人不能选择 3 胜或累计积分', () => {
    const ranking = { ...stage(game, 8), rounds: 1, teamsPerGame: 4 };
    const swiss = { ...stage(game, 8), system: 'swiss', melee: false, rounds: 3 };
    const input = entry(game, [ranking, swiss]);
    assert.equal(validateArena(game, input), undefined);
    assert.equal(input.stages[1].swissWinsRequired, 2);
    assert.equal(input.stages[1].advance, 4);
    assert.match(validateArena(game, { ...input, scoring: 'sum' })!, /累计积分/);
    for (const rounds of [1, 2, 4, 5]) assert.ok(validateArena(game, entry(game, [ranking, { ...swiss, rounds }])));
    const games = play(input.stages, 8, game);
    const board = arenaStandings(input.stages, 8, 73, games as never, arenaCapacity(game), 'last');
    assert.deepEqual(board.totals.slice(0, 4).map(t => t.rank), [1, 1, 3, 3]);
  });

  test(game + ' 继承战绩和单败分档以晋级榜为准，同一系列对阵与地图一致', () => {
    const base = { ...stage(game, 8), rounds: 1, melee: false };
    const input = entry(game, [
      { ...base, system: 'groups', groups: 2 },
      { ...base, system: 'swiss', swissSeed: true, rounds: 2, swissBestOf: { '1-0': 5, '0-1': 1 }, advance: 4 },
      { ...base, system: 'single', opponentDivisor: 4 },
    ]);
    assert.equal(validateArena(game, input), undefined);
    assert.equal(mapSlots(input.stages[2], 4), 3);
    assert.equal(stageRoundLimit(input.stages[2], 4), 2);
    const games = play(input.stages, 8, game);
    const swiss = games.filter(g => g.stageIndex === 1);
    assert.deepEqual(new Set(swiss.map(g => g.swissRecord)), new Set(['1-0', '0-1', '1-1']));
    assert.ok(swiss.every(g => g.bestOf === (g.swissRecord === '1-0' ? 5 : g.swissRecord === '0-1' ? 1 : 3)));
    assert.equal(new Set(swiss.map(g => g.map)).size, 2);
    assert.ok([...Map.groupBy(swiss, g => g.round).values()].every(round => new Set(round.map(g => g.map)).size === 1));
    const bracket = games.filter(g => g.stageIndex === 2);
    const { ranking, tables } = bracket[0].draw;
    assert.ok(tables.some((table: { teams: number[][] }) => table.teams.flat().includes(ranking[0])
      && table.teams.flat().includes(ranking.at(-1))));
    assert.ok(bracket.every(g => g.bestOf === 5));
    for (const g of bracket.filter(g => g.gameInSeries === 1)) {
      const series = bracket.filter(other => other.seriesIndex === g.seriesIndex);
      assert.ok(series.every(other => other.map === g.map && other.players.join() === g.players.join()));
      assert.equal(series.length, 3);
    }
  });

  test(game + ' 双败从三分之一胜者组开始，开赛前拒绝不整分和无效档位', () => {
    const base = { ...stage(game, 8), rounds: 1, melee: false };
    const first = { ...base, system: 'league', advance: 6 };
    const last = { ...base, system: 'double', upperDivisor: 3, bestOf: 1 };
    const parsed = entry(game, [first, last]);
    assert.equal(validateArena(game, parsed), undefined);
    const draw = play(parsed.stages, 8, game).find(g => g.stageIndex === 1)!.draw;
    assert.deepEqual(draw.tables.find((pair: { bracket: string }) => pair.bracket === 'upper').teams.flat().sort(),
      draw.ranking.slice(0, 2).sort());
    for (const invalid of [
      [{ ...first, advance: 8 }, last],
      [first, { ...base, system: 'single' }],
      [{ ...base, system: 'single', advance: 6 }, last],
      [{ ...first, advance: 5 }, { ...base, system: 'league' }],
      [{ ...base, system: 'groups', groups: 3 }],
      [{ ...first, advance: 8 }, { ...base, system: 'swiss', swissSeed: true, teamSize: 2, partnerMode: 'preset',
        partners: [0, 4, 1, 5, 2, 6, 3, 7] }],
    ]) assert.ok(validateArena(game, entry(game, invalid)));
  });

  test(game + ' 支持最大队伍人数与预设队友', () => {
    const size = game === 'snake01' ? 4 : 3;
    const count = size * 2;
    const maps = game === 'snake01' ? ['board', 'compact', 'wide', 'large'] : Object.keys(TANK_ARENAS);
    const config = { ...stage(game, count), maps, system: 'league', melee: false, teamSize: size,
      rounds: 1, partnerMode: 'preset', partners: Array.from({ length: count }, (_, i) => i),
      intermission: { every: 1, minutes: 2 } };
    const parsed = entry(game, [config], count);
    assert.equal(validateArena(game, parsed), undefined);
    const games = play(parsed.stages, count, game);
    assert.ok(games.length > 0);
    assert.ok(games.every(g => g.players.length === count && g.teams.length === count));
    assert.ok(games.every(g => maps.includes(g.map)));
    const bad = { ...config, partners: Array(count).fill(0) };
    assert.ok(validateArena(game, entry(game, [bad], count)));
  });
}

test('超时按存活队总值判定，已淘汰队不因历史击杀翻盘', () => {
  const stats = [3, 4, 5, 0, 0, 0].map(length => ({ length, alive: Number(length > 0) }));
  const base = { stats, winnerTeam: null, tick: 10, scores: [0, 1, 2, 0, 3, 0], botFailures: {}, ranks: [1, 1, 1, 1, 3, 3] };
  const teams = [1, 1, 2, 2, 3, 3];
  for (const tank of [true, false]) {
    const remaining = structuredClone(base);
    settleArenaTimeout(remaining, teams, 'remaining', tank);
    assert.equal(remaining.winnerTeam, 1);
    assert.deepEqual(remaining.ranks, [1, 1, 2, 2, 3, 3]);
    const kills = structuredClone(base);
    settleArenaTimeout(kills, teams, 'destroyed', tank);
    assert.equal(kills.winnerTeam, 2);
    assert.deepEqual(kills.ranks, [2, 2, 1, 1, 3, 3]);
  }
});
