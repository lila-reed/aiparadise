import { MAX_MATCH_SEED, MAX_REPLAY_PLAYERS } from "../../match_protocol.js";
import { addTeamResult, placementError, teamPlacements } from './tournament_melee.js';

const MAX_GAMES = 256;
const SIZES = new Set([1, 2, 3, 4]);
export const STAGE_SYSTEMS = Object.freeze({
  league: '联赛', ranking: '混战排名积分赛', groups: '小组赛', swiss: '瑞士轮赛', single: '单败淘汰赛', double: '双败淘汰赛',
});

/** 赛前预检、训练与地图选择共用相同的单局最大席位数。 */
export function stageCapacity(stage, entrants) {
  if (!stage.melee) return 2 * stage.teamSize;
  if (stage.teamsPerGame != null) return stage.teamsPerGame * stage.teamSize;
  const groups = stage.system === 'groups' ? stage.groups : 1;
  return Math.ceil(entrants / stage.teamSize / groups) * stage.teamSize;
}

function mix(seed, salt) {
  let value = (seed ^ salt) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d) >>> 0;
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

function validate(stages, count, maxSeats = MAX_REPLAY_PLAYERS) {
  if (!Array.isArray(stages) || !stages.length) return "赛程至少需要一个阶段。";
  if (stages.length > 12) return "赛程最多支持12个阶段。";
  if (!Number.isInteger(maxSeats) || maxSeats < 2 || maxSeats > MAX_REPLAY_PLAYERS) return '赛程单局席位上限无效。';
  if (!Number.isInteger(count) || count < 2 || count > MAX_REPLAY_PLAYERS) return `报名人数应为2至${MAX_REPLAY_PLAYERS}人。`;
  let stagePlayers = count, total = 0;
  for (let i = 0; i < stages.length; i++) {
    const s = stages[i];
    if (!s || typeof s !== "object") return `第${i + 1}阶段配置无效。`;
    if (!Object.hasOwn(STAGE_SYSTEMS, s.system)) return `第${i + 1}阶段赛制无效。`;
    if (!SIZES.has(s.teamSize)) return `第${i + 1}阶段队伍人数必须为1至4。`;
    if (typeof s.melee !== "boolean") return `第${i + 1}阶段混战配置无效。`;
    if (!Number.isInteger(s.rounds) || s.rounds < 1) return `第${i + 1}阶段轮数必须为正整数。`;
    if (!Number.isInteger(s.groups) || s.groups < 1) return `第${i + 1}阶段小组数必须为正整数。`;
    if (!Number.isInteger(s.advance) || s.advance < 0) return `第${i + 1}阶段晋级人数必须为非负整数。`;
    if (s.rotateSeats !== undefined && typeof s.rotateSeats !== 'boolean'
      || s.rotateMaps !== undefined && typeof s.rotateMaps !== 'boolean') return `第${i + 1}阶段换位或地图轮换配置无效。`;
    if (!Array.isArray(s.maps) || !s.maps.length || s.maps.some(x => typeof x !== "string" || !x.trim())) return `第${i + 1}阶段地图池无效。`;
    if (!Array.isArray(s.mods) || s.mods.some(x => typeof x !== "string")) return `第${i + 1}阶段MOD列表无效。`;
    if (stagePlayers % s.teamSize !== 0) return `第${i + 1}阶段晋级人数必须能按队伍人数${s.teamSize}整组。`;
    const teams = stagePlayers / s.teamSize;
    if (teams < 2) return `第${i + 1}阶段至少需要两支队伍。`;
    if (s.advance > stagePlayers || s.advance % s.teamSize) return `第${i + 1}阶段晋级人数须保留完整队伍，且不能超过参赛人数。`;
    if (s.rounds > 12 || (["single", "double"].includes(s.system) && s.rounds !== 1)) return "轮数超出范围，淘汰赛轮数由人数自动决定。";
    if (s.system === "groups" && (s.groups < 2 || s.groups * 2 > teams)) return `第${i + 1}阶段至少分两组，每组至少两队。`;
    const issue = meleeError(s, teams, maxSeats);
    if (issue) return '第' + (i + 1) + '阶段' + issue;
    total += gameLimit(s, teams);
    if (total > MAX_GAMES) return "赛程总局数不能超过256局。";
    if (i + 1 < stages.length) stagePlayers = s.advance || stagePlayers;
  }
  return null;
}

/** 积分赛和瑞士轮等队数分场，确保每队每轮只打一局，积分上限相同。 */
function meleeError(stage, teams, maxSeats) {
  const { system, melee, teamSize, teamsPerGame, placementPoints } = stage;
  if (system === 'ranking' && !melee) return '混战排名积分赛须开启混战。';
  const split = melee && (system === 'ranking' || system === 'swiss');
  if (teamsPerGame !== undefined && !split) return '只有混战排名积分赛和混战瑞士轮可以指定每局队数。';
  if (split) {
    const size = teamsPerGame ?? teams;
    if (!Number.isInteger(size) || size < 3 || size > teams || teams % size) {
      return '混战每局至少 3 队，参赛队数须能按每局队数整分。';
    }
    if (system === 'swiss' && size === teams) return '混战瑞士轮每轮至少分两场，同场请用混战排名积分赛。';
  }
  const capacity = stageCapacity(stage, teams * teamSize);
  if (capacity > maxSeats) return '混战每局最多' + maxSeats + '个席位，请减少每局队数或先分组。';
  if (melee && ['single', 'double'].includes(system) && teams < 3) return '混战淘汰赛首轮至少需要 3 队。';
  if (placementPoints === undefined) return null;
  if (!melee || system === 'single' || system === 'double') return '自定义名次积分只适用于混战积分制。';
  if (system === 'groups' && Math.floor(teams / stage.groups) < 3) return '自定义名次积分要求每组至少 3 队。';
  return placementError(placementPoints, capacity / teamSize, maxSeats);
}

function makeFixture(s, teams, ids, stageIndex, round, index, seed) {
  const players = [], localTeams = [];
  for (let i = 0; i < ids.length; i++) for (const p of teams[ids[i]]) { players.push(p); localTeams.push(i + 1); }
  const matchSeed = mix(seed >>> 0, Math.imul(index + 1, 0x9e3779b1) >>> 0);
  return { index, round, stage: s.name || `第${stageIndex + 1}阶段`, stageIndex, players, teams: localTeams,
    seed: matchSeed, map: s.rotateMaps ? s.maps[(round - 1) % s.maps.length] : s.maps[mix(matchSeed, 0xa5a5a5a5) % s.maps.length] };
}

/** 报名时按最坏情况核算，双败包含胜者组冠军首次落败后的决胜局。 */
function gameLimit(stage, n) {
  if (stage.system === 'ranking' || stage.system === 'swiss' && stage.melee) {
    return stage.rounds * (n / (stage.teamsPerGame ?? n));
  }
  if (stage.melee && (stage.system === 'single' || stage.system === 'double')) {
    // 每组每轮合打一局，胜者组后半数从下一轮进入败者组。
    let upper = n, lower = 0, games = 0;
    while (upper > 1 || lower > 1) {
      games += Number(upper > 1) + Number(lower > 1);
      if (stage.system === 'double') lower = Math.ceil(lower / 2) + Math.floor(upper / 2);
      upper = Math.ceil(upper / 2);
    }
    return games + (stage.system === 'double' ? 2 : 0);
  }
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

/** 按这一轮开始前的顺序分场。优先少碰旧对手，代价相同时保留积分或抽签顺序。 */
function meleeTables(order, size, history) {
  const tables = [];
  while (order.length) {
    const table = [order.shift()];
    while (table.length < size) {
      const costs = order.map(id => table.reduce((sum, other) => sum + (history.get(pairKey(id, other)) ?? 0), 0));
      const [next] = order.splice(costs.indexOf(Math.min(...costs)), 1);
      for (const prior of table) {
        const key = pairKey(prior, next);
        history.set(key, (history.get(key) ?? 0) + 1);
      }
      table.push(next);
    }
    tables.push(table);
  }
  return tables;
}

/** 逐局重建签表。生成器只从已核对的前一局读取结果，未结束的整轮不重新配对。 */
function* pairings(s, rows, seed) {
  const ids = rows.map((_, i) => i);
  if (s.system === 'ranking' || s.system === 'swiss' && s.melee) {
    const history = new Map();
    for (let round = 1; round <= s.rounds; round++) {
      const order = ids.slice();
      if (s.system === 'swiss') order.sort((a, b) => ranking(rows[a], rows[b]));
      else {
        const size = s.teamsPerGame ?? ids.length;
        const draw = mix(seed, s.rotateSeats && size === ids.length ? 0x73656174 : round);
        order.sort((a, b) => mix(draw, a) - mix(draw, b));
      }
      const tables = meleeTables(order, s.teamsPerGame ?? ids.length, history);
      for (const [i, members] of tables.entries()) {
        yield { round, ids: members, table: tables.length > 1 ? i + 1 : undefined };
      }
    }
    return;
  }
  if (s.system === 'league' || s.system === 'groups') {
    const groups = s.system === 'groups' ? s.groups : 1;
    for (let round = 1; round <= s.rounds; round++) {
      for (let group = 1; group <= groups; group++) {
        const members = ids.filter(i => rows[i].group === group);
        if (s.melee) yield { round, ids: members };
        else for (let i = 0; i < members.length; i++) for (const id of members.slice(i + 1)) {
          yield { round, ids: !s.rotateSeats && round % 2 === 0 ? [id, members[i]] : [members[i], id] };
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
        yield { round, ids: !s.rotateSeats && round % 2 === 0 ? pair.reverse() : pair };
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
      const bracket = group === upper ? 'upper' : 'lower';
      if (s.melee && group.length > 1) {
        const order = yield { round, ids: group, bracket };
        const cut = Math.ceil(order.length / 2);
        next.push(...order.slice(0, cut));
        for (const loser of order.slice(cut)) {
          if (group === upper && limit === 2) dropped.push(loser);
          else rows[loser].out = round;
        }
        continue;
      }
      if (group.length % 2) {
        const bye = group.slice().sort((a, b) => rows[a].byes - rows[b].byes || a - b)[0];
        group.splice(group.indexOf(bye), 1);
        rows[bye].byes++;
        next.push(bye);
      }
      for (let i = 0; i < group.length; i += 2) {
        const pair = group.slice(i, i + 2);
        const [winner] = yield { round, ids: pair, bracket };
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
    let [winner] = yield { round: ++round, ids: pair, bracket: 'final' };
    if (winner === lower[0]) [winner] = yield { round: ++round, ids: pair.slice().reverse(), bracket: 'reset' };
    rows[pair.find(id => id !== winner)].out = round;
  }
}

/** 正式胜负保留平局。淘汰赛平局依次比较名次、击杀数和初始种子位决定晋级。 */
function settle(rows, ids, result, stage) {
  const { players, ranks, scores, teams, winnerTeam } = result;
  if (![ranks, scores].every(a => Array.isArray(a) && a.length === players.length && a.every(Number.isFinite))
    || winnerTeam !== null && !teams.includes(winnerTeam)) throw new Error('赛果与席位不匹配');
  const placed = teamPlacements(result, stage.placementPoints);
  const order = ids.map((id, i) => {
    const placement = placed.get(i + 1);
    addTeamResult(rows[id], placement, result, stage.melee);
    return { id, ...placement };
  });
  return order.sort((a, b) => a.rank - b.rank || b.kills - a.kills || a.id - b.id).map(row => row.id);
}

function trace(stages, count, seed, results, maxSeats = MAX_REPLAY_PLAYERS, upcoming = null) {
  const error = validate(stages, count, maxSeats);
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
    const schedule = pairings(s, rows, mix(seed, stageIndex + 1));
    let next = schedule.next(), pending = null;
    while (!next.done) {
      const { round, ids, bracket, table } = next.value;
      const seatIds = ids.slice();
      if (s.rotateSeats && seatIds.length > 1) {
        const offset = (round - 1) % seatIds.length;
        seatIds.push(...seatIds.splice(0, offset));
      }
      const fixture = makeFixture(s, teams, seatIds, stageIndex, round, index, seed);
      if (bracket) fixture.bracket = bracket;
      if (table) fixture.table = table;
      if (groups > 1) fixture.group = rows[ids[0]].group;
      if (index >= results.length) {
        pending ??= fixture;
        if (!upcoming || s.system === 'swiss' && pending.round !== round) break;
        upcoming.push(fixture);
        // 淘汰签表等待上一局的晋级者。瑞士轮只公开当前轮，其余固定赛程可预览到阶段末。
        if (s.system === 'single' || s.system === 'double') break;
        index++;
        next = schedule.next();
        continue;
      }
      const game = results[index++];
      if (Object.keys(fixture).some(field => JSON.stringify(game[field]) !== JSON.stringify(fixture[field]))) {
        throw new Error('已完成的对局与当前签表不符');
      }
      next = schedule.next(settle(rows, seatIds, game, s));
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

export function stagedError(stages, count, maxSeats = MAX_REPLAY_PLAYERS) {
  return validate(stages, count, maxSeats);
}

export function stagedGameCount(stages, count, maxSeats = MAX_REPLAY_PLAYERS) {
  const error = validate(stages, count, maxSeats);
  if (error) throw new RangeError(error);
  let total = 0;
  for (const stage of stages) {
    total += gameLimit(stage, count / stage.teamSize);
    count = stage.advance || count;
  }
  return total;
}

export function stagedSchedule(stages, count, seed, results, maxSeats = MAX_REPLAY_PLAYERS) {
  return trace(stages, count, seed, results, maxSeats).pending;
}

/** 在独立签表中预览当前阶段确定的对阵。无需虚构胜负，不会把未赛局计入排名。 */
export function stagedUpcoming(stages, count, seed, results, maxSeats = MAX_REPLAY_PLAYERS) {
  const upcoming = [];
  trace(stages, count, seed, results, maxSeats, upcoming);
  return upcoming;
}

export function stagedStandings(stages, count, seed, results, maxSeats = MAX_REPLAY_PLAYERS) {
  return trace(stages, count, seed, results, maxSeats).standings;
}
