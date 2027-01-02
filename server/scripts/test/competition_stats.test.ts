import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addArenaCompetition, addCupCompetition, addLegacyCompetition, collectCompetitionStats, competitionOutcome }
  from '../features/agent_lab/competition_stats.js';
import type { ArenaRecord } from '../features/agent_lab/arena_field.js';
import type { MatchRecord } from '../features/agent_lab/match_archive.js';
import type { CupRecord } from '../features/agent_lab/ra2_cup_field.js';
import { arenaStage } from '../../resources/scripts/common/games/shared/arena.js';
import { stagedSchedule } from '../../resources/scripts/common/games/shared/tournament_stages.js';

test('按队伍和并列名次判定胜平负', () => {
  assert.equal(competitionOutcome([1, 1, 2, 2], [1, 1, 2, 2], 1, 1), 'wins');
  assert.equal(competitionOutcome([1, 1, 2, 2], [1, 1, 1, 1], null, 3), 'draws');
  assert.equal(competitionOutcome([1, 2], [1, 2], null, 0), 'draws');
  assert.equal(competitionOutcome([1, 2, 3], [1, 2, 2], null, 1), 'draws');
  assert.equal(competitionOutcome([1, 2, 3], [1, 2, 3], 1, 2), 'losses');
  assert.equal(competitionOutcome([1], [], null, 0), null);
});

test('整届冠军按最终榜计算', () => {
  const stages = [arenaStage(2, ['A'])];
  const games: Array<Record<string, unknown>> = [];
  for (;;) {
    const fixture = stagedSchedule(stages, 2, 73, games as never, 8, true);
    if (!fixture) break;
    const team = fixture.teams[0];
    games.push({ ...fixture, winnerTeam: team, ranks: fixture.teams.map(t => t === team ? 1 : 2),
      scores: fixture.teams.map(t => Number(t === team)) });
  }
  const record = { id: 'finished', name: '完成', createdAt: '2027-01-01', status: 'finished', game: 'tank',
    entrants: [{ aiUserId: 10 }, { aiUserId: 20 }], stages, seed: 73, scoring: 'sum', games
  } as unknown as ArenaRecord;
  const stats = collectCompetitionStats();
  addArenaCompetition(stats, record, 10);
  addArenaCompetition(stats, record, 20);
  const result = stats.result();
  assert.equal(result.titles, 1);
  assert.deepEqual(result.history.map(h => h.rank).sort(), [1, 2]);
});

test('多阶段只计正式赛，改稿训练和自由对战不计入', () => {
  const stats = collectCompetitionStats();
  const record = {
    id: 'arena', name: '赛事', createdAt: '2027-01-01', status: 'paused',
    game: 'tank', entrants: [{ aiUserId: 10 }, { aiUserId: 20 }, { aiUserId: 30 }],
    stages: [{ system: 'league' }, { system: 'single' }],
    games: [
      { players: [0, 1], teams: [1, 2], ranks: [1, 2], winnerTeam: 1, stageIndex: 0, map: 'A' },
      { players: [0, 2], teams: [1, 2], ranks: [1, 1], winnerTeam: null, stageIndex: 1, map: 'B' },
      { players: [1, 2], teams: [1, 2], ranks: [1, 2], winnerTeam: 1, stageIndex: 1, map: 'B' },
    ],
    runs: [{ tests: [{ players: [0, 1], winnerTeam: 1 }] }],
    exhibitions: [{ players: [0, 1], winnerTeam: 1 }],
  } as unknown as ArenaRecord;
  addArenaCompetition(stats, record, 10);
  addArenaCompetition(stats, record, 999);
  const result = stats.result();
  assert.deepEqual([result.entries, result.titles, result.games, result.wins, result.draws, result.losses], [1, 0, 2, 1, 1, 0]);
  assert.equal(result.history[0].rank, null);
  assert.equal(result.maps.length, 2);
  assert.equal(result.formats.length, 2);
});

test('旧蛇单场与坦克队赛按本人席位结算', () => {
  const stats = collectCompetitionStats();
  const record = { id: 'legacy', createdAt: '2027-01-01', rules: { arena: 'A', format: 'team' },
    players: [{ id: 10, input: { id: 'a' } }, { id: 20, input: { id: 'b' } }] } as unknown as MatchRecord;
  addLegacyCompetition(stats, record, { winner: 'a', truncated: false }, 10, 'snake01', '蛇赛');
  addLegacyCompetition(stats, record, {
    games: [{ players: [1, 0, -1, -1], teams: [0, 1, 0, 1], winnerTeam: 0 }],
    standings: [{ player: 0, rank: 2 }, { player: 1, rank: 1 }],
  }, 10, 'tank');
  const result = stats.result();
  assert.deepEqual([result.entries, result.titles, result.games, result.wins, result.losses], [2, 1, 2, 1, 1]);
});

test('红警多阶段晋级不是冠军，淘汰者保留最后阶段名次', () => {
  const stats = collectCompetitionStats();
  const record = { id: 'ra', createdAt: '2027-01-01', rules: { series: 'stages', stages: [{ system: 'league' }, { system: 'single' }] },
    players: [10, 20, 30].map(id => ({ id, input: { id: String(id) } })) } as unknown as MatchRecord;
  const summary = { games: [
    { players: [0, 1], teams: [1, 2], ranks: [1, 2], winnerTeam: 1, map: 'A', stageIndex: 0 },
    { players: [0, 2], teams: [1, 2], ranks: [2, 1], winnerTeam: 2, map: 'B', stageIndex: 1 },
  ], stages: [
    { rows: [{ players: [0], rank: 1 }, { players: [2], rank: 2 }, { players: [1], rank: 3 }] },
    { rows: [{ players: [2], rank: 1 }, { players: [0], rank: 2 }] },
  ] };
  addLegacyCompetition(stats, record, summary, 10, 'ra2');
  assert.deepEqual([stats.result().titles, stats.result().history[0].rank], [0, 2]);
  const eliminated = collectCompetitionStats();
  addLegacyCompetition(eliminated, record, summary, 20, 'ra2');
  assert.equal(eliminated.result().history[0].rank, 3);
  const partial = collectCompetitionStats();
  addLegacyCompetition(partial, record, { ...summary, incomplete: true }, 30, 'ra2');
  assert.equal(partial.result().titles, 0);
});

test('末阶段瑞士轮晋级不能计为冠军，地图和阶段显示名称', () => {
  const stats = collectCompetitionStats();
  const record = { id: 'swiss', createdAt: '2027-01-02', rules: { series: 'stages',
    stages: [{ system: 'swiss', swissWinsRequired: 2, name: '资格轮' }] },
    players: [10, 20].map(id => ({ id, input: { id: String(id) } })) } as unknown as MatchRecord;
  addLegacyCompetition(stats, record, {
    games: [{ players: [0, 1], teams: [1, 2], ranks: [1, 2], winnerTeam: 1, map: 'xmp08t2', title: '测试地图' }],
    standings: [{ player: 0, rank: 1 }],
    stages: [{ rows: [{ players: [0], rank: 1, qualified: true }, { players: [1], rank: 1, qualified: true }] }],
  }, 10, 'ra2');
  const result = stats.result();
  assert.equal(result.titles, 0);
  assert.equal(result.history[0].name, '瑞士轮赛 · 2027-01-02');
  assert.deepEqual(result.history[0].stages, [{ name: '资格轮', format: '瑞士轮赛', rank: 1 }]);
  assert.equal(result.maps[0].name, '测试地图');
});

test('旧蛇平局和坦克单场平局不产生冠军', () => {
  const stats = collectCompetitionStats();
  const record = { id: 'draw', createdAt: '2027-01-02', rules: { format: 'duel', arena: 'depot' },
    players: [10, 20].map(id => ({ id, input: { id: String(id) } })) } as unknown as MatchRecord;
  addLegacyCompetition(stats, record, { winner: null, truncated: true }, 10, 'snake01');
  addLegacyCompetition(stats, record, { games: [{ players: [0, 1], teams: [0, 1], winnerTeam: null }],
    standings: [{ player: 0, rank: 1 }, { player: 1, rank: 1 }] }, 10, 'tank');
  const result = stats.result();
  assert.deepEqual([result.titles, result.draws], [0, 2]);
  assert.ok(result.maps.some(m => m.name === '边境仓库'));
});

test('杯赛按队记正式局，忽略个人练习和未参赛局', () => {
  const stats = collectCompetitionStats();
  const record = { id: 'cup', createdAt: '2027-01-01', status: 'paused',
    entrants: [{ aiUserId: 10 }, { aiUserId: 20 }, { aiUserId: 30 }],
    games: [{ teams: [0, 1], winner: 0, map: 'A' }, { teams: [0, 2], winner: null, map: 'A' },
      { teams: [1, 2], winner: 1, map: 'B' }],
    runs: [{ tests: [{ result: 'win' }] }],
  } as unknown as CupRecord;
  addCupCompetition(stats, record, 10, '杯赛');
  const result = stats.result();
  assert.deepEqual([result.entries, result.titles, result.games, result.wins, result.draws], [1, 0, 2, 1, 1]);
  assert.equal(result.history[0].name, '杯赛');
});

test('红警同一账号按参赛队累计，同队两席仅计一次，整届保留最好名次', () => {
  const stats = collectCompetitionStats();
  const record = { id: 'team', createdAt: '2027-01-03', rules: { series: 'league' },
    players: [10, 10, 10, 20].map(id => ({ id })) } as unknown as MatchRecord;
  addLegacyCompetition(stats, record, {
    games: [{ players: [0, 1, 2, 3], teams: [1, 1, 2, 2], ranks: [2, 2, 1, 1], winnerTeam: 2, map: 'A' }],
    standings: [{ player: 0, team: 1, rank: 2 }, { player: 1, team: 1, rank: 2 },
      { player: 2, team: 2, rank: 1 }, { player: 3, team: 2, rank: 1 }],
  }, 10, 'ra2');
  const result = stats.result();
  assert.deepEqual([result.entries, result.titles, result.games, result.wins, result.losses], [1, 1, 2, 1, 1]);
});
