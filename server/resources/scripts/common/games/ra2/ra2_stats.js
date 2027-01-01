/**
 * 汇总多局比赛的个人战绩。局内 teams 和 winnerTeam 使用一基队号，
 * games[].players 使用零基全局选手下标，-1 表示不计入的空位。
 */
export function aggregateStats(games, count) {
  if (!Array.isArray(games)) throw new TypeError("比赛记录必须是数组。");
  if (!Number.isInteger(count) || count < 0) throw new RangeError("选手数必须是非负整数。");

  const rows = Array.from({ length: count }, (_, player) => ({
    player, played: 0, wins: 0, losses: 0, draws: 0, kills: 0, lossesUnits: 0,
    produced: 0, built: 0, income: 0, producedKnown: true, builtKnown: true,
  }));
  for (const game of games) {
    if (!game || !Array.isArray(game.players) || !Array.isArray(game.teams)
      || !Array.isArray(game.stats) || !Array.isArray(game.ranks)
      || game.players.length !== game.teams.length || game.players.length !== game.stats.length
      || game.players.length !== game.ranks.length) throw new TypeError("每局 players、teams、stats 和 ranks 必须等长。");

    const seats = [];
    for (let seat = 0; seat < game.players.length; seat++) {
      const player = game.players[seat];
      if (player === -1) continue;
      if (!Number.isInteger(player) || player < 0 || player >= count) throw new RangeError("局内全局选手下标无效。");
      const team = game.teams[seat], rank = game.ranks[seat], stat = game.stats[seat];
      if (!Number.isInteger(team) || team < 1 || !Number.isInteger(rank) || rank < 1 || !stat || typeof stat !== "object") {
        throw new TypeError("局内队伍、名次或统计数据无效。");
      }
      seats.push({ player, team, rank, stat });
    }
    // 训练赛只累计参赛者，未列入个人榜的陪练席仍参与判定胜负和平局。
    const ranksByTeam = new Map();
    game.teams.forEach((team, i) => ranksByTeam.set(team, Math.min(ranksByTeam.get(team) ?? Infinity, game.ranks[i])));
    for (const seat of seats) {
      const row = rows[seat.player];
      row.played++;
      const teamRank = ranksByTeam.get(seat.team);
      const rankCounts = [...ranksByTeam.values()].filter(rank => rank === teamRank).length;
      if (game.winnerTeam === seat.team) row.wins++;
      else if (game.winnerTeam != null) row.losses++;
      else if (ranksByTeam.size === 2 || rankCounts > 1) row.draws++;
      else if (teamRank === 1) row.wins++;
      else row.losses++;

      row.kills += finiteOrZero(seat.stat.kills);
      row.lossesUnits += finiteOrZero(seat.stat.lossesUnits ?? seat.stat.losses);
      row.income += finiteOrZero(seat.stat.income);
      if (Number.isFinite(seat.stat.units)) row.produced += seat.stat.units;
      else row.producedKnown = false;
      if (Number.isFinite(seat.stat.structures)) row.built += seat.stat.structures;
      else row.builtKnown = false;
    }
  }
  return rows.map(({ producedKnown, builtKnown, ...row }) => ({
    ...row,
    produced: row.played && producedKnown ? row.produced : null,
    built: row.played && builtKnown ? row.built : null,
  }));
}

function finiteOrZero(value) {
  return Number.isFinite(value) ? value : 0;
}
