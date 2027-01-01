import test from "node:test";
import assert from "node:assert/strict";
import { aggregateStats } from "../../resources/scripts/common/games/ra2/ra2_stats.js";

test("跨局按全局选手汇总战绩、队伍结果与个人经济统计", () => {
  const games = [
    { players: [0, 1, 2, 3], teams: [1, 1, 2, 2], winnerTeam: 1, ranks: [1, 1, 2, 2], stats: [
      { kills: 3, losses: 1, units: 4, structures: 2, income: 120 },
      { kills: 2, lossesUnits: 0, units: 1, structures: 3, income: 80 },
      { kills: 1, losses: 2, units: 2, structures: 1, income: 40 },
      { kills: 0, losses: 1, units: 0, structures: 0, income: 20 },
    ] },
    { players: [0, 1, 2, 3], teams: [2, 2, 1, 1], winnerTeam: 1, ranks: [2, 2, 1, 1], stats: [
      { kills: 5, losses: 2, units: 6, structures: 4, income: 130 },
      { kills: 1, losses: 1, units: 2, structures: 1, income: 70 },
      { kills: 3, losses: 0, units: 3, structures: 2, income: 50 },
      { kills: 2, losses: 2, units: 1, structures: 1, income: 30 },
    ] },
  ];
  assert.deepEqual(aggregateStats(games, 4), [
    { player: 0, played: 2, wins: 1, losses: 1, draws: 0, kills: 8, lossesUnits: 3, produced: 10, built: 6, income: 250 },
    { player: 1, played: 2, wins: 1, losses: 1, draws: 0, kills: 3, lossesUnits: 1, produced: 3, built: 4, income: 150 },
    { player: 2, played: 2, wins: 1, losses: 1, draws: 0, kills: 4, lossesUnits: 2, produced: 5, built: 3, income: 90 },
    { player: 3, played: 2, wins: 1, losses: 1, draws: 0, kills: 2, lossesUnits: 3, produced: 1, built: 1, income: 50 },
  ]);
});

test("队友各自累计数据，空位忽略，平局按队伍名次计算", () => {
  const game = { players: [0, 1, 2, -1], teams: [1, 1, 2, 2], winnerTeam: null, ranks: [1, 1, 1, 1], stats: [
    { kills: 1, losses: 2, units: 2, structures: 4, income: 10 },
    { kills: 3, losses: 0, units: 1, structures: 2, income: 20 },
    { kills: 4, losses: 1, units: 3, structures: 1, income: 30 },
    { kills: 99, losses: 99, units: 99, structures: 99, income: 99 },
  ] };
  const rows = aggregateStats([game], 3);
  assert.deepEqual(rows.map(({ wins, losses, draws, kills, lossesUnits }) => [wins, losses, draws, kills, lossesUnits]), [
    [0, 0, 1, 1, 2], [0, 0, 1, 3, 0], [0, 0, 1, 4, 1],
  ]);
  assert.deepEqual(rows.map(({ produced, built }) => [produced, built]), [[2, 4], [1, 2], [3, 1]]);
});

test("训练只计算参赛席，仍用对手所在队伍判断未决局", () => {
  const games = [null, 1, 2].map(winnerTeam => ({
    winnerTeam, players: [0, -1, -1, -1], teams: [1, 1, 2, 2], ranks: [1, 1, 1, 1],
    stats: [{ kills: 2 }, { kills: 9 }, {}, {}],
  }));
  const [row] = aggregateStats(games, 1);
  assert.deepEqual([row.wins, row.draws, row.losses, row.kills], [1, 1, 1, 6]);
});

test("旧局缺少建造或生产字段时对应汇总保持未知", () => {
  const games = [
    { players: [0, 1], teams: [1, 2], winnerTeam: 1, ranks: [1, 2], stats: [
      { kills: 2, losses: 1, income: 10 }, { kills: 1, losses: 2, produced: 3, income: 5 },
    ] },
    { players: [0, 1], teams: [2, 1], winnerTeam: 1, ranks: [2, 1], stats: [
      { kills: 1, losses: 0, units: 1, structures: 2, income: 20 }, { kills: 4, losses: 1, units: 2, structures: 1, income: 15 },
    ] },
  ];
  const rows = aggregateStats(games, 2);
  assert.deepEqual(rows.map(({ player, played, wins, losses, kills, lossesUnits, produced, built, income }) =>
    [player, played, wins, losses, kills, lossesUnits, produced, built, income]), [
    [0, 2, 1, 1, 3, 1, null, null, 30],
    [1, 2, 1, 1, 5, 3, null, null, 20],
  ]);
  assert.equal(aggregateStats([], 1)[0].produced, null);
  assert.equal(aggregateStats([], 1)[0].built, null);
});

test("拒绝与局内阵容不一致的统计输入", () => {
  assert.throws(() => aggregateStats([{}], 0), /必须等长/);
  assert.throws(() => aggregateStats([{ players: [1], teams: [1], ranks: [1], stats: [{}] }], 1), /下标无效/);
  assert.throws(() => aggregateStats([], -1), /非负整数/);
});
