import { usesDraw, upperCount, drawError } from './tournament_draw.js';

/** 轮次设置只在新版赛程启用，保持旧档逐局重建结果不变。 */
export const SERIES_LENGTHS = Object.freeze([1, 3, 5, 7, 9]);
export const hasRoundSettings = s => Boolean(s && (usesDraw(s) || s.roundRules || s.gamesPerRound !== undefined
  || s.bestOf !== undefined || s.swissSeed !== undefined || s.swissBestOf !== undefined
  || s.mapPlan !== undefined || s.balancedMaps !== undefined));
export const isKnockout = stage => ['single', 'double'].includes(stage.system);
export const individualScore = stage => ['preset', 'round', 'game'].includes(stage.partnerMode);
export const rankingGames = (s, n) => s.gamesPerRound ?? (s.teamsPerGame ? n / s.teamsPerGame : 1);

/** 继承的虚拟首轮不占实际比赛轮数，也不触发改稿。 */
export function swissTarget(s) {
  return Math.floor((s.rounds + Number(Boolean(s.swissSeed))) / 2) + 1;
}

/** 每个胜负组只会在唯一一轮出现。 */
export function swissGroups(s, round) {
  const total = round - 1 + Number(Boolean(s.swissSeed));
  const target = swissTarget(s);
  const groups = [];
  for (let wins = total; wins >= 0; wins--) {
    const losses = total - wins;
    if (!s.melee && Math.max(wins, losses) >= target) continue;
    const key = wins + '-' + losses;
    const label = [wins === target - 1 && '晋级', losses === target - 1 && '淘汰'].filter(Boolean).join(' / ');
    groups.push({ key, label, bestOf: s.swissBestOf?.[key] ?? (label ? 3 : 1) });
  }
  return groups;
}

/** 晋级目标按参赛席位保存。个人晋级人数不能整除时，最后一组按个人成绩截取。 */
export function knockoutTarget(s, teams) {
  return s.advance && s.advance < teams * s.teamSize ? Math.min(teams - 1, Math.ceil(s.advance / s.teamSize)) : 1;
}

/** 每轮只安排达到目标所需的淘汰场次，双败先核算败者组可淘汰数。 */
export function bracketStep(s, upper, lower, target) {
  const needed = upper + lower - target;
  const bottom = Math.min(Math.floor(lower / 2), needed);
  const top = s.system === 'single' ? Math.min(Math.floor(upper / 2), needed)
    : bottom === needed ? 0 : Math.floor(upper / 2);
  return { top, bottom };
}

/** 同一轮可以有多个对阵。决赛可能重置，每次决赛分别算一场和一轮。 */
function scheduleLength(s, teams, byRound) {
  if (!isKnockout(s)) return s.rounds;
  if (!Number.isInteger(teams) || teams < 2) return 0;
  const target = knockoutTarget(s, teams);
  let upper = upperCount(s, teams), lower = teams - upper, matches = 0;
  while (upper + lower > target) {
    const { top, bottom } = bracketStep(s, upper, lower, target);
    if (!top && !bottom) return matches + 2;
    matches += byRound ? 1 : s.melee ? Number(top > 0) + Number(bottom > 0) : top + bottom;
    upper -= top;
    lower += (s.system === 'double' ? top : 0) - bottom;
  }
  return matches;
}

/** 淘汰赛按对阵选图，其他赛制按轮选图。 */
export const mapSlots = (s, teams) => scheduleLength(s, teams, false);
/** 改稿预算只按完整轮数估算。 */
export const stageRoundLimit = (s, teams) => scheduleLength(s, teams, true);

/** 按可能的最长系列赛预算。瑞士轮各轮取该轮所有可用战绩组的最大局数。 */
export function roundGameLimit(s, teams) {
  if (isKnockout(s)) return mapSlots(s, teams) * (s.bestOf ?? 5);
  if (s.system === 'ranking') return rankingGames(s, teams) * s.rounds;
  if (s.system !== 'swiss') return null;
  let games = 0;
  for (let round = 1; round <= s.rounds; round++) {
    const max = Math.max(...swissGroups(s, round).map(g => g.bestOf));
    games += max * (s.melee ? teams / s.teamsPerGame : Math.floor(teams / 2));
  }
  return games;
}

export function roundError(s, teams, index, final) {
  if (index && s.system !== 'ranking' && teams * s.teamSize % 2) return '非排名赛要求上一阶段晋级人数为偶数。';
  if (usesDraw(s)) {
    const issue = drawError(s, teams, index, individualScore(s));
    if (issue) return issue;
  }
  if (final && s.advance && s.advance !== (individualScore(s) ? 1 : s.teamSize)) return '最后阶段必须决出唯一冠军。';
  if (s.bestOf !== undefined && (!isKnockout(s) || !SERIES_LENGTHS.includes(s.bestOf))) return '淘汰赛局数须为 1、3、5、7 或 9。';
  if (s.gamesPerRound !== undefined && (s.system !== 'ranking' || !Number.isInteger(s.gamesPerRound)
    || s.gamesPerRound < 1 || s.gamesPerRound > 256)) return '只有排名赛可设置每轮 1 至 256 场。';
  if (s.swissSeed && (s.system !== 'swiss' || !index || teams % 2)) return '继承战绩须在后续瑞士轮使用，且参赛队数必须为偶数。';
  if (s.swissBestOf !== undefined) {
    if (s.system !== 'swiss' || !s.swissBestOf || typeof s.swissBestOf !== 'object' || Array.isArray(s.swissBestOf)) return '瑞士轮组别无效。';
    const valid = new Set(Array.from({ length: s.rounds }, (_, i) => swissGroups(s, i + 1)).flat().map(g => g.key));
    if (Object.entries(s.swissBestOf).some(([key, n]) => !valid.has(key) || !SERIES_LENGTHS.includes(n))) return '瑞士轮组别或决胜局数无效。';
  }
  if (s.mapPlan !== undefined && (!Array.isArray(s.mapPlan) || s.mapPlan.length > mapSlots(s, teams)
    || s.mapPlan.some(id => id !== '' && !s.maps.includes(id)))) return '指定地图必须在本阶段地图池内，且不得超过轮次或淘汰场次。';
  return null;
}

/** 按每个对阵的累计小局胜场或混战积分决胜，平分再比击杀和种子位。 */
export function createSeries(ids, bestOf) {
  const rows = ids.map(id => ({ id, wins: 0, points: 0, kills: 0 }));
  let played = 0;
  return placed => {
    played++;
    rows.forEach((row, i) => {
      const p = placed.get(i + 1);
      row.wins += Number(p.outcome === 'wins');
      row.points += p.points;
      row.kills += p.kills;
    });
    if (played < bestOf && (ids.length > 2 || rows.every(r => r.wins <= bestOf / 2))) return null;
    return rows.slice().sort((a, b) => (ids.length > 2 ? b.points - a.points : 0)
      || b.wins - a.wins || b.kills - a.kills || a.id - b.id).map(row => row.id);
  };
}
