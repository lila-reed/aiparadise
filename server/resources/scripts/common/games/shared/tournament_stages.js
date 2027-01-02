import { usesDraw, upperCount, drawSeed, seededPairs, shuffled, bracketRoutes } from './tournament_draw.js';
import { createRoundMapPicker } from './tournament_maps.js';
import { createSeries, swissGroups, swissTarget, roundError, roundGameLimit, isKnockout,
  knockoutTarget, bracketStep, rankingGames, individualScore, hasRoundSettings } from './tournament_rounds.js';
import { MAX_MATCH_SEED, MAX_REPLAY_PLAYERS, MAX_TOURNAMENT_PLAYERS } from "../../match_protocol.js";
import { addTeamResult, placementError, teamPlacements } from './tournament_melee.js';

const MAX_GAMES = 256;
const SIZES = new Set([1, 2, 3, 4]);
export const STAGE_SYSTEMS = Object.freeze({
  league: '联赛', ranking: '混战排名积分赛', groups: '小组赛', swiss: '瑞士轮赛', single: '单败淘汰赛', double: '双败淘汰赛',
});

/** 赛前预检、训练与地图选择共用相同的单局最大席位数。 */
export function stageCapacity(stage, entrants) {
  if (stage.sampleTeams != null) return stage.sampleTeams * stage.teamSize;
  if (!stage.melee) return 2 * stage.teamSize;
  if (stage.system === 'double' && stage.upperDivisor) {
    const teams = entrants / stage.teamSize;
    const upper = upperCount(stage, teams);
    return Math.max(2, upper, teams - upper) * stage.teamSize;
  }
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

function validate(stages, count, maxSeats = MAX_REPLAY_PLAYERS, allowPartners = false) {
  if (!Array.isArray(stages) || !stages.length) return "赛程至少需要一个阶段。";
  if (stages.length > 12) return "赛程最多支持12个阶段。";
  if (!Number.isInteger(maxSeats) || maxSeats < 2 || maxSeats > MAX_REPLAY_PLAYERS) return '赛程单局席位上限无效。';
  if (!Number.isInteger(count) || count < 2 || count > MAX_TOURNAMENT_PLAYERS) return `报名人数应为2至${MAX_TOURNAMENT_PLAYERS}人。`;
  let stagePlayers = count, total = 0, fixedSize = null;
  for (let i = 0; i < stages.length; i++) {
    const s = stages[i];
    if (!s || typeof s !== "object") return `第${i + 1}阶段配置无效。`;
    if (!Object.hasOwn(STAGE_SYSTEMS, s.system)) return `第${i + 1}阶段赛制无效。`;
    if (!SIZES.has(s.teamSize)) return `第${i + 1}阶段队伍人数必须为1至4。`;
    if (s.partnerMode !== undefined && !['preset', 'game', 'round', 'fixed'].includes(s.partnerMode)) return `第${i + 1}阶段队友模式无效。`;
    if (fixedSize !== null && (s.partnerMode !== undefined && s.partnerMode !== 'fixed' || s.teamSize !== fixedSize)) return `第${i + 1}阶段须保持整届固定队伍及人数。`;
    if (s.partners !== undefined) {
      if (!['preset', 'fixed'].includes(s.partnerMode) || !Array.isArray(s.partners)
        || s.partners.length !== stagePlayers || new Set(s.partners).size !== stagePlayers
        || s.partners.some(n => !Number.isInteger(n) || n < 0 || n >= stagePlayers)) return `第${i + 1}阶段队友排列无效。`;
      if (fixedSize !== null) for (let j = 0; j < stagePlayers; j += fixedSize) {
        const group = Math.floor(s.partners[j] / fixedSize);
        if (s.partners.slice(j, j + fixedSize).some(n => Math.floor(n / fixedSize) !== group)) return `第${i + 1}阶段不能拆分固定队伍。`;
      }
    }
    if (s.partnerMode === 'fixed') fixedSize = s.teamSize;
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
    if (s.advance > stagePlayers || (!['preset', 'game', 'round'].includes(s.partnerMode) && s.advance % s.teamSize)) return `第${i + 1}阶段晋级人数须保留完整队伍，且不能超过参赛人数。`;
    if (s.rounds > (allowPartners && s.system === 'ranking' ? 256 : 12) || (["single", "double"].includes(s.system) && s.rounds !== 1)) return "轮数超出范围，淘汰赛轮数由人数自动决定。";
    if (s.system === "groups" && (s.groups < 2 || s.groups * 2 > teams)) return `第${i + 1}阶段至少分两组，每组至少两队。`;
    if (s.sampleTeams !== undefined && (!allowPartners || s.system !== 'ranking'
      || s.teamsPerGame !== undefined || !Number.isInteger(s.sampleTeams)
      || s.sampleTeams < 3 || s.sampleTeams > maxSeats || s.sampleTeams >= teams)) return `第${i + 1}阶段抽选队数无效。`;
    const issue = meleeError(s, teams, maxSeats);
    if (issue) return '第' + (i + 1) + '阶段' + issue;
    if (s.roundRules) {
      const rulesIssue = roundError(s, teams, i, i === stages.length - 1);
      if (rulesIssue) return '第' + (i + 1) + '阶段' + rulesIssue;
    }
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
  if (split && stage.sampleTeams == null) {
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
  if (stage.roundRules) {
    const limit = roundGameLimit(stage, n);
    if (limit != null) return limit;
  }
  if (stage.system === 'ranking' || stage.system === 'swiss' && stage.melee) {
    return stage.sampleTeams != null ? stage.rounds : stage.rounds * (n / (stage.teamsPerGame ?? n));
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
// 大分独立于小局数，防止较长系列赛靠多打小局获得额外晋级优势。
const swissRanking = (a, b) => b.swissWins - a.swissWins || a.swissLosses - b.swissLosses || ranking(a, b);
const pairKey = (a, b) => [Math.min(a, b), Math.max(a, b)].join('-');

/** 瑞士轮按积分排序，用最小代价完美匹配优先避免重赛，其次拉近积分档。同战绩组优先。 */
function swissPairs(order, history, rows) {
  const cache = new Map();
  function match(ids) {
    if (!ids.length) return { pairs: [], cost: 0 };
    const key = ids.join(',');
    if (cache.has(key)) return cache.get(key);
    const [a, ...rest] = ids;
    let best;
    for (const [i, b] of rest.entries()) {
      const tail = match(rest.filter(x => x !== b));
      const gap = rows ? Math.abs(rows[a].swissWins - rows[b].swissWins) : 0;
      const cost = gap * 1000000 + (history.get(pairKey(a, b)) ?? 0) * 10000 + i * i + tail.cost;
      if (!best || cost < best.cost) best = { cost, pairs: [[a, b], ...tail.pairs] };
    }
    cache.set(key, best);
    return best;
  }
  return match(order).pairs;
}

/** 按这一轮开始前的顺序分场。优先少碰旧对手，代价相同时保留积分或抽签顺序。 */
function meleeTables(order, size, history, rows) {
  const tables = [];
  while (order.length) {
    const table = [order.shift()];
    while (table.length < size) {
      const costs = order.map(id => table.reduce((sum, other) => sum
        + (rows ? Math.abs(rows[id].swissWins - rows[other].swissWins) * 10000 : 0) + (history.get(pairKey(id, other)) ?? 0), 0));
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
function* pairings(s, rows, seed, prepareRound = () => {}, drawTeams, ranked, teams) {
  const ids = rows.map((_, i) => i);
  if (s.roundRules && s.system === 'ranking') {
    const history = new Map();
    const count = rankingGames(s, ids.length);
    for (let round = 1; round <= s.rounds; round++) {
      prepareRound(round, [ids]);
      let table = 0;
      while (table < count) {
        const rotate = s.rotateSeats && !s.sampleTeams && (!s.teamsPerGame || s.teamsPerGame === ids.length);
        const draw = rotate ? mix(seed, 0x73656174)
          : s.drawRules ? drawSeed(seed, round, table) : mix(seed, round * MAX_GAMES + table);
        const order = ids.slice().sort((a, b) => rows[a].played - rows[b].played || mix(draw, a) - mix(draw, b));
        const size = s.sampleTeams ?? s.teamsPerGame ?? order.length;
        const batch = s.sampleTeams ? 1 : Math.min(count - table, order.length / size);
        for (const members of meleeTables(order.slice(0, batch * size), size, history)) {
          yield { round, ids: members, table: ++table };
        }
      }
    }
    return;
  }
  if (s.roundRules && s.system === 'swiss') {
    const history = new Map();
    const target = swissTarget(s);
    for (let round = 1; round <= s.rounds; round++) {
      const groups = swissGroups(s, round);
      const record = id => rows[id].swissWins + '-' + rows[id].swissLosses;
      const order = ids.filter(id => (s.melee && !s.swissWinsRequired) || Math.max(rows[id].swissWins, rows[id].swissLosses) < target);
      if (order.length < 2) break;
      prepareRound(round, groups.map(g => order.filter(id => record(id) === g.key)));
      const lot = drawSeed(seed, round);
      if (s.drawRules) order.sort((a, b) => rows[b].swissWins - rows[a].swissWins || drawSeed(lot, a) - drawSeed(lot, b));
      else order.sort((a, b) => swissRanking(rows[a], rows[b]));
      const byesDrawn = [];
      if (!s.swissWinsRequired && !s.melee && order.length % 2) {
        const byes = Math.min(...order.map(id => rows[id].byes));
        const bye = order.splice(order.findLastIndex(id => rows[id].byes === byes), 1)[0];
        rows[bye].byes++;
        byesDrawn.push(bye);
        rows[bye].swissWins++;
        rows[bye].points += 3;
      }
      // 严格赛制按组独立抽签，任何对局结果都不会改变下轮各组人数。
      const pools = s.swissWinsRequired ? [...Map.groupBy(order, record).values()] : [order];
      const pairs = pools.flatMap(pool => {
        if (s.melee) return meleeTables(pool, s.teamsPerGame, history, rows);
        if (s.swissWinsRequired && !history.size) {
          return Array.from({ length: pool.length / 2 }, (_, i) => pool.slice(i * 2, i * 2 + 2));
        }
        return swissPairs(pool, history, rows);
      });
      const sheet = s.drawRules && drawTeams(round, pairs.map(ids => ({ ids })), byesDrawn);
      for (const [i, pair] of pairs.entries()) {
        if (!s.melee) {
          const key = pairKey(...pair);
          history.set(key, (history.get(key) ?? 0) + 1);
        }
        const records = [...new Set(pair.map(record))];
        const bestOf = Math.max(...records.map(key => groups.find(g => g.key === key).bestOf));
        const placement = yield { round, ids: pair, sheet, table: i + 1, swissRecord: records.join(' / '), bestOf };
        placement.forEach((id, j) => {
          if (j < Math.ceil(pair.length / 2)) rows[id].swissWins++;
          else rows[id].swissLosses++;
        });
      }
    }
    return;
  }
  if (s.system === 'ranking' || s.system === 'swiss' && s.melee) {
    const history = new Map();
    for (let round = 1; round <= s.rounds; round++) {
      prepareRound(round, [ids]);
      const order = ids.slice();
      if (s.system === 'swiss') order.sort((a, b) => ranking(rows[a], rows[b]));
      else {
        const size = s.teamsPerGame ?? ids.length;
        const draw = mix(seed, s.rotateSeats && size === ids.length ? 0x73656174 : round);
        order.sort((a, b) => mix(draw, a) - mix(draw, b));
      }
      if (s.sampleTeams != null) {
        const draw = mix(seed, round);
        order.sort((a, b) => rows[a].played - rows[b].played || mix(draw, a) - mix(draw, b));
        yield { round, ids: order.slice(0, s.sampleTeams) };
        continue;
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
      let table = 0;
      prepareRound(round, Array.from({ length: groups }, (_, i) => ids.filter(id => rows[id].group === i + 1)));
      for (let group = 1; group <= groups; group++) {
        let members = ids.filter(i => rows[i].group === group);
        if (s.drawRules && s.melee) members = shuffled(members, drawSeed(seed, round, group));
        if (s.melee) yield { round, ids: members, table: s.drawRules ? ++table : undefined };
        else {
          const pairs = [];
          for (let i = 0; i < members.length; i++) for (const id of members.slice(i + 1)) {
            pairs.push(!s.rotateSeats && round % 2 === 0 ? [id, members[i]] : [members[i], id]);
          }
          const sequence = pairs.map((_, i) => i);
          for (const i of s.drawRules ? shuffled(sequence, drawSeed(seed, round, group)) : sequence) {
            yield { round, ids: pairs[i], table: s.drawRules ? ++table : undefined };
          }
        }
      }
    }
    return;
  }
  if (s.system === 'swiss') {
    const history = new Map();
    for (let round = 1; round <= s.rounds; round++) {
      prepareRound(round, [ids]);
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
  const target = s.roundRules ? knockoutTarget(s, ids.length) : 1;
  const cut = upperCount(s, ids.length);
  let upper = ranked.slice(0, cut), lower = ranked.slice(cut), round = 0;
  const fixed = Boolean(s.fixedBracket && s.drawRules && !s.melee);
  let routes;
  while (upper.length + lower.length > target && (upper.length > 1 || lower.length > 1)) {
    const { top, bottom } = bracketStep(s, upper.length, lower.length, target);
    round++;
    const edge = round === 1 && s.opponentDivisor ? ids.length / s.opponentDivisor : 0;
    const bands = edge ? [ranked.slice(0, edge), ranked.slice(edge, -edge), ranked.slice(-edge)] : null;
    prepareRound(round, bands ?? [upper, lower]);
    let sheet;
    if (s.drawRules) {
      const lot = drawSeed(seed, round);
      if (!fixed || round === 1) {
        upper = bands ? seededPairs(bands, lot) : shuffled(upper, lot);
        lower = shuffled(lower, drawSeed(lot, 1));
      }
      if (fixed && round === 1) routes = bracketRoutes(s, upper, lower);
      const tables = [], rests = [];
      for (const [group, matches, bracket] of [[upper, top, 'upper'], [lower, bottom, 'lower']]) {
        if (!matches) rests.push(...group);
        else if (s.melee) tables.push({ ids: group.slice(), bracket });
        else {
          const idle = group.length - matches * 2;
          if (idle) {
            const restsFirst = fixed ? group.slice(0, idle) : group.slice().sort((a, b) => rows[a].byes - rows[b].byes).slice(0, idle);
            group.splice(0, group.length, ...restsFirst, ...group.filter(id => !restsFirst.includes(id)));
          }
          rests.push(...group.slice(0, idle));
          for (let i = idle; i < group.length; i += 2) tables.push({ ids: group.slice(i, i + 2), bracket });
        }
      }
      sheet = drawTeams(round, tables, rests, bands);
      if (fixed && round === 1) sheet.routes = routes.map(route => ({ ...route,
        slots: route.slots.map(slot => 'team' in slot ? { players: teams[slot.team].slice() } : slot) }));
    }
    const survivors = [], dropped = [], winners = [];
    for (const group of [upper, lower]) {
      const next = group === upper ? winners : survivors;
      const bracket = group === upper ? 'upper' : 'lower';
      const matches = group === upper ? top : bottom;
      if (!matches && group.length > 1) { next.push(...group); continue; }
      if (s.melee && group.length > 1) {
        const order = yield { round, ids: group, bracket, sheet };
        const cut = order.length - matches;
        next.push(...order.slice(0, cut));
        for (const loser of order.slice(cut)) {
          if (group === upper && limit === 2) dropped.push(loser);
          else rows[loser].out = round;
        }
        continue;
      }
      while (group.length > matches * 2) {
        const bye = s.drawRules ? group[0] : group.slice().sort((a, b) => rows[a].byes - rows[b].byes || a - b)[0];
        group.splice(group.indexOf(bye), 1);
        rows[bye].byes++;
        next.push(bye);
      }
      for (let i = 0; i < group.length; i += 2) {
        const pair = group.slice(i, i + 2);
        const [winner] = yield { round, ids: pair, bracket, sheet };
        next.push(winner);
        const loser = pair.find(id => id !== winner);
        if (group === upper && limit === 2) dropped.push(loser);
        else rows[loser].out = round;
      }
    }
    upper = winners;
    lower = survivors.concat(dropped.reverse());
  }
  if (limit === 2 && target === 1) {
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

function trace(stages, count, seed, results, maxSeats = MAX_REPLAY_PLAYERS, upcoming = null, allowPartners = false, currentRound = false) {
  const error = validate(stages, count, maxSeats, allowPartners);
  if (error) throw new RangeError(error);
  if (!Number.isInteger(seed) || seed < 0 || seed > MAX_MATCH_SEED || !Array.isArray(results)) throw new Error('无效赛程种子或赛果');
  const standings = [];
  let entrants = Array.from({ length: count }, (_, i) => i), index = 0;
  for (const [stageIndex, s] of stages.entries()) {
    const groups = s.system === 'groups' ? s.groups : 1;
    const order = s.partners ? s.partners.map(i => entrants[i]) : entrants.slice();
    const teams = Array.from({ length: entrants.length / s.teamSize }, (_, i) => order.slice(i * s.teamSize, (i + 1) * s.teamSize));
    const individual = individualScore(s);
    const stageSeed = mix(seed, stageIndex + 1);
    const swiss = s.roundRules && s.system === 'swiss';
    const pickMap = s.roundRules && createRoundMapPicker(s, seed);
    const people = new Map(entrants.map(player => [player, {
      player, players: [player], team: player + 1, rank: 0, group: 1, groupRank: 0, qualified: false,
      played: 0, byes: 0, points: 0, score: 0, wins: 0, draws: 0, losses: 0, out: 0,
    }]));
    function regroup(slots, salt) {
      const members = slots.flatMap(id => teams[id]);
      members.sort((a, b) => (s.sampleTeams != null ? people.get(a).played - people.get(b).played : 0)
        || mix(mix(seed, stageIndex + 1), mix(salt, a)) - mix(mix(seed, stageIndex + 1), mix(salt, b)));
      slots.forEach((id, i) => {
        teams[id] = members.slice(i * s.teamSize, (i + 1) * s.teamSize);
        rows[id].players = teams[id];
        const row = rows[id];
        for (const field of ['points', 'score', 'wins', 'draws', 'losses', 'played']) {
          row[field] = teams[id].reduce((sum, p) => sum + people.get(p)[field], 0) / s.teamSize;
        }
      });
    }
    const rows = teams.map((players, i) => ({
      players, team: i + 1, group: i % groups + 1, played: 0, byes: 0, points: 0,
      score: 0, wins: 0, draws: 0, losses: 0, out: 0, groupRank: 0, qualified: false, rank: 0,
    }));
    const ranked = rows.map((_, i) => i);
    if (s.upperDivisor || s.opponentDivisor) {
      const source = id => Math.min(...teams[id].map(p => entrants.indexOf(p)));
      ranked.sort((a, b) => source(a) - source(b));
    }
    if (s.drawRules && groups > 1) {
      shuffled(ranked, drawSeed(stageSeed, 0)).forEach((id, i) => { rows[id].group = i % groups + 1; });
    }
    if (swiss) {
      // 显式搭档按上一阶段平均名次排序，手工调整报名顺序不改变种子来源。
      const position = row => row.players.reduce((sum, p) => sum + entrants.indexOf(p), 0);
      rows.slice().sort((a, b) => position(a) - position(b)).forEach((row, i) => {
        row.swissWins = Number(Boolean(s.swissSeed) && i < rows.length / 2);
        row.swissLosses = Number(Boolean(s.swissSeed) && i >= rows.length / 2);
      });
    }
    if (individual) for (const row of rows) for (const player of row.players) people.get(player).group = row.group;
    // 正式席位和抽签公示必须使用同一轮换顺序。
    function seatOrder(ids, round) {
      const order = ids.slice();
      if (s.rotateSeats && order.length > 1) order.push(...order.splice(0, (round - 1) % order.length));
      return order;
    }
    // 先锁定整轮不重叠的对阵，再生成快照。后续小局和断点重建均不重抽。
    function drawTeams(round, tables, byes, bands) {
      if (s.partnerMode === 'game' && s.teamSize > 1) {
        const pools = bands ?? tables.flatMap(({ ids }) => swiss ? [...Map.groupBy(ids, id => rows[id].swissWins).values()] : [ids]);
        pools.forEach((pool, i) => { if (pool.length > 1) regroup(pool, round * 1000 + 500 + i); });
      }
      return {
        tables: tables.map(({ ids, bracket }) => ({ ...(bracket && { bracket }),
          ...(swiss && { record: [...new Set(ids.map(id => rows[id].swissWins + '-' + rows[id].swissLosses))].join(' / ') }),
          teams: seatOrder(ids, round).map(id => teams[id].slice()) })),
        byes: byes.map(id => teams[id].slice()),
      };
    }
    const schedule = pairings(s, rows, stageSeed, (round, pools) => {
      if (individual && s.partnerMode === 'round' && s.teamSize > 1) {
        for (const [pool, slots] of pools.entries()) {
          if (slots.length > 1) regroup(slots.slice(), round * 1000 + pool);
        }
      }
    }, drawTeams, ranked, teams);
    function advanceSchedule(order) {
      const byes = rows.map(row => row.byes);
      const next = schedule.next(order);
      if (individual) rows.forEach((row, id) => {
        if (swiss) for (const player of teams[id]) {
          Object.assign(people.get(player), { swissWins: row.swissWins, swissLosses: row.swissLosses });
        }
        if (row.out) for (const player of teams[id]) people.get(player).out ||= row.out;
        const delta = row.byes - byes[id];
        if (delta > 0) for (const player of teams[id]) {
          const person = people.get(player);
          person.byes += delta;
          if (s.system === 'swiss') person.points += 3 * delta;
        }
      });
      return next;
    }
    let next = advanceSchedule(), pending = null, seriesIndex = 0, gameInSeries = 0, finishSeries;
    while (!next.done) {
      const { round, ids, bracket, table } = next.value;
      const bestOf = next.value.bestOf ?? (s.roundRules && bracket ? s.bestOf ?? 5 : 1);
      if (!gameInSeries) seriesIndex++;
      let restore = () => {};
      if (individual && s.teamSize > 1 && s.partnerMode === 'game' && !next.value.sheet) {
        // 循环赛和小组赛只在本局交换队友，下一局恢复签表席位。
        // 淘汰赛保留本局组合，以免已淘汰选手重新入场。
        if (s.system === 'league' || s.system === 'groups') {
          const original = ids.map(id => teams[id].slice());
          restore = () => ids.forEach((id, i) => {
            teams[id] = original[i];
            rows[id].players = teams[id];
          });
        }
        // 一场系列赛内保留对阵双方，瑞士轮跨组配对时不得交换不同战绩的选手。
        if (!gameInSeries && !(s.drawRules && ['final', 'reset'].includes(bracket))) {
          const pools = swiss ? Map.groupBy(ids, id => rows[id].swissWins).values() : [ids];
          for (const pool of pools) if (pool.length > 1) regroup(pool.slice(), index + 1);
        }
      }
      const seatIds = seatOrder(ids, round);
      const fixture = makeFixture(s, teams, seatIds, stageIndex, round, index, seed);
      if (pickMap) fixture.map = pickMap(bracket ? seriesIndex : round, index);
      if (s.roundRules && (bracket || swiss)) {
        if (!gameInSeries) finishSeries = createSeries(seatIds, bestOf);
        Object.assign(fixture, { seriesIndex, gameInSeries: ++gameInSeries, bestOf });
        if (swiss) fixture.swissRecord = next.value.swissRecord;
      }
      if (s.drawRules) {
        const fixed = s.fixedBracket && bracket && !s.melee;
        const draw = { seed: drawSeed(stageSeed, fixed ? 1 : round), system: s.system,
          ...(fixed && { fixedBracket: true }) };
        if (next.value.sheet && (!gameInSeries || gameInSeries === 1)
          && (index === 0 || results[index - 1]?.stageIndex !== stageIndex || results[index - 1]?.round !== round)) {
          Object.assign(draw, next.value.sheet);
        }
        if (round === 1 && (s.upperDivisor || s.opponentDivisor)) {
          draw.divisor = s.upperDivisor ?? s.opponentDivisor;
          draw.ranking = entrants.slice();
        }
        if (s.partnerMode === 'game' || s.partnerMode === 'round') draw.partners = s.partnerMode;
        fixture.draw = draw;
      }
      if (bracket) fixture.bracket = bracket;
      if (table) fixture.table = table;
      if (groups > 1) fixture.group = rows[ids[0]].group;
      if (index >= results.length) {
        pending ??= fixture;
        if (!upcoming || (currentRound || s.system === 'swiss') && pending.round !== round) break;
        upcoming.push(fixture);
        restore();
        // 淘汰签表等待上一局的晋级者。瑞士轮只公开当前轮，其余固定赛程可预览到阶段末。
        if (isKnockout(s) || swiss || !currentRound && s.roundRules && (s.sampleTeams || s.gamesPerRound)) break;
        // 只预排当前轮。混战抽选仅依赖出场数，更新临时出场数即可，无需虚构比分。
        if (currentRound && s.system === 'ranking') {
          for (const id of seatIds) {
            rows[id].played++;
            for (const p of teams[id]) people.get(p).played++;
          }
        }
        index++;
        next = advanceSchedule();
        continue;
      }
      const game = results[index++];
      if (Object.keys(fixture).some(field => JSON.stringify(game[field]) !== JSON.stringify(fixture[field]))) {
        throw new Error('已完成的对局与当前签表不符');
      }
      const order = settle(rows, seatIds, game, s);
      if (individual) {
        const placed = teamPlacements(game, s.placementPoints);
        seatIds.forEach((id, i) => {
          const placement = placed.get(i + 1);
          for (const player of teams[id]) {
            const person = people.get(player);
            person.played++;
            person.points += placement.points;
            person[placement.outcome]++;
            person.score += game.scores[game.players.indexOf(player)];
            if (s.melee) (person.placements ??= []).push({
              index: game.index, round: game.round, rank: placement.rank, points: placement.points,
            });
          }
        });
        restore();
        rows.forEach((row, id) => {
          for (const field of ['points', 'score', 'wins', 'draws', 'losses', 'played']) {
            row[field] = teams[id].reduce((sum, player) => sum + people.get(player)[field], 0) / s.teamSize;
          }
        });
      }
      if (gameInSeries) {
        const finalOrder = finishSeries(teamPlacements(game, s.placementPoints));
        if (!finalOrder) continue;
        gameInSeries = 0;
        next = advanceSchedule(finalOrder);
      } else next = advanceSchedule(order);
    }
    // 分组赛优先比较组内名次，保证每个组的第一名排在所有组的第二名之前。
    if (groups > 1) for (let i = 1; i <= groups; i++) {
      rows.filter(row => row.group === i).sort(ranking).forEach((row, j) => { row.groupRank = j + 1; });
    }
    const target = swiss && s.swissWinsRequired;
    const compare = (a, b) => {
      if (target && a.swissWins === target && b.swissWins === target) return a.swissLosses - b.swissLosses;
      return (swiss ? swissRanking : ranking)(a, b);
    };
    const advance = s.roundRules && stageIndex === stages.length - 1 && !target ? (individual ? 1 : s.teamSize) : s.advance || entrants.length;
    function place(list, size) {
      list.forEach((row, i) => {
        row.qualified = target ? row.swissWins === target : !pending && (i + 1) * size <= advance;
        const prior = list[i - 1];
        row.rank = target && row.qualified && prior?.qualified && row.swissLosses === prior.swissLosses ? prior.rank : i + 1;
      });
    }
    rows.sort((a, b) => (b.out || Infinity) - (a.out || Infinity) || a.groupRank - b.groupRank || compare(a, b));
    place(rows, s.teamSize);
    if (individual) {
      const comparePeople = (a, b) => (b.out || Infinity) - (a.out || Infinity)
        || compare({ ...a, team: a.player }, { ...b, team: b.player });
      const individualRows = [...people.values()];
      if (groups > 1) for (let group = 1; group <= groups; group++) {
        individualRows.filter(person => person.group === group).sort(comparePeople)
          .forEach((person, i) => { person.groupRank = i + 1; });
      }
      individualRows.sort((a, b) => (b.out || Infinity) - (a.out || Infinity)
        || a.groupRank - b.groupRank || comparePeople(a, b));
      individualRows.forEach(person => {
        person.team = person.player + 1;
        person.players = [person.player];
      });
      place(individualRows, 1);
      standings.push({ stageIndex, rows: individualRows, complete: !pending });
      if (pending) return { pending, standings };
      entrants = individualRows.filter(row => row.qualified).flatMap(row => row.players);
    } else {
      standings.push({ stageIndex, rows, complete: !pending });
      if (pending) return { pending, standings };
      entrants = rows.filter(row => row.qualified).flatMap(row => row.players);
    }
  }
  if (index !== results.length) throw new Error('赛程结束后仍有额外赛果');
  return { pending: null, standings };
}

/** 未启用队友扩展的游戏保持原有赛程语义。 */
function stageOptions(stages, allowPartners) {
  if (!Array.isArray(stages)) return stages;
  if (allowPartners) {
    // 新字段表示整届采用轮次规则；无任何标记的历史签表仍用旧算法。
    const draw = stages.some(usesDraw);
    if (!stages.some(hasRoundSettings) || stages.every(s => s?.roundRules && (!draw || s.drawRules))) return stages;
    return stages.map(s => s && typeof s === 'object' ? { ...s, roundRules: true, ...(draw && { drawRules: true }) } : s);
  }
  return stages.map(stage => {
    if (!stage || typeof stage !== 'object') return stage;
    const { partnerMode, partners, sampleTeams, roundRules, drawRules, upperDivisor, opponentDivisor, ...legacy } = stage;
    return legacy;
  });
}

export function stagedError(stages, count, maxSeats = MAX_REPLAY_PLAYERS, allowPartners = false) {
  return validate(stageOptions(stages, allowPartners), count, maxSeats, allowPartners);
}

export function stagedGameCount(stages, count, maxSeats = MAX_REPLAY_PLAYERS, allowPartners = false) {
  stages = stageOptions(stages, allowPartners);
  const error = validate(stages, count, maxSeats, allowPartners);
  if (error) throw new RangeError(error);
  let total = 0;
  for (const stage of stages) {
    total += gameLimit(stage, count / stage.teamSize);
    count = stage.advance || count;
  }
  return total;
}

export function stagedSchedule(stages, count, seed, results, maxSeats = MAX_REPLAY_PLAYERS, allowPartners = false) {
  return trace(stageOptions(stages, allowPartners), count, seed, results, maxSeats, null, allowPartners).pending;
}

/** 在独立签表中预览当前阶段确定的对阵。 */
export function stagedUpcoming(stages, count, seed, results, maxSeats = MAX_REPLAY_PLAYERS, allowPartners = false) {
  const upcoming = [];
  trace(stageOptions(stages, allowPartners), count, seed, results, maxSeats, upcoming, allowPartners);
  return upcoming;
}

export function stagedStandings(stages, count, seed, results, maxSeats = MAX_REPLAY_PLAYERS, allowPartners = false) {
  return trace(stageOptions(stages, allowPartners), count, seed, results, maxSeats, null, allowPartners).standings;
}

/** 编程窗口仅查询当前轮。瑞士轮与淘汰赛的整轮对阵保存在首场的 draw.tables。 */
export function stagedRound(stages, count, seed, results, maxSeats) {
  const fixtures = [];
  trace(stageOptions(stages, true), count, seed, results, maxSeats, fixtures, true, true);
  return fixtures;
}
