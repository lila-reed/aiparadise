import { teamPlacements } from '../../../resources/scripts/common/games/shared/tournament_melee.js';
import { AgentWorkspace } from './agent_workspace.js';
import { arenaFolder, ArenaMatch } from './arena_match.js';
import { arenaCapacity, type ArenaRecord } from './arena_field.js';
import { MatchArchive, type MatchRecord } from './match_archive.js';
import { matchHistory } from './match_history.js';
import { Ra2CupMatch } from './ra2_cup_match.js';
import { CUP_GAME, type CupRecord } from './ra2_cup_field.js';
import { cupPodium } from '../../../resources/scripts/common/games/ra2/ra2_cup.js';
import { arenaStandings } from '../../../resources/scripts/common/games/shared/arena.js';
import { RA2_SERIES } from '../../../resources/scripts/common/games/ra2/ra2_tournament.js';
import { TANK_FORMATS } from '../../../resources/scripts/common/games/tank/tank_tournament.js';
import { STAGE_SYSTEMS } from '../../../resources/scripts/common/games/shared/tournament_stages.js';
import { SNAKE_BOARDS } from '../../../resources/scripts/common/games/snake01/snake_boards.js';
import { TANK_ARENAS } from '../../../resources/scripts/common/games/tank/tank_protocol.js';

type Game = 'snake01' | 'tank' | 'ra2';
type Outcome = 'wins' | 'draws' | 'losses';
interface Counts { games: number; wins: number; draws: number; losses: number }
interface Group extends Counts { name: string }
interface StageHistory { format: string; rank: number; name: string }
interface History { id: string; name: string; date: string; format: string; rank: number | null; title: boolean; stages?: StageHistory[] }
export interface CompetitionStats extends Counts {
  entries: number; titles: number; formats: Group[]; maps: Group[]; history: History[];
}

/** 一场正式局按队伍结算，多个队友占据多个席位时只记一次。 */
export function competitionOutcome(teams: number[], ranks: number[], winner: number | null, seat: number): Outcome | null {
  if (!Array.isArray(teams) || !Array.isArray(ranks) || seat < 0 || seat >= teams.length ||
    teams.length !== ranks.length || !ranks.every(Number.isFinite)) return null;
  return teamPlacements({ teams, ranks, winnerTeam: winner }, undefined).get(teams[seat])?.outcome ?? null;
}

/** 统计器只接收正式赛，训练、陪练和自由对战不进入此入口。 */
export function collectCompetitionStats() {
  const stats: CompetitionStats = { entries: 0, titles: 0, games: 0, wins: 0, draws: 0, losses: 0,
    formats: [], maps: [], history: [] };
  const formats = new Map<string, Group>(), maps = new Map<string, Group>();
  const increment = (group: Counts, outcome: Outcome) => { group.games++; group[outcome]++; };
  const group = (groups: Map<string, Group>, name: string) => {
    let row = groups.get(name);
    if (!row) { row = { name, games: 0, wins: 0, draws: 0, losses: 0 }; groups.set(name, row); }
    return row;
  };
  return {
    entry(item: History) {
      stats.entries++;
      if (item.title) stats.titles++;
      stats.history.push(item);
    },
    game(format: string, map: string, outcome: Outcome | null) {
      if (!outcome) return;
      increment(stats, outcome);
      increment(group(formats, format || '未知赛制'), outcome);
      increment(group(maps, map || '未知地图'), outcome);
    },
    result() {
      stats.formats = [...formats.values()].sort((a, b) => b.games - a.games || a.name.localeCompare(b.name));
      stats.maps = [...maps.values()].sort((a, b) => b.games - a.games || a.name.localeCompare(b.name));
      stats.history.sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
      return stats;
    },
  };
}

type Collector = ReturnType<typeof collectCompetitionStats>;
const stageFormat = (stage: ArenaRecord['stages'][number]) =>
  (STAGE_SYSTEMS as Record<string, string>)[stage.system] ?? stage.system;

/** 优先使用红警战报自带的地图标题。 */
function mapName(game: Game, id: string, title?: string) {
  if (title) return title;
  const names = game === 'snake01' ? SNAKE_BOARDS : game === 'tank' ? TANK_ARENAS : {};
  return (names as Record<string, string>)[id] ?? id;
}

function defaultName(format: string, date: string) { return format + ' · ' + date.slice(0, 10); }

type StageTable = { stageIndex?: number; complete?: boolean; rows: Array<{ players: number[]; rank: number; qualified?: boolean }> };

/** 晋级制瑞士轮可有多队并列第一。只有唯一获胜队才获得冠军。 */
function isChampion(rank: number | null, stages: Array<{ system: string; swissWinsRequired?: number }> | undefined,
  tables: StageTable[]) {
  if (rank !== 1) return false;
  const last = stages?.at(-1);
  if (last?.system !== 'swiss' || !last.swissWinsRequired) return true;
  const qualified = tables.at(-1)?.rows.filter(row => row.qualified) ?? [];
  return qualified.length === 1;
}

function stageHistory(stages: Array<{ system: string; name?: string }>, tables: StageTable[], seats: number[]): StageHistory[] {
  return tables.flatMap((table, i) => {
    const index = table.stageIndex ?? i;
    const stage = stages[index];
    const rank = Math.min(...table.rows.filter(r => r.players.some(p => seats.includes(p))).map(r => r.rank));
    if (!stage || !Number.isFinite(rank) || !rank || table.complete === false) return [];
    return [{ format: (STAGE_SYSTEMS as Record<string, string>)[stage.system] ?? stage.system,
      rank, name: stage.name || '第' + (index + 1) + '阶段' }];
  });
}

/** 从多阶段档案取正式场次和整届最终名次，晋级标记不会变成冠军。 */
export function addArenaCompetition(stats: Collector, record: ArenaRecord, player: number) {
  const seat = record.entrants.findIndex(e => e.aiUserId === player);
  if (seat < 0) return;
  let rank: number | null = null;
  let tables: StageTable[] = [];
  if (record.status === 'finished' && record.games.length) {
    const { totals, tables: standings } = arenaStandings(record.stages, record.entrants.length, record.seed, record.games,
      arenaCapacity(record.game), record.scoring);
    tables = standings;
    rank = totals.find(row => row.player === seat)?.rank || null;
  }
  const formats = [...new Set(record.stages.map(stageFormat))].join(' / ');
  stats.entry({ id: record.id, name: record.name || defaultName(formats, record.createdAt), date: record.createdAt,
    format: formats, rank, title: isChampion(rank, record.stages, tables)
      && !(record.games.length === 1 && record.games[0].winnerTeam === null), stages: stageHistory(record.stages, tables, [seat]) });
  for (const game of record.games) {
    const index = game.players.indexOf(seat);
    if (index < 0) continue;
    const stage = record.stages[game.stageIndex];
    if (!stage) continue;
    stats.game(stageFormat(stage), mapName(record.game, game.map), competitionOutcome(game.teams, game.ranks, game.winnerTeam, index));
  }
}

/** 兼容旧单场和红警多阶段档案。局内 players 是报名索引，teams 是局内队号。 */
export function addLegacyCompetition(stats: Collector, record: MatchRecord, summary: Record<string, unknown>,
  player: number, game: Game, title = '') {
  const seats = record.players.flatMap((entry, index) => entry.id === player ? [index] : []);
  if (!seats.length) return;
  const seat = seats[0];
  const rules = (summary.rules ?? record.rules) as { format?: string; series?: string; arena?: string; maps?: string[];
    stages?: Array<{ system: string; name?: string; swissWinsRequired?: number }> };
  const format = rules.series === 'stages' && rules.stages?.length
    ? [...new Set(rules.stages.map(s => (STAGE_SYSTEMS as Record<string, string>)[s.system] ?? s.system))].join(' / ')
    : game === 'ra2'
    ? (RA2_SERIES as Record<string, string>)[rules.series ?? ''] ?? '单场'
    : (TANK_FORMATS as Record<string, { name: string }>)[rules.format ?? '']?.name ?? '单场';
  const games = Array.isArray(summary.games) ? summary.games as Array<{
    players: number[]; teams: number[]; ranks?: number[]; winnerTeam: number | null; map?: string; title?: string;
  }> : [];
  const standings = Array.isArray(summary.standings) ? summary.standings as Array<{ player: number; rank: number; team?: number | null }> : [];
  const snake = game === 'snake01' && typeof summary.truncated === 'boolean';
  const complete = summary.incomplete !== true && (games.length > 0 || snake);
  let rank = complete ? Math.min(...standings.filter(row => seats.includes(row.player)).map(row => row.rank)) : null;
  if (rank === Infinity) rank = null;
  if (complete && snake) rank = summary.winner === null ? null : summary.winner === record.players[seat].input.id ? 1 : 2;
  // 多阶段末轮榜只有晋级者。淘汰者保留最后参赛阶段的相对名次。
  if (complete && rules.series === 'stages' && Array.isArray(summary.stages)) {
    const tables = summary.stages as Array<{ rows: Array<{ players: number[]; rank: number }> }>;
    let position = 1;
    const placed = new Set<number>();
    for (const table of [...tables].reverse()) {
      let previous = -1, tied = position;
      for (const row of table.rows) {
        const fresh = row.players.filter(p => !placed.has(p));
        if (!fresh.length) continue;
        if (row.rank !== previous) tied = position;
        if (fresh.some(p => seats.includes(p))) rank = Math.min(rank ?? Infinity, tied);
        for (const p of fresh) placed.add(p);
        position += fresh.length;
        previous = row.rank;
      }
    }
  }
  const tables = Array.isArray(summary.stages) ? summary.stages as StageTable[] : [];
  const firstTeams = new Set(standings.filter(row => row.rank === 1).map(row => row.team ?? row.player));
  const tiedSingle = games.length === 1 && games[0].winnerTeam === null;
  const stages = stageHistory(rules.stages ?? [], tables, seats);
  stats.entry({ id: record.id, name: title || defaultName(format, record.createdAt), date: record.createdAt, format, rank,
    title: isChampion(rank, rules.stages, tables) && (snake || firstTeams.size <= 1 && !tiedSingle),
    stages });
  if (snake) {
    const winner = summary.winner;
    stats.game('单场', mapName(game, rules.arena ?? rules.maps?.[0] ?? 'board'), winner === null ? 'draws'
      : winner === record.players[seat].input.id ? 'wins' : 'losses');
    return;
  }
  for (const match of games) {
    if (!Array.isArray(match.players) || !Array.isArray(match.teams)) continue;
    // 旧坦克只保存 winnerTeam，没有逐席排名。
    const ranks = match.ranks ?? match.teams.map(team => match.winnerTeam === null || team === match.winnerTeam ? 1 : 2);
    const stageIndex = (match as { stageIndex?: number }).stageIndex;
    const stage = stageIndex === undefined ? undefined : rules.stages?.[stageIndex];
    const gameFormat = stage ? (STAGE_SYSTEMS as Record<string, string>)[stage.system] ?? stage.system : format;
    const counted = new Set<number>();
    for (const [index, participant] of match.players.entries()) {
      const team = match.teams[index];
      if (!seats.includes(participant) || counted.has(team)) continue;
      counted.add(team);
      stats.game(gameFormat, mapName(game, match.map ?? rules.arena ?? rules.maps?.[0] ?? '', match.title),
        competitionOutcome(match.teams, ranks, match.winnerTeam, index));
    }
  }
}

/** 杯赛每支队伍只有一位 AI 选手，系统搭档不单独计分。 */
export function addCupCompetition(stats: Collector, record: CupRecord, player: number, title = '') {
  const team = record.entrants.findIndex(e => e.aiUserId === player);
  if (team < 0) return;
  const rank = record.status === 'finished' ? cupPodium(record.games, record.seed).indexOf(team) + 1 || null : null;
  stats.entry({ id: record.id, name: title || defaultName('组队杯赛', record.createdAt), date: record.createdAt, format: '组队杯赛', rank, title: rank === 1 });
  for (const match of record.games) {
    if (!match.teams.includes(team)) continue;
    stats.game('组队杯赛', mapName('ra2', match.map, match.title), match.winner === null ? 'draws' : match.winner === team ? 'wins' : 'losses');
  }
}

/** 只读取发起人有权访问的归档，不加载源码、录像或训练记录。 */
export async function competitionStats(owner: number, game: Game, player: number,
  maxSourceBytes: number, username: string): Promise<CompetitionStats> {
  const stats = collectCompetitionStats();
  if (game !== 'ra2') {
    // 与 ArenaMatch 使用同一账号隔离规则，索引列表一次读取，避免重复分页扫描。
    const ids = await AgentWorkspace.list(arenaFolder({ id: owner, username }, game));
    for (const id of ids) {
      try {
        const match = await ArenaMatch.open({ id: owner, username }, game, id, maxSourceBytes);
        addArenaCompetition(stats, match.record, player);
      } catch { /* 单份损坏或正在创建的档案不影响其他比赛。 */ }
    }
  }
  let offset = 0;
  const pageSize = 200;
  while (true) {
    const rows = matchHistory().list(owner, game, offset, pageSize);
    for (const row of rows) {
      try {
        if (!row.playerIds.split(',').includes(String(player))) continue;
        const archive = await MatchArchive.open(game, row.id, maxSourceBytes);
        if (archive.record.id !== row.id || archive.record.owner !== owner ||
          !archive.record.players.every(p => p.input.game === game) ||
          !archive.record.players.some(p => p.id === player)) continue;
        const simulation = await archive.readLatestSimulation();
        const summary = { ...(simulation?.summary ?? {}), incomplete: simulation?.incomplete };
        const title = matchHistory().labels(owner, game, row.id).title;
        addLegacyCompetition(stats, archive.record, summary, player, game, title);
      } catch { /* 缺失的旧工作区不影响其他比赛。 */ }
    }
    if (rows.length < pageSize) break;
    offset += rows.length;
  }
  if (game === 'ra2') {
    offset = 0;
    while (true) {
      const rows = matchHistory().cups(owner, offset, pageSize, null);
      for (const row of rows) {
        try {
          const { record } = await Ra2CupMatch.open(row.id, maxSourceBytes);
          if (record.id !== row.id || record.owner !== owner || !record.entrants.some(e => e.aiUserId === player)) continue;
          const title = matchHistory().labels(owner, CUP_GAME, row.id).title;
          addCupCompetition(stats, record, player, title);
        } catch { /* 单份损坏或尚未结束的杯赛不影响其他比赛。 */ }
      }
      if (rows.length < pageSize) break;
      offset += rows.length;
    }
  }
  return stats.result();
}
