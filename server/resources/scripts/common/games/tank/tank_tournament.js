import { MAX_MATCH_SEED } from '../../match_protocol.js';
import { shuffleDeck } from '../shared/shuffle.js';
import { TANK_MAX_SEATS } from './tank_protocol.js';

/** 可用赛制及报名范围。组队规模会按人数补齐为 2v2 或 3v3。 */
export const TANK_FORMATS = Object.freeze({
  duel: Object.freeze({ name: "单挑", description: "两名选手一对一交锋，每轮一局。", minPlayers: 2, maxPlayers: 2, maxRounds: 3 }),
  team: Object.freeze({ name: "组队", description: "按报名顺序红蓝交替分队，空位由系统 Bot 补齐。", minPlayers: 2, maxPlayers: TANK_MAX_SEATS, maxRounds: 3 }),
  melee: Object.freeze({ name: "混战", description: "所有选手同场作战，各自为战，最后存活的坦克获胜。", minPlayers: 3, maxPlayers: TANK_MAX_SEATS, maxRounds: 3 }),
  league: Object.freeze({ name: "循环联赛", description: "每轮所有选手两两单挑，按累计积分排名。", minPlayers: 3, maxPlayers: TANK_MAX_SEATS, maxRounds: 2 }),
});

function validateFormat(format, playerCount) {
  if (typeof format !== "string" || !Object.hasOwn(TANK_FORMATS, format)) throw new TypeError("无效的坦克赛制。");
  if (!Number.isInteger(playerCount)) throw new TypeError("报名人数必须是整数。");
  const { minPlayers, maxPlayers } = TANK_FORMATS[format];
  if (playerCount < minPlayers || playerCount > maxPlayers) throw new RangeError("报名人数超出赛制范围。");
}

function validateSeed(seed) {
  if (!Number.isInteger(seed) || seed < 0 || seed > MAX_MATCH_SEED) throw new RangeError("种子必须是 uint32 整数。");
}

function validateRounds(format, rounds) {
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > TANK_FORMATS[format].maxRounds) throw new RangeError("轮数超出赛制范围。");
}

/** 32 位混合函数用于生成可复现且按场次区分的种子。 */
function mixSeed(seed, salt) {
  let value = (seed ^ salt) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d) >>> 0;
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

/** 赛程洗牌只使用比赛种子，和引擎中的地图及补给随机序列独立。 */
function seededShuffle(values, seed) {
  let index = 0;
  return shuffleDeck(values, () => mixSeed(seed, ++index * 0x9e3779b1) / (MAX_MATCH_SEED + 1));
}

function reverseSeats(players, teams) {
  return { players: [...players].reverse(), teams: [...teams].reverse() };
}

function initialFixtures(format, playerCount, seed) {
  if (format === "duel") return [{ players: [0, 1], teams: [0, 1] }];
  if (format === "team") {
    const size = playerCount >= 5 ? 3 : 2;
    const members = [[], []];
    for (let player = 0; player < playerCount; player += 1) members[player % 2].push(player);
    for (const side of members) while (side.length < size) side.push(-1);
    return [{ players: [...members[0], ...members[1]], teams: [...Array(size).fill(0), ...Array(size).fill(1)] }];
  }
  if (format === "melee") {
    const players = seededShuffle(Array.from({ length: playerCount }, (_, index) => index), seed);
    return [{ players, teams: players.map((_, index) => index) }];
  }
  const fixtures = [];
  for (let first = 0; first < playerCount; first += 1) {
    for (let second = first + 1; second < playerCount; second += 1) {
      fixtures.push({ players: [first, second], teams: [0, 1] });
    }
  }
  return fixtures;
}

/**
 * 按赛制产生稳定赛程。第二轮复用种子并交换出生位，第三轮使用独立种子。
 * @param {keyof typeof TANK_FORMATS} format
 * @param {number} playerCount
 * @param {number} seed uint32 初始种子。
 * @param {number} [rounds=1]
 * @returns {Array<{ index: number, round: number, seed: number, players: number[], teams: number[] }>}
 */
export function tankFixtures(format, playerCount, seed, rounds = 1) {
  validateFormat(format, playerCount);
  validateSeed(seed);
  validateRounds(format, rounds);
  const baseFixtures = initialFixtures(format, playerCount, seed);
  const fixtures = [];
  for (let round = 1; round <= rounds; round += 1) {
    baseFixtures.forEach((base, fixtureIndex) => {
      const seating = round === 2 ? reverseSeats(base.players, base.teams) : base;
      let fixtureSeed = mixSeed(seed, (fixtureIndex + 1) * 0x9e3779b1);
      if (round === 3) {
        fixtureSeed = mixSeed(fixtureSeed, 0xa5a5a5a5);
        const firstRoundSeed = mixSeed(seed, (fixtureIndex + 1) * 0x9e3779b1);
        if (fixtureSeed === firstRoundSeed) fixtureSeed = (fixtureSeed + 1) >>> 0;
      }
      fixtures.push({ index: fixtures.length, round, seed: fixtureSeed, players: [...seating.players], teams: [...seating.teams] });
    });
  }
  return fixtures;
}

function validateGames(format, playerCount, games) {
  if (!Array.isArray(games)) throw new TypeError("对局必须是数组。");
  for (const game of games) {
    if (!game || !Number.isInteger(game.index) || game.index < 0 || !Number.isInteger(game.round) || game.round < 1 || game.round > TANK_FORMATS[format].maxRounds
        || !Number.isInteger(game.seed) || game.seed < 0 || game.seed > MAX_MATCH_SEED
        || !Array.isArray(game.players) || !Array.isArray(game.teams) || game.players.length === 0 || game.teams.length !== game.players.length) {
      throw new TypeError("无效的已完成对局。");
    }
    if (!Array.isArray(game.kills) || game.kills.length !== game.players.length || game.kills.some(kill => !Number.isInteger(kill) || kill < 0)) {
      throw new TypeError("击杀数必须是与出生位等长的非负整数数组。");
    }
    if (game.winnerTeam !== null && (!Number.isInteger(game.winnerTeam) || !game.teams.includes(game.winnerTeam))) {
      throw new TypeError("获胜队伍必须匹配本局队号或为平局。");
    }
    const presentPlayers = new Set();
    for (let seat = 0; seat < game.players.length; seat += 1) {
      const player = game.players[seat];
      if (!Number.isInteger(player) || player < -1 || player >= playerCount) throw new TypeError("无效的本局选手出生位。");
      if (format !== "team" && player === -1) throw new TypeError("只有组队赛制允许系统 Bot 补位。");
      if (format === "team" && ![0, 1].includes(game.teams[seat])) throw new TypeError("组队赛只允许红蓝两队。");
      if (!Number.isInteger(game.teams[seat]) || game.teams[seat] < 0) throw new TypeError("无效的本局队号。");
      if (player >= 0 && presentPlayers.has(player)) throw new TypeError("同一选手不能在本局重复入场。");
      if (player >= 0) presentPlayers.add(player);
    }
  }
}

/**
 * 根据已完成对局计算排名。组队模式按全队汇总战绩，每名队员显示相同队伍数据和名次。
 * @param {keyof typeof TANK_FORMATS} format
 * @param {number} playerCount
 * @param {Array<{ index:number, round:number, seed:number, players: number[], teams: number[], winnerTeam: number | null, kills: number[] }>} games
 */
export function tankStandings(format, playerCount, games) {
  validateFormat(format, playerCount);
  validateGames(format, playerCount, games);
  const grouped = format === "team";
  const stats = Array.from({ length: grouped ? 2 : playerCount }, (_, id) =>
    ({ id, played: 0, wins: 0, draws: 0, losses: 0, kills: 0, points: 0, rank: 0 }));
  for (const game of games) {
    const scored = new Set();
    game.players.forEach((player, seat) => {
      const team = game.teams[seat];
      const row = stats[grouped ? team : player];
      // 补位 Bot 的击杀也归入本队，但一局只能给每个队伍记一次胜负和积分。
      row.kills += game.kills[seat];
      if (scored.has(row.id)) return;
      scored.add(row.id);
      row.played++;
      if (game.winnerTeam === null) { row.draws++; row.points++; }
      else if (team === game.winnerTeam) { row.wins++; row.points += 3; }
      else row.losses++;
    });
  }
  const ranked = [...stats].sort((a, b) => b.points - a.points || b.kills - a.kills || a.id - b.id);
  ranked.forEach((row, index) => {
    const previous = ranked[index - 1];
    row.rank = previous && previous.points === row.points && previous.kills === row.kills ? previous.rank : index + 1;
  });
  return Array.from({ length: playerCount }, (_, player) => {
    const { id, ...row } = stats[grouped ? player % 2 : player];
    return { ...row, player, team: grouped ? id : null };
  }).sort((a, b) => a.rank - b.rank || a.player - b.player);
}
