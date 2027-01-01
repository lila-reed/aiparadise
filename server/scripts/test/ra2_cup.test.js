import test from "node:test";
import assert from "node:assert/strict";
import { cupGameNumber, cupLeague, cupPair, cupPodium, cupScore, cupStandings } from "../../resources/scripts/common/games/ra2/ra2_cup.js";

const battle = (stage, first, second, winner, seconds = 30) => ({ stage, teams: [first, second], winner, tick: seconds * 10, tickRate: 10, note: "extra fields are permitted" });
const allDraws = () => cupLeague(1).map(([first, second]) => battle("L1", first, second, null));

test("L1每队相遇一次，L2逐场交换上下侧", () => {
  const first = cupLeague(1);
  const second = cupLeague(2);
  assert.equal(first.length, 6);
  assert.equal(new Set(first.map(pair => [...pair].sort().join("-")).values()).size, 6);
  assert.deepEqual(second, first.map(([top, bottom]) => [bottom, top]));
  for (const round of [first, second]) {
    for (const team of [0, 1, 2, 3]) {
      assert.ok(round.some(pair => pair[0] === team) && round.some(pair => pair[1] === team));
      if (team < 3) {
        const aiPairs = round.filter(pair => !pair.includes(3) && pair.includes(team));
        assert.equal(aiPairs.filter(pair => pair[0] === team).length, 1);
      }
    }
  }
  assert.throws(() => cupLeague(0), RangeError);
});

test("战绩相同组只用组内交锋，再比较平均胜负用时差", () => {
  const games = [
    battle("L1", 0, 2, 0, 10), battle("L1", 0, 3, 3, 30),
    battle("L1", 1, 3, 1, 10), battle("L1", 1, 2, 2, 20),
  ];
  const rows = cupStandings(games, 7);
  const team0 = rows.find(row => row.team === 0);
  const team1 = rows.find(row => row.team === 1);
  assert.equal(team0.wins, 1);
  assert.equal(team0.losses, 1);
  assert.equal(team0.avgWin, 10);
  assert.equal(team0.avgLoss, 30);
  assert.equal(team0.difference, -20);
  assert.equal(team1.difference, -10);
  assert.ok(team0.rank < team1.rank);

  const headToHead = [
    battle("L1", 0, 1, 0), battle("L1", 0, 2, 2), battle("L1", 0, 3, 0),
    battle("L1", 1, 2, 2), battle("L1", 1, 3, 1), battle("L1", 2, 3, 3),
  ];
  const tied = cupStandings(headToHead, 19);
  assert.equal(tied.find(row => row.team === 0).wins, 2);
  assert.equal(tied.find(row => row.team === 2).wins, 2);
  assert.equal(tied.find(row => row.team === 0).h2hWins, 0);
  assert.equal(tied.find(row => row.team === 2).h2hWins, 1);
  assert.ok(tied.find(row => row.team === 2).rank < tied.find(row => row.team === 0).rank);
});

test("相同帧数差不会因换算为秒时的舍入误差改变排名", () => {
  const game = (a, b, tick) => ({ ...battle("L1", a, b, a), tick, tickRate: 15 });
  // 两队各一胜一负，均胜局比负局多一帧，彼此交手战绩相同。
  const games = [game(0, 2, 16), game(3, 0, 15), game(1, 2, 60000), game(3, 1, 59999)];
  const reference = [game(0, 2, 16), game(3, 0, 15), game(1, 2, 16), game(3, 1, 15)];
  for (let seed = 0; seed < 10; seed++) {
    assert.deepEqual(cupStandings(games, seed).map(row => row.team), cupStandings(reference, seed).map(row => row.team));
  }
});

test("缺少胜负均值时明确解释并按种子确定性抽签", () => {
  const games = allDraws();
  const first = cupStandings(games, 12);
  assert.deepEqual(first, cupStandings(games, 12));
  assert.ok(first.every(row => row.avgWin === null && row.avgLoss === null && row.difference === null));
  assert.ok(first.every(row => row.explanation.includes("缺少样本") && row.explanation.includes("抽签")));
  assert.notDeepEqual(first.map(row => row.team), cupStandings(games, 13).map(row => row.team));
});

test("BO5录像顺序与选边局号分开，连平后只增加重赛次数", () => {
  const games = [null, null, 0, 2, null, 0].map((winner, i) => ({ ...battle("G1", 0, 2, winner), index: i + 1 }));
  games.push({ ...battle("G2", 0, 2, 2), index: 1 });
  const turn = i => cupGameNumber("G1", i, games);
  assert.deepEqual(turn(2), { gameNumber: 1, rematch: 1 });
  assert.deepEqual(turn(3), { gameNumber: 1, rematch: 2 });
  assert.deepEqual(turn(4), { gameNumber: 2, rematch: 0 });
  assert.deepEqual(turn(6), { gameNumber: 3, rematch: 1 });
  assert.deepEqual(turn(7), { gameNumber: 4, rematch: 0 });
  assert.deepEqual(cupGameNumber("L2", 6, games), { gameNumber: 6, rematch: 0 });
});

test("BO5三胜即停，平局重赛保留选边方且不计胜局", () => {
  const games = allDraws();
  const teams = cupPair("G1", games, 5);
  games.push(battle("G1", teams[0], teams[1], null), battle("G1", teams[0], teams[1], teams[0]), battle("G1", teams[0], teams[1], null), battle("G1", teams[0], teams[1], teams[0]), battle("G1", teams[0], teams[1], teams[0]));
  const score = cupScore("G1", games, 5);
  assert.deepEqual(score, { teams, wins: [3, 0], draws: 2, winner: teams[0], loser: teams[1], picker: null });
  assert.throws(() => cupScore("G1", [...games, battle("G1", teams[0], teams[1], teams[1])], 5), /取得三胜/);
  assert.throws(() => cupScore("G1", [...allDraws(), battle("G1", teams[1], teams[0], teams[1])], 5), /顺序/);
});

test("G1/G2、G3和决赛按晋级结果排对阵并生成完整名次", () => {
  const games = allDraws();
  const g1 = cupPair("G1", games, 90);
  const g2 = cupPair("G2", games, 90);
  assert.deepEqual(g1, [cupStandings(games, 90)[2].team, cupStandings(games, 90)[3].team]);
  assert.deepEqual(g2, [cupStandings(games, 90)[0].team, cupStandings(games, 90)[1].team]);

  const addWin = (stage, teams, winner) => {
    for (let index = 0; index < 3; index++) games.push(battle(stage, teams[0], teams[1], winner, 20 + index));
  };
  addWin("G1", g1, g1[0]);
  addWin("G2", g2, g2[1]);
  const g3 = cupPair("G3", games, 90);
  assert.deepEqual(g3, [g1[0], g2[0]]);
  addWin("G3", g3, g3[1]);
  const final = cupPair("F", games, 90);
  assert.deepEqual(final, [g2[1], g3[1]]);
  addWin("F", final, final[1]);
  assert.deepEqual(cupPodium(games, 90), [final[1], final[0], g3[0], g1[1]]);
  assert.throws(() => cupPair("G3", allDraws(), 90), /必须决出胜负/);
  assert.throws(() => cupPodium(allDraws(), 90), /必须决出胜负/);
});

test("输入严格校验阶段、队伍、胜者、tick与tickRate", () => {
  assert.throws(() => cupStandings({}, 1), TypeError);
  assert.throws(() => cupStandings([battle("bad", 0, 1, 0)], 1), /阶段无效/);
  assert.throws(() => cupStandings([battle("L1", 0, 0, 0)], 1), /不能由同一队伍/);
  assert.throws(() => cupStandings([battle("L1", 0, 4, 0)], 1), /队伍编号/);
  assert.throws(() => cupStandings([battle("L1", 0, 1, 2)], 1), /获胜队伍/);
  assert.throws(() => cupStandings([{ ...battle("L1", 0, 1, 0), tick: -1 }], 1), /非负整数/);
  assert.throws(() => cupStandings([{ ...battle("L1", 0, 1, 0), tickRate: 0 }], 1), /正数/);
  assert.throws(() => cupStandings(allDraws(), -1), RangeError);
});
