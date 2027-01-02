import { individualScore } from './tournament_rounds.js';
import { MAX_TOURNAMENT_PLAYERS } from '../../match_protocol.js';
import { stagedError, stagedStandings } from './tournament_stages.js';

/** 两种离线比赛使用相同的入口、预算范围和赛制。单局席位上限由游戏传入。 */
export const ARENA_ROUTE = 'arenas';
export const ARENA_LIMITS = Object.freeze({ maxTraining: 256, minMinutes: 1, maxMinutes: 120, minutes: 20, maxStages: 12, maxPlayers: MAX_TOURNAMENT_PLAYERS });

/** 每阶段独立编程，默认一圈轮遍所有出生位。 */
export function arenaStage(count, maps, rules = {}) {
  return {
    system: count < 3 ? 'league' : 'ranking', melee: count >= 3, teamSize: 1, groups: 1,
    rounds: count < 3 ? 2 : count, advance: 0, maps: [...maps], rules: { ...rules },
    mods: [], rotateSeats: true, rotateMaps: true, minutes: ARENA_LIMITS.minutes,
  };
}

/** 混合赛制以末轮决出名次。全员参加的个人积分赛可以合计所有阶段。 */
export function arenaError(stages, count, maxSeats, scoring) {
  if (scoring !== 'last' && scoring !== 'sum') return '未知的整届比赛排名方式。';
  const issue = stagedError(stages, count, maxSeats, true);
  if (issue) return issue;
  if (scoring === 'sum' && stages.some(s => s.teamSize !== 1 && !individualScore(s) || s.advance && s.advance !== count && !(s.roundRules && s === stages.at(-1) && s.advance === 1) ||
      !['league', 'ranking', 'swiss'].includes(s.system))) {
    return '累计积分要求全员参加各阶段个人联赛或混战排名积分赛。瑞士轮、团队积分或淘汰时请选择末阶段定名次。';
  }
  return null;
}

/** 合计正式场次的个人数据。按轮查阅时传入这一轮的赛果，不把训练和自由对战混入总榜。 */
export function arenaStandings(stages, count, seed, games, maxSeats, scoring, through = stages.length - 1) {
  // 用整届规则验签，避免把晋级阶段当成决赛。预览只汇总截至指定阶段的正式局。
  games = games.filter(g => g.stageIndex <= through);
  const tables = stagedStandings(stages, count, seed, games, maxSeats, true).slice(0, through + 1);
  const totals = Array.from({ length: count }, (_, player) => ({
    player, played: 0, points: 0, wins: 0, draws: 0, losses: 0, kills: 0, stats: {}, rank: 0,
  }));
  for (const { rows } of tables) for (const row of rows) for (const player of row.players) {
    const total = totals[player];
    for (const key of ['played', 'points', 'wins', 'draws', 'losses']) total[key] += row[key];
  }
  for (const game of games) for (const [seat, player] of game.players.entries()) {
    const total = totals[player];
    const kills = game.scores?.[seat];
    if (Number.isFinite(kills)) total.kills += kills;
    const stats = game.stats?.[seat];
    if (!stats || typeof stats !== 'object' || Array.isArray(stats)) continue;
    for (const [key, value] of Object.entries(stats)) {
      if (Number.isFinite(value)) total.stats[key] = (total.stats[key] ?? 0) + value;
    }
  }
  if (scoring === 'sum') {
    totals.sort((a, b) => b.points - a.points || b.wins - a.wins || b.kills - a.kills || a.player - b.player);
    totals.forEach((row, i) => { row.rank = i + 1; });
  } else {
    // 晋级队占据前排，后续被筛掉的选手保留最后参赛阶段的名次；同一队员同名次。
    let rank = 1;
    for (const { rows } of tables.slice().reverse()) {
      let previous, tiedRank;
      for (const row of rows) {
        const fresh = row.players.filter(player => !totals[player].rank);
        if (previous !== row.rank) tiedRank = rank;
        for (const player of fresh) totals[player].rank = tiedRank;
        previous = row.rank;
        rank += fresh.length;
      }
    }
    totals.sort((a, b) => a.rank - b.rank);
  }
  return { tables, totals };
}
