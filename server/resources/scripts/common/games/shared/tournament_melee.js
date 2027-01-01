import { MAX_REPLAY_PLAYERS } from '../../match_protocol.js';

export const MAX_PLACEMENT_POINTS = 1000;

/** 默认每领先一队得一分。只按队伍数量制表，不按参赛席位数制表。 */
export function placementScale(count) {
  return Array.from({ length: count }, (_, i) => count - 1 - i);
}

/** 自定义积分必须覆盖全部名次，允许相邻名次同分。 */
export function placementError(points, count, maxSeats = MAX_REPLAY_PLAYERS) {
  if (points === undefined) return null;
  if (!Array.isArray(points) || count < 3 || count > maxSeats || points.length !== count) {
    return '名次积分表应按每局 ' + count + ' 队设置，每个名次填一项。';
  }
  if (points.some(n => !Number.isInteger(n) || n < 0 || n > MAX_PLACEMENT_POINTS)) {
    return '每个名次的积分须为 0 至 ' + MAX_PLACEMENT_POINTS + ' 的整数。';
  }
  if (points.some((n, i) => i > 0 && n > points[i - 1]) || points[0] === points.at(-1)) {
    return '后一个名次得分不能更高，首名得分须高于末名。';
  }
  return null;
}

/** 按局内队号合并席位。并列队伍取占用名次中的最低分，默认等同于严格领先的队数。 */
export function teamPlacements(game, points) {
  const { teams, ranks, winnerTeam, scores } = game;
  const rows = new Map();
  for (const [i, team] of teams.entries()) {
    const row = rows.get(team) ?? { team, rank: ranks[i], kills: 0 };
    row.rank = Math.min(row.rank, ranks[i]);
    row.kills += scores?.[i] ?? 0;
    rows.set(team, row);
  }
  const entries = [...rows.values()];
  for (const row of entries) {
    const won = row.team === winnerTeam;
    if (entries.length === 2) {
      if (winnerTeam != null) row.rank = won ? 1 : 2;
      row.outcome = winnerTeam == null ? 'draws' : won ? 'wins' : 'losses';
      row.points = winnerTeam == null ? 1 : won ? 3 : 0;
    } else {
      const behind = entries.filter(other => other.rank > row.rank).length;
      const tied = entries.some(other => other !== row && other.rank === row.rank);
      row.outcome = winnerTeam != null ? won ? 'wins' : 'losses'
        : tied ? 'draws' : row.rank === 1 ? 'wins' : 'losses';
      row.points = points ? points[entries.length - 1 - behind] : behind;
    }
  }
  return rows;
}

/** 计入一支完整队伍的单局战果。分局明细用于混战的晋级、计分复核和归档。 */
export function addTeamResult(row, placement, game, melee) {
  row.played++;
  row.score += placement.kills;
  row[placement.outcome]++;
  row.points += placement.points;
  if (melee) {
    (row.placements ??= []).push({
      index: game.index, round: game.round, rank: placement.rank, points: placement.points,
    });
  }
}
