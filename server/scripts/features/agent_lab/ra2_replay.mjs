import {
  RA2_ALLIED_COUNTRIES, RA2_COUNTRIES, RA2_GAME, RA2_RANDOM_POSITION, RA2_REPLAY_VERSION,
} from '../../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { ra2Terrain } from './ra2_orders.mjs';
import { RA2_TIMEOUT_RULES, ra2RemainingValues, ra2DestructionTracker, ra2TimeoutPlacings } from './ra2_timeout.mjs';

const SAMPLE_INTERVAL = 600;
const EVENT_TYPES = new Set([
  'production:placed', 'production:delivered', 'unit:destroyed', 'unit:deployed', 'player:defeated',
  'building:captured', 'building:sold', 'building:infiltrated', 'ability:launched', 'ability:impact', 'bridge:collapsed',
]);

/** 队伍最后一个成员被淘汰时才出局。同帧出局并列，未决局仍存活的队伍并列第一。 */
export function ra2Ranks(teams, eliminatedAt, winnerTeam) {
  const out = new Map();
  teams.forEach((team, i) => out.set(team, Math.max(out.get(team) ?? -1, eliminatedAt[i] ?? Infinity)));
  const ahead = (a, b) => a !== b && (a === winnerTeam || (b !== winnerTeam && out.get(a) > out.get(b)));
  return teams.map(team => 1 + [...out.keys()].filter(other => ahead(other, team)).length);
}

/** 从各家录像观察提取可比较的经济、产能和部队存量，不把任何引擎对象传给 Agent。 */
function sample(game, id, positions) {
  const { info: { economy: e }, rows } = game.observe(id).query();
  const units = {};
  for (const row of rows) {
    if (row.owner !== id) continue;
    units[row.type] = (units[row.type] ?? 0) + 1;
    positions.push({ player: id, id: row.id, type: row.type, x: row.x, y: row.y, hp: row.hp, maxHp: row.maxHp });
  }
  return {
    player: id, credits: e.credits, income: e.harvested + e.passiveIncome, supply: e.supply, demand: e.demand,
    kills: e.killed, built: e.built, units,
  };
}

/** 同时核对报名约束、联机房间实际抽签结果和录像头，防止错配同图同种子的另一局。 */
export function matchesRa2Room(file, roster, options, map, expectedCompetition, enabled) {
  const { seats, seed } = options;
  if (file.kind !== 'replay' || file.seed !== seed || file.launch.map.name !== (map.name ?? options.map) || file.launch.map.hash !== map.hash
    || file.bots.length !== roster.length || roster.length !== seats.length
    || new Set(roster.map(s => s.position)).size !== seats.length) return false;
  const recorded = file.launch.options;
  if ((recorded.mode ?? 'standard') !== (options.gameMode ?? 'standard')) return false;
  const expected = enabled ?? options.mods ?? [];
  if (enabled && enabled.length !== file.launch.enabled?.length) return false;
  if (expected.some(id => !file.launch.enabled?.includes(id))) return false;
  if (expected.includes('ww:yr') !== (recorded.yr === '1')) return false;
  if (recorded.teams !== roster.map(s => s.team).join(',') || recorded.sides !== roster.map(s => s.country).join(',')
    || recorded.slots !== roster.map(s => s.position).join(',')) return false;
  if (expectedCompetition && file.competition === undefined) return false;
  if (file.competition !== undefined) {
    const competition = file.competition;
    if (!competition || typeof competition !== 'object' || typeof competition.gameId !== 'string'
      || typeof competition.roomId !== 'string' || !Array.isArray(competition.seats)
      || competition.seats.length !== roster.length
      || competition.seats.some((seat, index) => seat.player !== (roster[index].player ?? index + 1) || seat.position !== roster[index].position
        || seat.team !== roster[index].team || seat.country !== roster[index].country)) return false;
    if (expectedCompetition) {
      if (competition.gameId !== expectedCompetition.gameId || competition.roomId !== expectedCompetition.roomId) return false;
      for (let i = 0; i < expectedCompetition.seats.length; i++) {
        const expected = expectedCompetition.seats[i], actual = competition.seats[i];
        if (actual.seat !== expected.seat || actual.player !== expected.player || actual.entryId !== expected.entryId
          || actual.identity?.username !== expected.identity?.username || actual.identity?.nickname !== expected.identity?.nickname) return false;
      }
    }
  }
  return roster.every(({ country, position, team }, i) => {
    const requested = seats[i];
    if (file.bots[i] !== (requested.bot ?? 'manual') || team !== requested.team
      || !Number.isInteger(position) || position < 0 || position >= map.players
      || (requested.position !== RA2_RANDOM_POSITION && requested.position !== position)
      || typeof country !== 'string' || country.startsWith('?')
      || (country === 'yuricountry' && recorded.yr !== '1')
      || (!Object.hasOwn(RA2_COUNTRIES, country) && !(options.mods?.length && /^[a-z0-9_:-]{1,64}$/i.test(country)))) return false;
    if (requested.country === '?allies') return RA2_ALLIED_COUNTRIES.includes(country);
    if (requested.country === '?soviet') return !RA2_ALLIED_COUNTRIES.includes(country) && country !== 'yuricountry';
    return requested.country === '?' || requested.country === country;
  });
}

/** 仅在本局结束后重演服务器签发的输入记录。引擎逐个检查校验点和终态，全程不加载参赛控制器。 */
export function reviewRa2(kit, live, options) {
  const { roster, recording, faults, world, competition } = live;
  const file = kit.records.readRecord(recording);
  if (!matchesRa2Room(file, roster, options, kit.maps.get(options.map), competition, live.enabled)) throw new Error('返回的录像与对战房间不匹配');
  const teams = roster.map(s => s.team);
  const metrics = roster.map(() => ({ accepted: 0, rejected: 0, losses: 0, structures: 0, units: 0, defeatedAt: null }));
  const events = [], samples = [];
  let destruction, timeoutSnapshot;
  const timeoutRule = RA2_TIMEOUT_RULES.includes(options.timeoutRule) ? options.timeoutRule : 'draw';
  const inputs = kit.records.openRecord(file).data.input.runs;
  const game = kit.localMatch(world.packs, world.id, file.seed, false, {
    file,
    audit({ tick, decisions, events: changes }) {
      if (timeoutSnapshot) return;
      for (const d of decisions) {
        const m = metrics[d.playerId - 1];
        if (d.rejected) {
          m.rejected++;
          events.push({ tick, player: d.playerId, kind: 'rejected', reason: d.rejected, sequence: d.sequence });
        } else m.accepted++;
      }
      for (const { type, data } of changes) {
        destruction?.event(type, data);
        if (!EVENT_TYPES.has(type)) continue;
        const { owner, unit, x, y, entity, ability, previous } = data;
        const m = metrics[owner - 1];
        if (!m) continue;
        if (type === 'unit:destroyed') m.losses++;
        // 保留旧版 produced 合计，按两种生产事件独立统计建造与出兵。
        if (type === 'production:placed') m.structures++;
        if (type === 'production:delivered') m.units++;
        if (type === 'player:defeated') m.defeatedAt = tick;
        events.push({ tick, player: owner, kind: type, unit: unit ?? ability, x, y, entity, previous });
      }
    },
  });
  try {
    if (options.timeoutRule === 'destroyed') {
      destruction = ra2DestructionTracker(game.overview().query().rows, game.rules.units, game.players, teams);
    }
    function capture() {
      const positions = [];
      const players = game.players.map(id => sample(game, id, positions));
      samples.push({ tick: game.nextTick, players, positions });
    }
    capture();
    while (!game.ended) {
      const untilLimit = game.nextTick < options.maxTicks ? options.maxTicks - game.nextTick : Infinity;
      game.advance(Math.min(SAMPLE_INTERVAL, file.end - game.nextTick, untilLimit));
      // 联机终局请求存在传输延迟，按上限帧取分，再继续校验完整录像。
      if (game.nextTick === options.maxTicks && !Object.keys(faults).length
        && !game.observe(game.players[0]).query().info.outcome) {
        timeoutSnapshot = {
          // 赛后胜负、杀敌、经济、用时都以同一帧为准，原生录像仍完整保存。
          economy: game.players.map(id => ({ ...game.observe(id).query().info.economy })),
          values: timeoutRule === 'remaining' ? ra2RemainingValues(game.overview().query().rows, game.rules.units, game.players)
            : timeoutRule === 'destroyed' ? [...destruction.values] : undefined,
        };
      }
      if (!timeoutSnapshot || game.nextTick <= options.maxTicks) capture();
    }
    const results = game.results();
    const outcome = timeoutSnapshot ? null : results[0].outcome;
    const stats = results.map(({ economy }, index) => {
      const e = timeoutSnapshot?.economy[index] ?? economy;
      return {
        ...metrics[index], produced: metrics[index].structures + metrics[index].units,
        income: e.harvested + e.passiveIncome, kills: e.killed, built: e.built,
        lossesUnits: metrics[index].losses,
      };
    });
    let winnerTeam = outcome?.winner ? teams[outcome.winner - 1] : null;
    const eliminated = stats.map(m => m.defeatedAt);
    // 发生故障的席位按第 0 帧出局，双人局立即弃权。队友仍可正常取胜。
    for (const index of Object.keys(faults)) eliminated[Number(index)] = 0;
    if (Object.keys(faults).length) {
      const remaining = [...new Set(teams.filter((_, i) => eliminated[i] == null))];
      if (remaining.length === 1) winnerTeam = remaining[0];
      else if (!remaining.includes(winnerTeam)) winnerTeam = null;
    }
    let ranks = ra2Ranks(teams, eliminated, winnerTeam);
    let timeoutScores;
    // 仅在录像达到限制且引擎尚未判定胜负时应用超时规则。故障仍按原规则处理。
    if (timeoutSnapshot) {
      timeoutScores = timeoutSnapshot.values;
      if (timeoutScores) ({ ranks, winnerTeam } = ra2TimeoutPlacings(teams, timeoutScores));
      // 平局沿用仍存活队伍并列、已淘汰队伍按出局时间排列的规则。
    }
    const summary = {
      mods: file.launch.enabled, map: options.map, title: file.launch.map.title, seed: file.seed,
      tick: timeoutSnapshot ? options.maxTicks : file.end, tickRate: file.tickRate,
      roster, winnerTeam, reason: Object.keys(faults).length ? 'bot-error' : outcome?.reason ?? 'time-limit',
      ranks, scores: stats.map(s => s.kills), stats, botFailures: faults,
      ...(live.decisions ? { decisions: live.decisions } : {}),
      ...(options.gameMode !== undefined ? { gameMode: options.gameMode } : {}),
      timeoutRule, ...(timeoutScores ? { timeoutScores } : {}),
      ...(competition ? { competition } : {}),
    };
    return {
      summary,
      replay: {
        game: RA2_GAME, formatVersion: RA2_REPLAY_VERSION, recording, summary, samples, events,
        board: { passability: ra2Terrain(game.terrain), starts: game.terrain.starts },
        // 输入按需从原生录像解码，避免重复保存整份指令流。
        commandCount: inputs.reduce((n, run) => n + run.batch.commands.length, 0),
      },
    };
  } finally { game.close(); }
}

/** 只投影经过校验的输入，不向模型返回原始存档、快照、路径或源文件。 */
export function reviewCommands(recording) {
  const body = JSON.parse(recording.slice(recording.indexOf('\n') + 1));
  return body.data.input.runs.flatMap(({ batch }) => batch.commands.map(command => {
    const { tick, playerId, sequence, type, payload } = command;
    const { entity, target, type: unit, x, y, lane, count, deployed, fromX, fromY } = payload;
    return { tick, player: playerId, sequence, type, entity, target, unit, x, y, lane, count, deployed, fromX, fromY };
  }));
}
