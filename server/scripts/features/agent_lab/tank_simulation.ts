import { readFile } from 'node:fs/promises';
import type { z } from 'zod';
import { TANK_ARENAS, TANK_GAME, TANK_REPLAY_VERSION, TANK_TEST_MODES } from '../../../resources/scripts/common/games/tank/tank_protocol.js';
import { TANK_RULES } from '../../../resources/scripts/common/games/tank/tank_engine.js';
import { TANK_FORMATS, tankFixtures, tankStandings } from '../../../resources/scripts/common/games/tank/tank_tournament.js';
import { tankCompetitionPrompt, TANK_MODE_SCHEMA, TANK_REMATCH_SCHEMA, TANK_RULE_SCHEMA, TANK_SIMULATION_SCHEMA, type TankRules } from './tank_configuration.js';
import { runSimulationWorker, saveBenchmarkGame, type BenchmarkMatch, type CompetitionBot, type MatchPlayerIdentity } from './simulation_worker.js';
import type { AgentWorkspace } from './agent_workspace.js';
import type { DecisionTime } from './decision_time.mjs';
import { playTankArena, readTankArenaReplay } from './tank_arena.js';
import type { ArenaFixture, ArenaResult, ArenaSeat } from './arena_types.js';
import { localLiveLimits, type LocalProgress } from './local_live.js';

const WORKER_URL = new URL('./tank_bot_worker.mjs', import.meta.url);
const GAME_URL = new URL('../../../resources/scripts/common/games/tank/', import.meta.url);
const DOCUMENT_URL = new URL('../../../../doc/games/tank/tank_rules.md', import.meta.url);
const BENCHMARK_MODES = Object.keys(TANK_TEST_MODES) as (keyof typeof TANK_TEST_MODES)[];
/** 首局正对面有清晰射界，另两局依次考验绕障和敌我识别。 */
const BENCHMARK_ARENAS = ['canal', 'depot', 'maze'] as const satisfies readonly (keyof typeof TANK_ARENAS)[];
const CANDIDATE = 'candidate';
type TankSimulation = z.infer<typeof TANK_SIMULATION_SCHEMA>;
type Fixture = ReturnType<typeof tankFixtures>[number];

/** 只从 Worker 接收结算及可重放的输入记录。 */
interface TankResult {
  summary: {
    winnerTeam: number | null;
    reason: string;
    tick: number;
    kills: number[];
    survivors: boolean[];
    botFailures: Record<string, string>;
    decisions?: (DecisionTime | null)[];
  };
  replay: {
    commands: [number, number, number?, number?, boolean?, boolean?][];
  };
}

/** 每小局单独限制执行时间，整套赛程仍共享实验台的取消信号和总时限。 */
function play(settings: TankSimulation, bots: CompetitionBot[], fixture: Fixture, arena: TankRules['arena'],
  maxTicks: number, signal: AbortSignal, progress?: LocalProgress, index = 0) {
  const seats = fixture.players.map((index, id) => index < 0
    ? { playerId: 'system-' + id, username: '', nickname: '系统 Bot ' + (id + 1), source: null } : bots[index]);
  const options = { seed: fixture.seed, teams: fixture.teams, arena, maxTicks };
  return runSimulationWorker<TankResult>(WORKER_URL, {
    seats, settings, options, live: Boolean(progress?.onView), liveIndex: index,
  }, localLiveLimits(settings, progress, maxTicks, TANK_RULES.tickRate), signal);
}

/** 单选手练习时，所有其余驾驶位由可信基准 Bot 接管。 */
function practice(settings: TankSimulation, source: string, mode: keyof typeof TANK_TEST_MODES, arena: TankRules['arena'],
  seed: number, signal: AbortSignal, candidate: MatchPlayerIdentity) {
  const teams = mode === 'duel' ? [0, 1] : mode === 'team' ? [0, 0, 1, 1] : [0, 1, 2, 3];
  const fixture = { index: 0, round: 1, seed, players: teams.map((_, index) => index === 0 ? 0 : -1), teams };
  return play(settings, [{ ...candidate, playerId: CANDIDATE, source }], fixture, arena, settings.maxTicks, signal);
}

/** 资格测试考察可执行性、驾驶和开火，胜负只作调试反馈，不让弱选手阻塞整场报名。 */
async function benchmark(settings: TankSimulation, source: string, count: number, signal: AbortSignal,
  workspace?: AgentWorkspace, onGame?: (item: object) => Promise<void>) {
  const results = [];
  const matches: BenchmarkMatch[] = [];
  let drove = false;
  let fired = false;
  for (let index = 0; index < count; index++) {
    const mode = BENCHMARK_MODES[index % BENCHMARK_MODES.length];
    const arena = BENCHMARK_ARENAS[index % BENCHMARK_ARENAS.length];
    const seed = settings.benchmarkSeeds[index % settings.benchmarkSeeds.length];
    const { summary, replay } = await practice(settings, source, mode, arena, seed, signal, { nickname: '参测 Bot' });
    const result = summary.winnerTeam === null ? '平' : summary.winnerTeam === 0 ? '胜' : '负';
    matches.push(await saveBenchmarkGame({ summary, replay, result, candidateSeat: 0 }, workspace, onGame));
    if (Object.hasOwn(summary.botFailures, CANDIDATE)) {
      return { passed: false, report: JSON.stringify({ mode, seed, arena, failure: summary.botFailures[CANDIDATE] }), matches };
    }
    for (const [, id, turn, throttle, fire] of replay.commands) {
      if (id !== 0) continue;
      drove ||= Boolean(turn || throttle);
      fired ||= Boolean(fire);
    }
    results.push({ mode, seed, arena, tick: summary.tick, kills: summary.kills[0], survived: summary.survivors[0],
      result });
  }
  const advice = !fired ? '没有发出开火指令。请检查瞄准阈值、射线判断与 fire 条件，修改源码后重新测试，当前版本无法提交。'
    : !drove ? '没有驾驶指令。请加入转向或行进操作，修改源码后重新测试，当前版本无法提交。' : undefined;
  return { passed: drove && fired, report: JSON.stringify({ drove, fired, advice, results }), matches };
}

/** 用同一批提交依次执行完整赛程。每次开局都丢弃上一场的程序实例。 */
async function competition(settings: TankSimulation, bots: CompetitionBot[], rules: TankRules, maxTicks: number,
  seed: number, signal: AbortSignal, progress?: LocalProgress) {
  const fixtures = tankFixtures(rules.format, bots.length, seed, rules.rounds);
  const games = [];
  const replays = [];
  for (const [index, fixture] of fixtures.entries()) {
    const result = await play(settings, bots, fixture, rules.arena, maxTicks, signal, progress, index);
    games.push({ ...fixture, ...result.summary });
    replays.push(result.replay);
  }
  return {
    summary: { rules, games, standings: tankStandings(rules.format, bots.length, games) },
    replay: { game: TANK_GAME, formatVersion: TANK_REPLAY_VERSION, games: replays },
  };
}

/** 适配实验台的规则读取、固定对照、单人练习及多席位编程比赛。 */
export function createTankRuntime(input: unknown) {
  const settings = TANK_SIMULATION_SCHEMA.parse(input);
  return {
    simulation: settings,
    maxTurns: settings.maxTicks,
    keepHistory: true,
    readRematch: (body: unknown) => TANK_REMATCH_SCHEMA.parse(body),
    competitionPrompt: tankCompetitionPrompt,
    readRules: (raw: unknown) => TANK_RULE_SCHEMA.parse(raw),
    rosterError: (raw: unknown, count?: number) => {
      if (count === undefined) return null;
      const { name, minPlayers, maxPlayers } = TANK_FORMATS[TANK_RULE_SCHEMA.parse(raw).format];
      return count < minPlayers || count > maxPlayers
        ? name + '需要 ' + (minPlayers === maxPlayers ? minPlayers : minPlayers + ' 至 ' + maxPlayers) + ' 名 AI 选手' : null;
    },
    readMode: (mode: string) => TANK_MODE_SCHEMA.parse(mode),
    readSpec: async () => {
      const [rules, botInterface, exampleBot] = await Promise.all([DOCUMENT_URL,
        new URL('tank_bot_api.js', GAME_URL), new URL('tank_bot.js', GAME_URL)].map(url => readFile(url, 'utf8')));
      return { rules: rules + '\n本场物理参数 ' + JSON.stringify(TANK_RULES)
        + '\n单次决策上限 ' + settings.turnTimeoutMs + ' 毫秒。', botInterface, exampleBot };
    },
    benchmark: (source: string, _api: string, count: number, signal: AbortSignal, workspace?: AgentWorkspace,
      onGame?: (item: object) => Promise<void>) => benchmark(settings, source, count, signal, workspace, onGame),
    simulate: (source: string, _api: string, mode: string, seed: number, signal: AbortSignal, candidate: MatchPlayerIdentity) =>
      practice(settings, source, TANK_MODE_SCHEMA.parse(mode), BENCHMARK_ARENAS[seed % BENCHMARK_ARENAS.length], seed, signal, candidate),
    simulateMatch: (bots: CompetitionBot[], _api: string, raw: unknown, ticks: number, seed: number, signal: AbortSignal, progress?: LocalProgress) =>
      competition(settings, bots, TANK_RULE_SCHEMA.parse(raw), ticks, seed, signal, progress),
    /** 分阶段赛程按归档的队伍、地图和源码快照执行一局。 */
    playArena: (raw: unknown, seats: ArenaSeat[], fixture: ArenaFixture, signal: AbortSignal): Promise<ArenaResult> =>
      playTankArena(settings, raw, seats, fixture, signal),
    /** 回放分析只返回原生播放器重建的有限公开窗口。 */
    readArenaReplay: readTankArenaReplay,
    addReplayIdentity: (json: string) => json,
  };
}
