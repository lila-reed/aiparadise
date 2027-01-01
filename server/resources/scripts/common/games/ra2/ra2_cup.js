const TEAMS = Object.freeze([0, 1, 2, 3]);
const STAGES = new Set(["L1", "L2", "G1", "G2", "G3", "F"]);
// 每轮每队都在上下边出场。前三队相互交锋时各在上、下边一次。
const LEAGUE_PAIRS = Object.freeze([[0, 1], [2, 3], [2, 0], [3, 1], [0, 3], [1, 2]]);
// 六场用时换算成秒后，忽略远小于一帧的浮点舍入误差。
const TIME_EPSILON = 1e-9;

/** 校验队伍编号和比赛阶段，错误输入统一抛出 TypeError。 */
function validateTeam(team) {
  if (!Number.isInteger(team) || !TEAMS.includes(team)) throw new TypeError("队伍编号必须是0至3的整数。");
}

/** 校验比赛数组及每条战报的字段。额外属性会保留但不参与规则计算。 */
function validateGames(games) {
  if (!Array.isArray(games)) throw new TypeError("战报必须是数组。");
  for (const game of games) {
    if (!game || typeof game !== "object" || !STAGES.has(game.stage)) throw new TypeError("战报阶段无效。");
    if (!Array.isArray(game.teams) || game.teams.length !== 2) throw new TypeError("每条战报必须包含两支队伍。");
    validateTeam(game.teams[0]);
    validateTeam(game.teams[1]);
    if (game.teams[0] === game.teams[1]) throw new TypeError("同一场比赛不能由同一队伍对阵自己。");
    if (game.winner !== null && !game.teams.includes(game.winner)) throw new TypeError("获胜队伍必须是本场参赛队伍或null。");
    if (!Number.isInteger(game.tick) || game.tick < 0) throw new TypeError("比赛用时tick必须是非负整数。");
    if (!Number.isFinite(game.tickRate) || game.tickRate <= 0) throw new TypeError("tickRate必须是正数。");
  }
}

/** 校验随机种子。数字种子限制在无符号32位范围。 */
function validateSeed(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError("种子必须是uint32整数。");
}

/** 将种子与队伍编号混合，提供跨运行稳定的抽签顺序。 */
function drawKey(seed, team) {
  let value = (seed ^ Math.imul(team + 1, 0x9e3779b1)) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d) >>> 0;
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

/** 取两队比赛时的另一方编号。 */
function opponentOf(game, team) {
  return game.teams[0] === team ? game.teams[1] : game.teams[0];
}

/** 生成L1固定赛程，L2逐场交换上下侧，仍保持每对队伍相遇一次。 */
export function cupLeague(round) {
  if (round !== 1 && round !== 2) throw new RangeError("联赛轮次只能是1或2。");
  return LEAGUE_PAIRS.map(([top, bottom]) => round === 1 ? [top, bottom] : [bottom, top]);
}

/** 汇总联赛战绩、组内交锋和胜负用时差，并以种子抽签完成全平排序。 */
export function cupStandings(games, seed) {
  validateGames(games);
  validateSeed(seed);
  const leagueGames = games.filter(game => game.stage === "L1" || game.stage === "L2");
  const rows = TEAMS.map(team => ({ team, rank: 0, wins: 0, losses: 0, draws: 0, h2hWins: 0, h2hLosses: 0, avgWin: null, avgLoss: null, difference: null, explanation: "" }));
  const byTeam = new Map(rows.map(row => [row.team, row]));
  const winTimes = new Map(TEAMS.map(team => [team, []]));
  const lossTimes = new Map(TEAMS.map(team => [team, []]));
  for (const game of leagueGames) {
    const seconds = game.tick / game.tickRate;
    if (game.winner === null) {
      for (const team of game.teams) byTeam.get(team).draws++;
      continue;
    }
    const loser = opponentOf(game, game.winner);
    byTeam.get(game.winner).wins++;
    byTeam.get(loser).losses++;
    winTimes.get(game.winner).push(seconds);
    lossTimes.get(loser).push(seconds);
  }
  for (const row of rows) {
    const wins = winTimes.get(row.team);
    const losses = lossTimes.get(row.team);
    if (wins.length) row.avgWin = wins.reduce((sum, value) => sum + value, 0) / wins.length;
    if (losses.length) row.avgLoss = losses.reduce((sum, value) => sum + value, 0) / losses.length;
    if (row.avgWin !== null && row.avgLoss !== null) row.difference = row.avgWin - row.avgLoss;
  }

  const overallKey = row => `${row.wins}/${row.losses}`;
  const tiedGroups = new Map();
  for (const row of rows) {
    const key = overallKey(row);
    if (!tiedGroups.has(key)) tiedGroups.set(key, []);
    tiedGroups.get(key).push(row);
  }
  for (const group of tiedGroups.values()) {
    if (group.length < 2) continue;
    const members = new Set(group.map(row => row.team));
    for (const row of group) {
      for (const game of leagueGames) {
        if (!game.teams.includes(row.team) || !members.has(opponentOf(game, row.team))) continue;
        if (game.winner === row.team) row.h2hWins++;
        else if (game.winner !== null) row.h2hLosses++;
      }
    }
  }

  const comparedGroups = new Map();
  for (const row of rows) {
    const key = `${row.wins}/${row.losses}/${row.h2hWins}/${row.h2hLosses}`;
    if (!comparedGroups.has(key)) comparedGroups.set(key, []);
    comparedGroups.get(key).push(row);
  }
  for (const group of comparedGroups.values()) {
    if (group.length < 2) continue;
    for (const row of group) {
      if (row.difference === null) row.explanation = "平均胜利或失利用时缺少样本，无法按用时差比较。";
      else row.explanation = "战绩和组内交锋仍相同，先比较平均胜利用时减平均失利用时。";
    }
  }
  rows.sort((a, b) => {
    if (a.wins !== b.wins) return b.wins - a.wins;
    if (a.losses !== b.losses) return a.losses - b.losses;
    if (a.h2hWins !== b.h2hWins) return b.h2hWins - a.h2hWins;
    if (a.h2hLosses !== b.h2hLosses) return a.h2hLosses - b.h2hLosses;
    if (a.difference !== null && b.difference !== null && Math.abs(a.difference - b.difference) > TIME_EPSILON) return a.difference - b.difference;
    return drawKey(seed, a.team) - drawKey(seed, b.team) || a.team - b.team;
  });
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    row.rank = index + 1;
    const previous = rows[index - 1];
    if (row.explanation) row.explanation += " 未能完全区分时按比赛种子确定性抽签。";
    else if (previous && row.wins === previous.wins && row.losses === previous.losses) {
      row.explanation = "依次按组内交锋、平均胜负用时差和种子确定性抽签排名。";
    } else row.explanation = "按胜场降序、败场升序排名。";
  }
  return rows;
}

/** 校验阶段名称并返回两队初始对阵或已完成上阶段的晋级对阵。 */
function expectedPair(stage, games, seed) {
  if (!["G1", "G2", "G3", "F"].includes(stage)) throw new RangeError("淘汰赛阶段只能是G1、G2、G3或F。");
  if (stage === "G1" || stage === "G2") {
    const standings = cupStandings(games, seed);
    return stage === "G1" ? [standings[2].team, standings[3].team] : [standings[0].team, standings[1].team];
  }
  if (stage === "G3") {
    const first = cupScore("G1", games, seed);
    const second = cupScore("G2", games, seed);
    if (first.winner === null || second.loser === null) throw new RangeError("G1和G2必须决出胜负后才能安排G3。");
    return [first.winner, second.loser];
  }
  const second = cupScore("G2", games, seed);
  const third = cupScore("G3", games, seed);
  if (second.winner === null || third.winner === null) throw new RangeError("G2和G3必须决出胜负后才能安排决赛。");
  return [second.winner, third.winner];
}

/** 返回指定淘汰阶段的前后对阵队伍。 */
export function cupPair(stage, games, seed) {
  validateGames(games);
  validateSeed(seed);
  return expectedPair(stage, games, seed);
}

/** index 是阶段内的录像顺序。淘汰赛只有决出胜负才递增局号，连续平局保留原选边。 */
export function cupGameNumber(stage, index, games) {
  if (!STAGES.has(stage) || !Number.isSafeInteger(index) || index < 1) throw new RangeError("比赛阶段或录像序号无效。");
  if (stage === "L1" || stage === "L2") return { gameNumber: index, rematch: 0 };
  let gameNumber = 1;
  let lastDecided = 0;
  for (const game of games) {
    if (game.stage === stage && game.index < index && game.winner !== null) {
      gameNumber++;
      lastDecided = Math.max(lastDecided, game.index);
    }
  }
  return { gameNumber, rematch: index - lastDecided - 1 };
}

/** 计算指定阶段的BO5胜负、平局和下一局选边权。 */
export function cupScore(stage, games, seed) {
  validateGames(games);
  validateSeed(seed);
  const teams = expectedPair(stage, games, seed);
  const stageGames = games.filter(game => game.stage === stage);
  let wins = [0, 0];
  let draws = 0;
  let pickerIndex = 0;
  let winner = null;
  let loser = null;
  for (const game of stageGames) {
    if (game.teams[0] !== teams[0] || game.teams[1] !== teams[1]) throw new TypeError(`${stage}战报队伍顺序必须与阶段对阵一致。`);
    if (winner !== null) throw new TypeError(`${stage}已取得三胜，不能再追加比赛。`);
    if (game.winner === null) {
      draws++;
      continue;
    }
    const index = game.winner === teams[0] ? 0 : 1;
    wins[index]++;
    pickerIndex = 1 - pickerIndex;
    if (wins[index] === 3) {
      winner = teams[index];
      loser = teams[1 - index];
    }
  }
  return { teams, wins, draws, winner, loser, picker: winner === null ? teams[pickerIndex] : null };
}

/** 返回决赛结束后的冠军、亚军、G3败者和G1败者。 */
export function cupPodium(games, seed) {
  validateGames(games);
  validateSeed(seed);
  const final = cupScore("F", games, seed);
  if (final.winner === null) throw new RangeError("决赛BO5尚未决出胜者。");
  const thirdPlace = cupScore("G3", games, seed);
  const fourthPlace = cupScore("G1", games, seed);
  if (thirdPlace.winner === null || fourthPlace.winner === null) throw new RangeError("G1或G3尚未决出胜者，无法生成完整名次。");
  return [final.winner, final.loser, thirdPlace.loser, fourthPlace.loser];
}
