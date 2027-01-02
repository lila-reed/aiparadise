import { drawSeed, shuffled } from '../shared/tournament_draw.js';
import { createRoundMapPicker } from '../shared/tournament_maps.js';
import { MAX_MATCH_SEED, MAX_REPLAY_PLAYERS, MAX_TOURNAMENT_PLAYERS } from "../../match_protocol.js";
import { stagedSchedule, stagedGameCount, stagedError, stagedStandings } from "./ra2_stages.js";
import { RA2_MAX_SEATS } from "./ra2_protocol.js";
import { addTeamResult, placementError, teamPlacements } from './ra2_melee.js';

/** 可用比赛形式以及每队连续占用的报名位数量。 */
export const RA2_FORMATS = Object.freeze({
  duel: Object.freeze({ name: "单挑", minPlayers: 2, maxPlayers: 2, teamSize: 1 }),
  melee: Object.freeze({ name: "混战", minPlayers: 3, maxPlayers: 8, teamSize: 1 }),
  pairs: Object.freeze({ name: "搭档混战", minPlayers: 6, maxPlayers: 8, teamSize: 2 }),
  team2: Object.freeze({ name: "2v2", minPlayers: 4, maxPlayers: 4, teamSize: 2 }),
  team3: Object.freeze({ name: "3v3", minPlayers: 6, maxPlayers: 6, teamSize: 3 }),
  team4: Object.freeze({ name: "4v4", minPlayers: 8, maxPlayers: 8, teamSize: 4 }),
});

/** 可选比赛系列名称。 */
export const RA2_SERIES = Object.freeze({ single: "单场", league: "联赛", cup: "杯赛", stages: "多阶段" });
const MAX_FIXTURES = 256;

/** @typedef {{ format: keyof typeof RA2_FORMATS, series: keyof typeof RA2_SERIES, rounds: number, maps: string[], slots: Array<{ country: string, position: number }> }} Ra2Rules */
/** @typedef {{ index: number, round: number, stage: string, players: number[], teams: number[], seed: number, map: string }} Ra2Fixture */
/** @typedef {Ra2Fixture & { winnerTeam: number | null, ranks: number[], scores: number[] }} Ra2Result */

/** 混战全员同场。循环或淘汰组队赛可报名多支队伍，每次只下场两队。 */
export function ra2Limits(format, series) {
  if (series === "stages") return { min: 2, max: MAX_TOURNAMENT_PLAYERS, minRounds: 1, maxRounds: 1 };
  const group = RA2_FORMATS[format];
  const multi = format === "melee" || format === "pairs";
  return {
    min: group.minPlayers,
    max: series === "single" || multi ? group.maxPlayers : group.teamSize === 1 ? RA2_MAX_SEATS : MAX_REPLAY_PLAYERS,
    minRounds: series === "league" && format === "melee" ? 2 : 1,
    maxRounds: series === "league" ? multi ? 5 : 3 : 1,
  };
}

/** 预告合法赛程的总局数，与淘汰顺序、地图抽签无关。 */
export function ra2GameCount(rules, count) {
  if (rules.series === "stages") return stagedGameCount(rules.stages, count);
  if (rules.series === "single") return 1;
  const teams = count / RA2_FORMATS[rules.format].teamSize;
  const multi = rules.format === "melee" || rules.format === "pairs";
  if (rules.series === "cup") return multi ? Math.ceil(Math.log2(teams)) : teams - 1;
  return rules.rounds * (multi ? 1 : teams * (teams - 1) / 2);
}

/** 检查规则自身的类型和轮数边界。 */
function rulesError(rules) {
  if (!rules || typeof rules !== "object") return "赛程规则无效。";
  if (!Object.hasOwn(RA2_FORMATS, rules.format)) return "比赛形式无效。";
  if (!Object.hasOwn(RA2_SERIES, rules.series)) return "赛制无效。";
  if (!Array.isArray(rules.maps) || rules.maps.length === 0 || rules.maps.some(map => typeof map !== "string" || !map.trim())) return "地图池必须是非空字符串数组。";
  if (!Array.isArray(rules.slots) || rules.slots.some(slot => !slot || typeof slot.country !== "string" || !Number.isInteger(slot.position) || slot.position < -1)) return "出生位配置无效。";
  if (!Number.isInteger(rules.rounds)) return "轮数必须是整数。";
  if (rules.series === "single" && rules.rounds !== 1) return "单场赛制只能设置1轮。";
  if (rules.series === "league") {
    if (rules.mapPlan && (rules.mapPlan.length > rules.rounds || rules.mapPlan.some(id => id !== '' && !rules.maps.includes(id)))) return '指定地图必须属于本阶段地图池且不得超过轮次。';
    const { minRounds: min, maxRounds: max } = ra2Limits(rules.format, rules.series);
    if (rules.rounds < min || rules.rounds > max) return `联赛轮数必须为${min}至${max}轮。`;
  }
  if (rules.series === "cup" && rules.rounds !== 1) return "单败淘汰赛固定设置为1轮，实际赛程会持续至决出冠军。";
  return null;
}

/** 返回报名人数或规则的中文错误信息，合法时返回 null。 */
export function ra2RosterError(rules, count) {
  const invalid = rulesError(rules);
  if (invalid) return invalid;
  if (!Number.isInteger(count) || count < 1) return "报名人数必须是正整数。";
  if (rules.placementPoints !== undefined && (rules.series !== 'league' || !['pairs', 'melee'].includes(rules.format))) {
    return '名次积分只适用于混战联赛，多阶段请在阶段内设置。';
  }
  if (rules.series === "stages") return stagedError(rules.stages, count);
  const format = RA2_FORMATS[rules.format];
  const { min, max } = ra2Limits(rules.format, rules.series);
  if (rules.series === "single" && (count < min || count > max)) return `${format.name}单场需要${min === max ? min : min + " 至 " + max}名选手。`;
  if (count > max) return `此赛制最多允许${max}名选手。`;
  if (rules.format === "pairs" && count !== 6 && count !== 8) return "搭档混战需要 6 或 8 名选手，组成三队或四队。";
  if (rules.format === "duel" && rules.series !== "single" && count < 2) return "单挑联赛或淘汰赛至少需要2名选手。";
  if (rules.format === "melee" && count < 3) return "混战至少需要3名选手。";
  if (rules.format !== "duel" && rules.format !== "melee" && (count < format.teamSize * 2 || count % format.teamSize !== 0)) return `${format.name}需要至少两支完整队伍，报名人数须为${format.teamSize}的倍数。`;
  if (rules.slots.length < count) return "出生位配置数量少于报名人数。";
  return placementError(rules.placementPoints, count / format.teamSize);
}

/** 将种子与场次序号混合，生成可复现的 uint32 值。 */
function mix(seed, salt) {
  let value = (seed ^ salt) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d) >>> 0;
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

/** 返回一个全局队伍包含的报名下标。 */
function playersForTeam(rules, team) {
  const size = RA2_FORMATS[rules.format].teamSize;
  return Array.from({ length: size }, (_, index) => team * size + index);
}

/** 把全局队伍映射到本局局内队号，并生成稳定地图和种子。 */
function makeFixture(rules, seed, round, stage, teamIds, index) {
  const players = [];
  const teams = [];
  teamIds.forEach((teamId, localIndex) => {
    for (const player of playersForTeam(rules, teamId)) {
      players.push(player);
      teams.push(localIndex + 1);
    }
  });
  const matchSeed = mix(seed >>> 0, Math.imul(index + 1, 0x9e3779b1) >>> 0);
  return { index, round, stage, players, teams, seed: matchSeed, map: rules.maps[mix(matchSeed, 0xa5a5a5a5) % rules.maps.length] };
}

/** 按稳定身份匹配既有结算记录。 */
function findResult(results, fixture) {
  return results.find(result => result.index === fixture.index && result.round === fixture.round && result.seed === fixture.seed && result.map === fixture.map
    && JSON.stringify(result.players) === JSON.stringify(fixture.players) && JSON.stringify(result.teams) === JSON.stringify(fixture.teams));
}

/** 计算本局局内队伍的名次和聚合战果分。 */
function teamResults(result, teamIds, seed, placementPoints) {
  const placements = teamPlacements(result, placementPoints);
  return teamIds.map((globalTeam, localIndex) => {
    const placement = placements.get(localIndex + 1);
    const rank = placements.size === 2 && result.winnerTeam == null ? Math.min(...result.ranks) : placement.rank;
    return { globalTeam, ...placement, rank, tie: mix(seed, globalTeam + 1) };
  });
}

/** 按局内队号对应全局队伍，并用成绩与种子打破淘汰晋级平分。 */
function orderedTeams(result, teamIds, seed, placementPoints) {
  return teamResults(result, teamIds, seed, placementPoints).sort((a, b) => a.rank - b.rank || b.kills - a.kills || a.tie - b.tie);
}

/** 普通杯赛每局后半数出局。晋级与中场改稿邀请使用相同的平局判定和队伍编号。 */
function cupOrder(result, teams) {
  return orderedTeams(result, teams, result.seed).map(row => row.globalTeam);
}

export function ra2CupEliminated(rules, games) {
  const size = RA2_FORMATS[rules.format].teamSize;
  const eliminated = new Set();
  for (const game of games) {
    const teams = [...new Set(game.players.map(player => Math.floor(player / size)))];
    for (const id of cupOrder(game, teams).slice(Math.ceil(teams.length / 2))) {
      for (const player of playersForTeam(rules, id)) eliminated.add(player);
    }
  }
  return eliminated;
}

/** 构造联赛场次，除两种混战外每支队伍分别对阵其他队伍。 */
export function leagueFixtures(rules, count, seed) {
  const size = RA2_FORMATS[rules.format].teamSize;
  const numberOfTeams = count / size;
  const fixtures = [];
  const pick = rules.roundRules && createRoundMapPicker(rules, seed);
  const add = fixture => {
    if (rules.drawRules) {
      fixture.draw = { seed: drawSeed(seed, fixture.round) };
      const previous = fixtures.at(-1);
      fixture.table = previous?.round === fixture.round ? previous.table + 1 : 1;
    }
    if (pick) fixture.map = pick(fixture.round, fixture.index);
    fixtures.push(fixture);
  };
  if (rules.format !== "melee" && rules.format !== "pairs") {
    for (let round = 1; round <= rules.rounds; round++) {
      const pairings = [];
      for (let first = 0; first < numberOfTeams; first++) {
        for (let second = first + 1; second < numberOfTeams; second++) {
          const teams = round % 2 ? [first, second] : [second, first];
          pairings.push(teams);
        }
      }
      const order = pairings.map((_, i) => i);
      for (const i of rules.drawRules ? shuffled(order, drawSeed(seed, round)) : order) {
        add(makeFixture(rules, seed, round, `第${round}轮`, pairings[i], fixtures.length));
      }
    }
    return fixtures;
  }
  for (let round = 1; round <= rules.rounds; round++) {
    const teams = Array.from({ length: numberOfTeams }, (_, team) => team);
    add(makeFixture(rules, seed, round, `第${round}轮`, rules.drawRules ? shuffled(teams, drawSeed(seed, round)) : teams, fixtures.length));
  }
  return fixtures;
}

/** 逐阶段模拟单败淘汰，并返回当前阶段最早尚未结算的一场。 */
function nextCupFixture(rules, count, seed, results) {
  let alive = Array.from({ length: count / RA2_FORMATS[rules.format].teamSize }, (_, team) => team);
  let index = 0;
  for (let round = 1; alive.length > 1 && index < MAX_FIXTURES; round++) {
    const pending = [];
    const stage = alive.length === 2 ? "决赛" : alive.length <= 4 ? "半决赛" : `第${round}轮`;
    if (rules.format === "melee" || rules.format === "pairs") {
      const fixture = makeFixture(rules, seed, round, stage, alive, index++);
      const result = findResult(results, fixture);
      if (!result) return fixture;
      pending.push(...cupOrder(result, alive).slice(0, Math.ceil(alive.length / 2)));
    } else {
      // 首轮补齐到下一轮的二次幂签位，避免同一支队伍连续轮空。
      const playing = 2 * (alive.length - 2 ** (Math.ceil(Math.log2(alive.length)) - 1));
      for (let position = 0; position < playing; position += 2) {
        const group = alive.slice(position, position + 2);
        const fixture = makeFixture(rules, seed, round, stage, group, index++);
        const result = findResult(results, fixture);
        if (!result) return fixture;
        pending.push(cupOrder(result, group)[0]);
      }
      pending.push(...alive.slice(playing));
    }
    alive = pending;
  }
  return null;
}

/** 返回下一场赛程，所有应赛场次结束后返回 null。 */
export function ra2Schedule(rules, count, seed, results) {
  const invalid = ra2RosterError(rules, count);
  if (invalid) throw new RangeError(invalid);
  if (!Number.isInteger(seed) || seed < 0 || seed > MAX_MATCH_SEED) throw new RangeError("种子必须是uint32整数。");
  if (!Array.isArray(results)) throw new TypeError("结算记录必须是数组。");
  if (results.length >= MAX_FIXTURES) return null;
  if (rules.series === "stages") return stagedSchedule(rules.stages, count, seed, results);
  if (rules.series === "cup") return nextCupFixture(rules, count, seed, results);
  if (rules.series === "single") {
    if (results.length) return null;
    const teams = Array.from({ length: count / RA2_FORMATS[rules.format].teamSize }, (_, team) => team);
    return makeFixture(rules, seed, 1, "决赛", teams, 0);
  }
  return leagueFixtures(rules, count, seed).find(fixture => !findResult(results, fixture)) || null;
}

/** 根据小组结算聚合选手战绩并返回稳定排名。 */
export function ra2Standings(rules, count, results, seed = 0) {
  if (rules.series === "stages") {
    const stage = stagedStandings(rules.stages, count, seed, results).filter(s => s.rows.length).at(-1);
    return (stage?.rows ?? []).flatMap(row => row.players.map(player => ({ ...row, player })));
  }
  const invalid = ra2RosterError(rules, count);
  if (invalid) throw new RangeError(invalid);
  if (!Array.isArray(results)) throw new TypeError("结算记录必须是数组。");
  const teamSize = RA2_FORMATS[rules.format].teamSize;
  const teams = Array.from({ length: count / teamSize }, (_, team) => ({ team: team + 1, rank: 0, played: 0, wins: 0, draws: 0, losses: 0, points: 0, score: 0, cupRound: 0, cupRank: Infinity }));
  for (const result of results) {
    if (!result || !Array.isArray(result.players) || !Array.isArray(result.teams) || !Array.isArray(result.ranks) || !Array.isArray(result.scores)
      || result.players.length !== result.teams.length || result.players.length !== result.ranks.length || result.players.length !== result.scores.length) throw new TypeError("结算字段必须与本局选手等长。");
    const localTeamIds = [...new Set(result.teams)].sort((a, b) => a - b);
    const globalTeamIds = localTeamIds.map(local => {
      const seat = result.teams.indexOf(local);
      return Math.floor(result.players[seat] / teamSize);
    });
    const seats = orderedTeams(result, globalTeamIds, result.seed, rules.placementPoints);
    for (const row of seats) {
      const team = teams[row.globalTeam];
      if (!team || !Number.isInteger(row.rank) || row.rank < 1 || !Number.isFinite(row.kills)) throw new TypeError("结算队伍、名次或战果分无效。");
      addTeamResult(team, row, result, rules.format === "melee" || rules.format === "pairs");
      if (rules.series === "cup") {
        if (result.round > team.cupRound) {
          team.cupRound = result.round;
          // 与实际晋级复用同一顺序，平局的决赛也只有一位冠军。
          team.cupRank = seats.indexOf(row) + 1;
        }
      }
    }
  }
  let ordered;
  if (rules.series === "cup") {
    ordered = [...teams].sort((a, b) => b.cupRound - a.cupRound || a.cupRank - b.cupRank || b.score - a.score || a.team - b.team);
  } else {
    ordered = [...teams].sort((a, b) => b.points - a.points || b.wins - a.wins || b.score - a.score || a.team - b.team);
  }
  ordered.forEach((team, index) => {
    const previous = ordered[index - 1];
    const same = previous && (rules.series === "cup"
      ? team.cupRound === previous.cupRound && team.cupRank === previous.cupRank && team.score === previous.score
      : team.points === previous.points && team.wins === previous.wins && team.score === previous.score);
    team.rank = same && !rules.roundRules ? previous.rank : index + 1;
  });
  const standings = [];
  for (const team of ordered) {
    for (const player of playersForTeam(rules, team.team - 1)) standings.push({ player, ...team });
  }
  return standings.sort((a, b) => a.rank - b.rank || a.player - b.player).map(({ cupRound, cupRank, ...row }) => row);
}
