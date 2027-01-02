import { randomInt, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import config from '../../../config/agents/ra2_cup.json' with { type: 'json' };
import { MAX_MATCH_SEED } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { RA2_CUP_MAP } from '../../../resources/scripts/common/games/ra2/ra2_protocol.js';
import { cupLeague, cupPair, cupPodium, cupScore, cupStandings } from '../../../resources/scripts/common/games/ra2/ra2_cup.js';
import { AgentWorkspace, hashSource } from './agent_workspace.js';
import type { Ra2Simulation } from './ra2_configuration.js';
import { publicBroadcast, readRa2Recording, type Ra2LiveRoom, type Ra2LiveStats, type Ra2Service } from './ra2_simulation.js';
import { trainingService } from './ra2_training.js';
import { Ra2CupProgram } from './ra2_cup_program.js';
import {
  ADAPTIVE_TEAM, CUP_STAGES, choosesTop, cupNames, cupSeats, cupSource, defaultPlan, versionId,
  type CupEntrant, type CupGame, type CupRecord, type CupRun, type CupStage,
} from './ra2_cup_field.js';

const DIRECTORY = 'ra2_cups';
const MANIFEST = 'match.json';

/** 宿主统一管理工作额度、模型授权和停机。规则层不直接操作账号。 */
export interface CupHost {
  signal: AbortSignal;
  service: Ra2Service;
  program: (seat: Ra2CupProgram) => Promise<void>;
  withRoom: (play: () => Promise<void>) => Promise<void>;
}

/** 并发任务全部终止后才进入下一阶段或持久化中断原因。 */
async function settle(tasks: Promise<void>[]) {
  const results = await Promise.allSettled(tasks);
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
}

/** 循环赛按签表索引排列，并行对局不能因结束先后改变签表。 */
function orderGames(a: CupGame, b: CupGame) {
  return CUP_STAGES.indexOf(a.stage) - CUP_STAGES.indexOf(b.stage) || a.index - b.index;
}

/** 每次交卷和每局录像均先落盘。只有全部参赛席位就绪才启动该轮赛事。 */
export class Ra2CupMatch {
  private writes = Promise.resolve();
  readonly active = new Map<number, { index: number; teams: number[]; top: number; tick: number; stats: Record<number, Ra2LiveStats> }>();
  readonly programs = new Map<string, Ra2CupProgram>();
  /** 并行循环赛每局单独授权，仅存活到该局实际结束。 */
  readonly broadcasts = new Map<number, Ra2LiveRoom>();

  private constructor(readonly record: CupRecord, readonly root: AgentWorkspace) {}

  static async create(owner: number, entrants: CupEntrant[], simulation: Ra2Simulation, maxSourceBytes: number, mods?: string[],
    timeoutRule?: CupRecord['timeoutRule'], execution: Pick<CupRecord, 'trainingConcurrency' | 'playback' | 'autoPlay'> = {}) {
    if (entrants.length !== ADAPTIVE_TEAM || new Set(entrants.map(e => e.aiUserId)).size !== ADAPTIVE_TEAM) {
      throw new Error('组队杯赛需要三位不同的 AI');
    }
    const id = randomUUID();
    const root = await AgentWorkspace.open(DIRECTORY, id, maxSourceBytes, true);
    const cup = new Ra2CupMatch({
      id, owner, entrants, simulation, mods, timeoutRule, ...execution, seed: randomInt(MAX_MATCH_SEED + 1), createdAt: new Date().toISOString(),
      stage: 'L1', status: 'coding', games: [], runs: [],
    }, root);
    await cup.save();
    return cup;
  }

  /** 不允许由浏览器提供归档内容、模型连接或程序版本。 */
  static async restart(r: CupRecord, maxSourceBytes: number) {
    const { owner, entrants, simulation, mods, timeoutRule, seed, trainingConcurrency, playback, autoPlay } = r;
    const next = await Ra2CupMatch.create(owner, entrants, simulation, maxSourceBytes, mods, timeoutRule,
      { trainingConcurrency, playback, autoPlay });
    next.record.seed = seed;
    await next.save();
    return next;
  }

  static async open(id: string, maxSourceBytes: number) {
    const root = await AgentWorkspace.open(DIRECTORY, id, maxSourceBytes);
    const record = await root.readMetadata<CupRecord>(MANIFEST);
    if (record.id !== id || !CUP_STAGES.includes(record.stage)) throw new Error('杯赛归档不匹配');
    return new Ra2CupMatch(record, root);
  }

  private save() {
    const write = this.writes.then(() => this.root.writeMetadata(MANIFEST, this.record));
    this.writes = write.catch(() => undefined);
    return write;
  }

  /** 只把可展示的比赛信息交给发起者。每个席位实时读取自己的净剩余时间。 */
  snapshot(live: boolean) {
    const cup = this.record;
    const { id, stage, games, seed, createdAt, finishedAt, error } = cup;
    const status = live && cup.status === 'paused' ? 'resuming'
      : live || cup.status === 'finished' || cup.status === 'ready' ? cup.status : 'paused';
    const series = CUP_STAGES.slice(2, CUP_STAGES.indexOf(stage) + 1).map(round =>
      ({ stage: round, ...cupScore(round, games, seed) }));
    return {
      id, stage, status, createdAt, startedAt: cup.startedAt, finishedAt, mods: cup.mods, error: status === 'paused' ? error : undefined, seed, names: cupNames(cup), games, series,
      trainingConcurrency: cup.trainingConcurrency, playback: cup.playback,
      maxTicks: cup.simulation.maxTicks, timeoutRule: cup.timeoutRule, standings: cupStandings(games, seed),
      active: [...this.active.values()].map(game => ({ ...game, broadcast: publicBroadcast(this.broadcasts.get(game.index)) })),
      podium: status === 'finished' ? cupPodium(games, seed) : undefined,
      runs: cup.runs.map(r => {
        const program = this.programs.get(r.id);
        const clock = program?.clock;
        return { ...r, ...(program && clock && {
          ...clock.snapshot(), pausedMs: clock.pausedMs, training: [...program.training.values()],
        }) };
      }),
    };
  }

  /** 只解析正式对局和登记过的个人训练录像。 */
  async replayWorkspace(id: string) {
    if (this.record.games.some(g => g.replayId === id)) return this.root;
    const run = this.record.runs.find(r => r.tests.some(t => t.replayId === id));
    if (run) return this.root.openChild(run.id);
  }

  /** 恢复前核对每一份已封存源码与正式录像，避免赛果与本地素材错配。 */
  private async verify(signal: AbortSignal) {
    const cup = this.record;
    const checked: CupGame[] = [];
    const replayIds = new Set<string>();
    for (const run of cup.runs) {
      signal.throwIfAborted();
      if (run.status === 'finished') await cupSource(this.root, run);
    }
    for (const game of cup.games) {
      signal.throwIfAborted();
      const { stage, index, teams, top, picker, winner, replayId, versions, ...stored } = game;
      const withinStage = checked.filter(g => g.stage === stage);
      const invalid = () => new Error('杯赛归档的签表、选边或版本不匹配');
      if (replayIds.has(replayId) || checked.length && orderGames(checked.at(-1)!, game) >= 0 ||
        CUP_STAGES.indexOf(stage) > CUP_STAGES.indexOf(cup.stage)) throw invalid();
      if (stage === 'L1' || stage === 'L2') {
        const expected = cupLeague(stage === 'L1' ? 1 : 2)[index - 1];
        if (!expected || !isDeepStrictEqual(teams, expected) || picker !== null || top !== teams[0]) throw invalid();
      } else {
        const score = cupScore(stage, checked, cup.seed);
        if (index !== withinStage.length + 1 || picker === null || score.picker !== picker ||
          !isDeepStrictEqual(teams, score.teams)) throw invalid();
        const plan = this.version(picker, stage)?.plan ?? defaultPlan(cup, picker, stage);
        const choseTop = choosesTop(plan, score.wins[0] + score.wins[1]);
        if (!teams.includes(top) || (top === picker) !== choseTop) throw invalid();
      }
      const positions = teams.flatMap((team, i) => {
        if (versions[i] !== versionId({ team, stage })) throw invalid();
        const plan = this.version(team, stage)?.plan ?? defaultPlan(cup, team, stage);
        return cupSeats(i === 0 ? 1 : 2, team === top, plan).map(seat => seat.position);
      });
      if (!isDeepStrictEqual(positions, game.roster.map(seat => seat.position))) throw invalid();
      const { summary } = await readRa2Recording(this.root, game.replayId);
      if (!isDeepStrictEqual(summary, stored) || summary.map !== RA2_CUP_MAP ||
          winner !== (summary.winnerTeam === null ? null : teams[summary.winnerTeam - 1])) {
        throw new Error('已归档战报与录像不一致');
      }
      checked.push(game);
      replayIds.add(replayId);
    }
    for (const stage of CUP_STAGES.slice(0, CUP_STAGES.indexOf(cup.stage))) {
      if (stage === 'L1' || stage === 'L2' ? checked.filter(g => g.stage === stage).length !== cupLeague(1).length
        : cupScore(stage, checked, cup.seed).winner === null) throw new Error('上一阶段未结束，无法续赛');
    }
  }

  /** 失败时保留其他选手和已完成的对局，已交卷的阶段绝不重复调用模型。 */
  async execute(host: CupHost) {
    const cup = this.record;
    if (cup.status === 'finished') return;
    try {
      await this.verify(host.signal);
      delete cup.error;
      const training = { ...host, service: trainingService(host.service, cup.trainingConcurrency) };
      for (const stage of CUP_STAGES.slice(CUP_STAGES.indexOf(cup.stage))) {
        host.signal.throwIfAborted();
        cup.stage = stage;
        const league = stage === 'L1' || stage === 'L2';
        const pair: number[] | undefined = league ? undefined : cupPair(stage, cup.games, cup.seed);
        const entrants = pair ?? cup.entrants.map((_, team) => team);
        if (cup.status !== 'ready') {
          cup.status = 'coding';
          await this.save();
          await settle(entrants.filter(t => t !== ADAPTIVE_TEAM).map(t => this.code(training, t, pair)));
          host.signal.throwIfAborted();
          if (stage === 'L1' && cup.autoPlay === false && !cup.games.length) {
            cup.status = 'ready';
            return;
          }
        }
        cup.autoPlay = true;
        cup.startedAt ??= new Date().toISOString();
        cup.status = 'playing';
        await this.save();
        if (league) {
          const fixtures = cupLeague(stage === 'L1' ? 1 : 2);
          const play = async (teams: number[], i: number) => {
            if (!cup.games.some(g => g.stage === stage && g.index === i + 1)) {
              await this.play(host, teams, i + 1, teams[0], null);
            }
          };
          // 实时观战依次播放，避免多个房间同时开赛而错过对局。
          if (cup.playback === 'live') {
            for (const [i, teams] of fixtures.entries()) await play(teams, i);
          } else await settle(fixtures.map(play));
        } else await this.knockout(host, stage);
      }
      cupPodium(cup.games, cup.seed);
      cup.status = 'finished';
      cup.finishedAt = new Date().toISOString();
    } catch (error) {
      cup.status = 'paused';
      cup.error = host.signal.aborted ? '比赛已中止，已保留赛程' : (error as Error).message;
    } finally { await this.save(); }
  }

  /** 部分模型把没有原生工具栏误解成不能调用比赛工具。仅给未改稿、未实测且未确认的会话一次续接机会。 */
  private async incompleteAttempt(run: CupRun) {
    if (run.status !== 'finished' || run.error || run.finalized || run.timedOut || run.previousAttempt
      || !run.inherited || run.hash !== run.inherited || run.tests.length || run.pausedMs !== 0
      || !run.startedAt || !run.finishedAt || !run.remainingMs || this.record.games.some(g => g.stage === run.stage)) return;
    const workspace = await this.root.openChild(run.id);
    if (hashSource(await workspace.readDraft()) !== run.inherited) return;
    return { id: run.id, startedAt: run.startedAt, finishedAt: run.finishedAt, remainingMs: run.remainingMs };
  }

  private async code(host: CupHost, team: number, pair?: number[]) {
    const cup = this.record;
    const { stage } = cup;
    const prior = cup.runs.findLast(r => r.stage === stage && r.team === team);
    const previousAttempt = prior?.status === 'finished' ? await this.incompleteAttempt(prior) : prior?.previousAttempt;
    if (prior?.status === 'finished') {
      if (!previousAttempt) return;
    } else if (prior?.hash) {
      // 意外停机时尊重最后一次显式提交，不再增加一轮模型时间。
      await (await this.root.openChild(prior.id)).readFinal(prior.hash);
      prior.status = 'finished';
      prior.finishedAt ??= new Date().toISOString();
      await this.save();
      return;
    }
    if (prior?.timedOut || prior?.remainingMs === 0) throw new Error('首次编程到期没有有效提交，无法开始正式比赛');
    if (prior && prior.status !== 'finished') prior.status = 'failed';
    const run = await this.programSeat(host, team, pair, prior, previousAttempt);
    const continuation = await this.incompleteAttempt(run);
    if (continuation) await this.programSeat(host, team, pair, run, continuation);
  }

  /** 每次模型会话有独立归档。一次续接仍计为同一赛段，不能增加编程时间或模拟批数。 */
  private async programSeat(host: CupHost, team: number, pair: number[] | undefined, prior?: CupRun,
    previousAttempt?: CupRun['previousAttempt']) {
    const cup = this.record;
    const { stage } = cup;
    const run: CupRun = {
      id: randomUUID(), stage, team, plan: defaultPlan(cup, team, stage), status: 'queued', tests: [],
      limitSeconds: stage === 'L1' ? config.initialSeconds : config.improvementSeconds,
    };
    const workspace = await this.root.openChild(run.id, true);
    const program = new Ra2CupProgram(cup, run, this.root, workspace, host.service, () => this.save(), pair);
    if (prior && previousAttempt) {
      run.previousAttempt = previousAttempt;
      run.remainingMs = previousAttempt.remainingMs;
      run.plan = prior.plan;
      cup.runs[cup.runs.indexOf(prior)] = run;
    } else {
      if (prior && stage === 'L1') {
        run.plan = prior.plan;
        run.remainingMs = prior.remainingMs;
      }
      cup.runs.push(run);
    }
    this.programs.set(run.id, program);
    try {
      await this.save();
      host.signal.throwIfAborted();
      await host.program(program);
      if (!run.hash) throw new Error(cup.entrants[team].name + ' 尚未有效提交。' + (run.error ?? ''));
      await workspace.readFinal(run.hash);
      run.status = 'finished';
    } catch (error) {
      run.status = 'failed';
      run.error = (error as Error).message;
      throw error;
    } finally {
      run.finishedAt = new Date().toISOString();
      this.programs.delete(run.id);
      await this.save();
    }
    return run;
  }

  private version(team: number, stage = this.record.stage) {
    if (team === ADAPTIVE_TEAM) return;
    const run = this.record.runs.find(r => r.stage === stage && r.team === team && r.status === 'finished');
    if (!run) throw new Error('本轮参赛版本缺失');
    return run;
  }

  /** 平局保留录像且不消耗 BO5 的选边次数。决出胜负前沿用同一批提交。 */
  private async knockout(host: CupHost, stage: CupStage) {
    const cup = this.record;
    for (;;) {
      const score = cupScore(stage, cup.games, cup.seed);
      if (score.winner !== null) return;
      const picker = score.picker!;
      const plan = this.version(picker)?.plan ?? defaultPlan(cup, picker, stage);
      const top = choosesTop(plan, score.wins[0] + score.wins[1]) ? picker : score.teams.find((t: number) => t !== picker)!;
      const index = score.wins[0] + score.wins[1] + score.draws + 1;
      await this.play(host, score.teams, index, top, picker);
      const last = cup.games.at(-1)!;
      if (last.winner === null && last.reason === 'bot-error') throw new Error('淘汰赛因 Bot 运行错误未能分出胜负，请核查服务后续赛');
    }
  }

  /** 开赛前绑定该轮签表、出生点和提交，结果由真实服务器录像的队伍胜负决定。 */
  private async play(host: CupHost, teams: number[], index: number, top: number, picker: number | null) {
    const cup = this.record;
    const { stage, simulation } = cup;
    await host.withRoom(async () => {
      host.signal.throwIfAborted();
      const progress = { index, teams, top, tick: 0, stats: {} as Record<number, Ra2LiveStats> };
      this.active.set(index, progress);
      try {
        const groups = await Promise.all(teams.map(async (team, side) => {
          const version = this.version(team);
          const plan = version?.plan ?? defaultPlan(cup, team, stage);
          const source = version && await cupSource(this.root, version);
          return cupSeats(side === 0 ? 1 : 2, team === top, plan, source, cup.entrants[team]);
        }));
        const seed = randomInt(MAX_MATCH_SEED + 1);
        const { summary, replay } = await host.service.play(simulation, groups.flat(), RA2_CUP_MAP, seed, simulation.maxTicks,
          host.signal, tick => { progress.tick = tick; }, room => {
            if (room) this.broadcasts.set(index, room);
            else this.broadcasts.delete(index);
          }, cup.mods, row => { progress.stats[row.player] = row; }, { timeoutRule: cup.timeoutRule, playback: cup.playback });
        const replayId = randomUUID();
        await this.root.writeReplay(replayId, replay);
        const winner = summary.winnerTeam === null ? null : teams[summary.winnerTeam - 1];
        if (winner === undefined) throw new Error('对战服务返回了未参赛的队伍');
        cup.games.push({ ...summary, stage, teams, top, index, picker, winner, replayId,
          versions: teams.map(team => versionId({ team, stage })) });
        cup.games.sort(orderGames);
        await this.save();
      } finally {
        this.broadcasts.delete(index);
        this.active.delete(index);
      }
    });
  }
}
