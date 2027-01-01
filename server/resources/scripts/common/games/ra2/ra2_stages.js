import { MAX_MATCH_SEED, MAX_REPLAY_PLAYERS } from "../../match_protocol.js";
import { RA2_MAX_SEATS } from "./ra2_protocol.js";

const MAX_GAMES = 256;
const SIZES = new Set([1, 2, 3, 4]);

function mix(seed, salt) {
  let value = (seed ^ salt) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d) >>> 0;
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

function validate(stages, count) {
  if (!Array.isArray(stages) || !stages.length) return "赛程至少需要一个阶段。";
  if (stages.length > 12) return "赛程最多支持12个阶段。";
  if (!Number.isInteger(count) || count < 2 || count > MAX_REPLAY_PLAYERS) return `报名人数应为2至${MAX_REPLAY_PLAYERS}人。`;
  let stagePlayers = count, total = 0;
  for (let i = 0; i < stages.length; i++) {
    const s = stages[i];
    if (!s || typeof s !== "object") return `第${i + 1}阶段配置无效。`;
    if (!new Set(["league", "groups", "swiss", "single", "double"]).has(s.system)) return `第${i + 1}阶段赛制无效。`;
    if (!SIZES.has(s.teamSize)) return `第${i + 1}阶段队伍人数必须为1至4。`;
    if (typeof s.melee !== "boolean") return `第${i + 1}阶段混战配置无效。`;
    if (!Number.isInteger(s.rounds) || s.rounds < 1) return `第${i + 1}阶段轮数必须为正整数。`;
    if (!Number.isInteger(s.groups) || s.groups < 1) return `第${i + 1}阶段小组数必须为正整数。`;
    if (!Number.isInteger(s.advance) || s.advance < 0) return `第${i + 1}阶段晋级人数必须为非负整数。`;
    if (!Array.isArray(s.maps) || !s.maps.length || s.maps.some(x => typeof x !== "string" || !x.trim())) return `第${i + 1}阶段地图池无效。`;
    if (!Array.isArray(s.mods) || s.mods.some(x => typeof x !== "string")) return `第${i + 1}阶段MOD列表无效。`;
    if (stagePlayers % s.teamSize !== 0) return `第${i + 1}阶段晋级人数必须能按队伍人数${s.teamSize}整组。`;
    if (s.melee && !["league", "groups"].includes(s.system)) return `第${i + 1}阶段的混战仅支持联赛和分组赛。`;
    if (s.melee) {
      const teamCount = stagePlayers / s.teamSize;
      const largestGroup = s.system === "groups" ? Math.ceil(teamCount / Math.min(s.groups, teamCount)) : teamCount;
      if (largestGroup * s.teamSize > RA2_MAX_SEATS) return `第${i + 1}阶段混战每局最多${RA2_MAX_SEATS}个席位。`;
    }
    const teams = stagePlayers / s.teamSize;
    if (teams < 2) return `第${i + 1}阶段至少需要两支队伍。`;
    if (s.advance > stagePlayers || s.advance % s.teamSize) return `第${i + 1}阶段晋级人数须保留完整队伍，且不能超过参赛人数。`;
    if (s.rounds > 12 || (["single", "double"].includes(s.system) && s.rounds !== 1)) return "轮数超出范围，淘汰赛轮数由人数自动决定。";
    if (s.system === "groups" && (s.groups < 2 || s.groups * 2 > teams)) return `第${i + 1}阶段至少分两组，每组至少两队。`;
    total += gameLimit(s, teams);
    if (total > MAX_GAMES) return "赛程总局数不能超过256局。";
    if (i + 1 < stages.length) stagePlayers = s.advance || stagePlayers;
  }
  return null;
}

function makeFixture(s, teams, ids, stageIndex, round, index, seed) {
  const players = [], localTeams = [];
  for (let i = 0; i < ids.length; i++) for (const p of teams[ids[i]]) { players.push(p); localTeams.push(i + 1); }
  const matchSeed = mix(seed >>> 0, Math.imul(index + 1, 0x9e3779b1) >>> 0);
  return { index, round, stage: s.name || `第${stageIndex + 1}阶段`, stageIndex, players, teams: localTeams,
    seed: matchSeed, map: s.maps[mix(matchSeed, 0xa5a5a5a5) % s.maps.length] };
}

/** 报名时按最坏情况核算，双败包含胜者组冠军首次落败后的决胜局。 */
function gameLimit(stage, n) {
  if (stage.system === 'single') return n - 1;
  if (stage.system === 'double') return 2 * n - 1;
  if (stage.system === 'swiss') return stage.rounds * Math.floor(n / 2);
  const groups = stage.system === 'groups' ? stage.groups : 1;
  let games = 0;
  for (let i = 0; i < groups; i++) {
    const size = Math.floor(n / groups) + Number(i < n % groups);
    games += stage.melee ? 1 : size * (size - 1) / 2;
  }
  return games * stage.rounds;
}

export const stagedError = validate;
export function stagedGameCount(stages, count) {
  const error = validate(stages, count);
  if (error) throw new RangeError(error);
  let total = 0;
  for (const stage of stages) {
    total += gameLimit(stage, count / stage.teamSize);
    count = stage.advance || count;
  }
  return total;
}

const ranking = (a, b) => b.points - a.points || b.wins - a.wins || b.score - a.score || a.team - b.team;
const pairKey = (a, b) => [Math.min(a, b), Math.max(a, b)].join('-');

/** 瑞士轮按积分排序，用最小代价完美匹配优先避免重赛，其次拉近积分档。报名上限 12。 */
function swissPairs(order, history) {
  const cache = new Map();
  function match(ids) {
    if (!ids.length) return { pairs: [], cost: 0 };
    const key = ids.join(',');
    if (cache.has(key)) return cache.get(key);
    const [a, ...rest] = ids;
    let best;
    for (const [i, b] of rest.entries()) {
      const tail = match(rest.filter(x => x !== b));
      const cost = (history.get(pairKey(a, b)) ?? 0) * 10000 + i * i + tail.cost;
      if (!best || cost < best.cost) best = { cost, pairs: [[a, b], ...tail.pairs] };
    }
    cache.set(key, best);
    return best;
  }
  return match(order).pairs;
}

/** 逐局重建签表。生成器只从已核对的前一局读取结果，未结束的整轮不重新配对。 */
function* pairings(s, rows) {
  const ids = rows.map((_, i) => i);
  if (s.system === 'league' || s.system === 'groups') {
    const groups = s.system === 'groups' ? s.groups : 1;
    for (let round = 1; round <= s.rounds; round++) {
      for (let group = 1; group <= groups; group++) {
        const members = ids.filter(i => rows[i].group === group);
        if (s.melee) yield { round, ids: members };
        else for (let i = 0; i < members.length; i++) for (const id of members.slice(i + 1)) {
          yield { round, ids: round % 2 ? [members[i], id] : [id, members[i]] };
        }
      }
    }
    return;
  }
  if (s.system === 'swiss') {
    const history = new Map();
    for (let round = 1; round <= s.rounds; round++) {
      const order = ids.slice().sort((a, b) => ranking(rows[a], rows[b]));
      if (order.length % 2) {
        const byes = Math.min(...rows.map(r => r.byes));
        const bye = order.splice(order.findLastIndex(i => rows[i].byes === byes), 1)[0];
        rows[bye].byes++;
        rows[bye].points += 3;
      }
      for (const pair of swissPairs(order, history)) {
        const key = pairKey(...pair);
        history.set(key, (history.get(key) ?? 0) + 1);
        yield { round, ids: round % 2 ? pair.reverse() : pair };
      }
    }
    return;
  }

  // 各轮胜者组与败者组分别对阵。奇数队轮空，新落败者自下一轮进入败者组。
  const limit = s.system === 'double' ? 2 : 1;
  let upper = ids, lower = [], round = 0;
  while (upper.length > 1 || lower.length > 1) {
    round++;
    const survivors = [], dropped = [], winners = [];
    for (const group of [upper, lower]) {
      const next = group === upper ? winners : survivors;
      if (group.length % 2) {
        const bye = group.slice().sort((a, b) => rows[a].byes - rows[b].byes || a - b)[0];
        group.splice(group.indexOf(bye), 1);
        rows[bye].byes++;
        next.push(bye);
      }
      for (let i = 0; i < group.length; i += 2) {
        const pair = group.slice(i, i + 2);
        const winner = yield { round, ids: pair, bracket: group === upper ? 'upper' : 'lower' };
        next.push(winner);
        const loser = pair.find(id => id !== winner);
        if (group === upper && limit === 2) dropped.push(loser);
        else rows[loser].out = round;
      }
    }
    upper = winners;
    lower = survivors.concat(dropped.reverse());
  }
  if (limit === 2) {
    const pair = [upper[0], lower[0]];
    let winner = yield { round: ++round, ids: pair, bracket: 'final' };
    if (winner === lower[0]) winner = yield { round: ++round, ids: pair.slice().reverse(), bracket: 'reset' };
    rows[pair.find(id => id !== winner)].out = round;
  }
}

/** 正式胜负保留平局。淘汰赛平局依次比较名次、击杀数和初始种子位决定晋级。 */
function settle(rows, ids, result) {
  const { players, ranks, scores, teams, winnerTeam } = result;
  if (![ranks, scores].every(a => Array.isArray(a) && a.length === players.length && a.every(Number.isFinite))
    || winnerTeam !== null && !teams.includes(winnerTeam)) throw new Error('赛果与席位不匹配');
  const order = ids.map((id, i) => {
    const local = i + 1;
    const rank = winnerTeam && ids.length === 2 ? (winnerTeam === local ? 1 : 2)
      : Math.min(...ranks.filter((_, index) => teams[index] === local));
    const kills = scores.reduce((sum, score, index) => sum + (teams[index] === local ? score : 0), 0);
    return { id, rank, kills, local };
  });
  for (const team of order) {
    const row = rows[team.id];
    row.played++;
    row.score += team.kills;
    const draw = winnerTeam == null && (ids.length === 2 || order.some(o => o !== team && o.rank === team.rank));
    const win = winnerTeam === team.local || (winnerTeam == null && !draw && team.rank === 1);
    if (draw) row.draws++;
    else if (win) row.wins++;
    else row.losses++;
    row.points += ids.length === 2 ? draw ? 1 : win ? 3 : 0 : order.filter(o => o.rank > team.rank).length;
  }
  return order.sort((a, b) => a.rank - b.rank || b.kills - a.kills || a.id - b.id)[0].id;
}

function trace(stages, count, seed, results) {
  const error = validate(stages, count);
  if (error) throw new RangeError(error);
  if (!Number.isInteger(seed) || seed < 0 || seed > MAX_MATCH_SEED || !Array.isArray(results)) throw new Error('无效赛程种子或赛果');
  const standings = [];
  let entrants = Array.from({ length: count }, (_, i) => i), index = 0;
  for (const [stageIndex, s] of stages.entries()) {
    const groups = s.system === 'groups' ? s.groups : 1;
    const teams = Array.from({ length: entrants.length / s.teamSize }, (_, i) => entrants.slice(i * s.teamSize, (i + 1) * s.teamSize));
    const rows = teams.map((players, i) => ({
      players, team: i + 1, group: i % groups + 1, played: 0, byes: 0, points: 0,
      score: 0, wins: 0, draws: 0, losses: 0, out: 0, groupRank: 0, qualified: false, rank: 0,
    }));
    const schedule = pairings(s, rows);
    let next = schedule.next(), pending = null;
    while (!next.done) {
      const { round, ids, bracket } = next.value;
      const fixture = makeFixture(s, teams, ids, stageIndex, round, index, seed);
      if (bracket) fixture.bracket = bracket;
      if (groups > 1) fixture.group = rows[ids[0]].group;
      if (index === results.length) { pending = fixture; break; }
      const game = results[index++];
      if (Object.keys(fixture).some(field => JSON.stringify(game[field]) !== JSON.stringify(fixture[field]))) {
        throw new Error('已完成的对局与当前签表不符');
      }
      next = schedule.next(settle(rows, ids, game));
    }
    // 分组赛优先比较组内名次，保证每个组的第一名排在所有组的第二名之前。
    if (groups > 1) for (let i = 1; i <= groups; i++) {
      rows.filter(row => row.group === i).sort(ranking).forEach((row, j) => { row.groupRank = j + 1; });
    }
    rows.sort((a, b) => (b.out || Infinity) - (a.out || Infinity) || a.groupRank - b.groupRank || ranking(a, b));
    const advance = s.advance || entrants.length;
    rows.forEach((row, i) => {
      row.rank = i + 1;
      row.qualified = !pending && (i + 1) * s.teamSize <= advance;
    });
    standings.push({ stageIndex, rows, complete: !pending });
    if (pending) return { pending, standings };
    entrants = rows.filter(row => row.qualified).flatMap(row => row.players);
  }
  if (index !== results.length) throw new Error('赛程结束后仍有额外赛果');
  return { pending: null, standings };
}

export function stagedSchedule(stages, count, seed, results) {
  return trace(stages, count, seed, results).pending;
}

export function stagedStandings(stages, count, seed, results) {
  return trace(stages, count, seed, results).standings;
}
