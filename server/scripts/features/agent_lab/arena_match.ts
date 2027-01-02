import { randomInt, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MAX_MATCH_SEED, MAX_REPLAY_PLAYERS } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { arenaStandings } from '../../../resources/scripts/common/games/shared/arena.js';
import { stagedGameCount, stagedSchedule, stagedRound } from '../../../resources/scripts/common/games/shared/tournament_stages.js';
import { swissTarget } from '../../../resources/scripts/common/games/shared/tournament_rounds.js';
import { AgentWorkspace, hashSource, isArtifactId } from './agent_workspace.js';
import {
  ARENA_SEED, arenaCapacity, arenaSource, arenaVersion, type ArenaEntry, type ArenaEntrant, type ArenaGame,
  type ArenaRecord, type ArenaRun,
} from './arena_field.js';
import { ARENA_REPLAY_BYTES, playArena, type ArenaDraw } from './arena_game.js';
import { arenaBudget, arenaTrainingBudget, ArenaProgram } from './arena_program.js';
import type { ArenaLive } from './arena_types.js';
import type { LocalFrame } from './local_live.js';

const MAX_EXHIBITIONS = 128;
const INDEX = 'index.json';
const MANIFEST = 'arena.json';
export const EXHIBITION = z.strictObject({
  stage: z.int().nonnegative(), map: z.string().min(1).max(32), seed: ARENA_SEED.optional(),
  versions: z.array(z.string().min(1).max(24)).min(2).max(MAX_REPLAY_PLAYERS),
  teamSize: z.int().min(1).max(4).default(1),
});

export interface ArenaOwner { id: number; username: string }
interface ArenaHost {
  signal: AbortSignal;
  program: (program: ArenaProgram) => Promise<void>;
  withRoom: <T>(task: () => Promise<T>) => Promise<T>;
}

/** 只有下一局进入新一轮时才开放中场改稿，系列赛和分组内的后续局不重复开窗。 */
export function arenaWindow(stage: ArenaRecord['stages'][number], lastRound: number, nextRound: number) {
  if (!lastRound) return { settings: stage };
  const pause = stage.intermission;
  if (pause && nextRound !== lastRound && lastRound % pause.every === 0) {
    return { afterRound: lastRound, settings: { ...stage, ...pause } };
  }
}

/** 即使重建数据库也不把相同数字 ID 的历史交给其他登录名。 */
export function arenaFolder(owner: ArenaOwner, game: ArenaGame) {
  return 'arena_' + game + '_' + owner.id + '_' + hashSource(owner.username).slice(0, 24);
}

/** 赛事元数据与录像直接持久化在发起人的独立目录。列表不需要读取全部录像或模型历史。 */
export class ArenaMatch {
  private writes = Promise.resolve();
  private readonly programs = new Map<string, ArenaProgram>();
  private active?: ArenaDraw & { live?: ArenaLive };
  /** 仅保留当前正式局的最新公开帧，永不写入检查点。 */
  viewFrame?: LocalFrame;
  private indexed = '';

  private constructor(readonly record: ArenaRecord, readonly root: AgentWorkspace) {}

  static async create(owner: ArenaOwner, game: ArenaGame, entry: ArenaEntry, entrants: ArenaEntrant[],
    config: { id: string; runtime: { simulation: object; maxTurns: number } }, maxSourceBytes: number) {
    const id = randomUUID();
    const root = await AgentWorkspace.open(arenaFolder(owner, game), id, maxSourceBytes, true);
    const match = new ArenaMatch({
      id, game, owner: owner.id, ownerKey: hashSource(owner.username), entrants, name: entry.name, scoring: entry.scoring,
      stages: entry.stages, stage: 0, configId: config.id, simulation: config.runtime.simulation, maxTurns: config.runtime.maxTurns,
      seed: entry.seed ?? randomInt(MAX_MATCH_SEED + 1), createdAt: new Date().toISOString(),
      autoPlay: entry.autoPlay, playback: entry.playback, trainingConcurrency: entry.trainingConcurrency,
      status: 'coding', games: [], runs: [], exhibitions: [],
    }, root);
    await match.save();
    return match;
  }

  /** 创建新一届，复用报名配置及种子。原来的每份工作区和录像保留在原比赛。 */
  static async restart(owner: ArenaOwner, r: ArenaRecord, maxSourceBytes: number) {
    const { game, name, seed, stages, scoring, trainingConcurrency, autoPlay, playback, entrants, configId, simulation, maxTurns } = r;
    return ArenaMatch.create(owner, game, {
      name, seed, stages, scoring, trainingConcurrency, autoPlay, playback, seats: entrants, configId,
    }, entrants, { id: configId, runtime: { simulation, maxTurns } }, maxSourceBytes);
  }

  static async open(owner: ArenaOwner, game: ArenaGame, id: string, maxSourceBytes: number) {
    const root = await AgentWorkspace.open(arenaFolder(owner, game), id, maxSourceBytes);
    const data = await root.readMetadata<ArenaRecord>(MANIFEST);
    if (data.id !== id || data.game !== game || data.owner !== owner.id || data.ownerKey !== hashSource(owner.username)) {
      throw new Error('赛事档案与账号不匹配');
    }
    // 兼容早期蛇赛存档里的连续名次。排序和每局积分不变。
    if (game === 'snake01') for (const item of [...data.games, ...data.exhibitions, ...data.runs.flatMap(r => r.tests)]) {
      const stage = data.stages[item.stageIndex];
      if (stage?.teamSize === 1 && !stage.roundRules) {
        item.ranks = item.ranks.map(rank => 1 + item.ranks.filter(other => other < rank).length);
      }
    }
    return new ArenaMatch(data, root);
  }

  static async list(owner: ArenaOwner, game: ArenaGame, offset: number, limit: number) {
    const directory = arenaFolder(owner, game);
    const ids = await AgentWorkspace.list(directory);
    const items = [];
    for (const id of ids) {
      try {
        const workspace = await AgentWorkspace.open(directory, id, 0);
        const entry = await workspace.readMetadata<ReturnType<ArenaMatch['index']>>(INDEX);
        if (entry.id === id) items.push(entry);
      } catch { /* 创建未完成或单份损坏不阻止其余归档。 */ }
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { matches: items.slice(offset, offset + limit), hasMore: offset + limit < items.length };
  }

  private index() {
    const { id, createdAt, name, status, stage, stages, entrants, games } = this.record;
    return { id, name, createdAt, status, stage, stages: stages.length, players: entrants.map(e => e.name), playerIds: entrants.map(e => e.aiUserId), games: games.length };
  }

  /** 排队写检查点，避免多个同时训练的席位互相覆盖。 */
  private save() {
    const pending = this.writes.then(async () => {
      for (const program of this.programs.values()) if (program.clock) {
        program.run.remainingMs = program.clock.snapshot().remainingMs ?? 0;
        program.run.pausedMs = program.clock.pausedMs;
      }
      await this.root.writeMetadata(MANIFEST, this.record);
      const entry = this.index();
      if (this.indexed !== JSON.stringify(entry)) {
        await this.root.writeMetadata(INDEX, entry);
        this.indexed = JSON.stringify(entry);
      }
    });
    this.writes = pending.catch(() => undefined);
    return pending;
  }

  /** 先核对所有待恢复席位，避免明知无法产生有效版本时又启动一轮付费编程。 */
  resumeIssue() {
    const { runs, stage, entrants } = this.record;
    for (const [player, entrant] of entrants.entries()) {
      const attempts = runs.filter(r => r.stage === stage && r.player === player);
      const last = attempts.at(-1);
      if (!last || last.hash || last.afterRound !== undefined && last.finishedAt) continue;
      const phase = this.record.stages[stage];
      const { training } = arenaTrainingBudget(last.afterRound ? { ...phase, ...phase.intermission } : phase);
      const budget = arenaBudget(attempts.filter(r => r.afterRound === last.afterRound), training);
      const reason = last.timedOut || last.remainingMs === 0 ? '编程时间已用完'
        : !budget.remaining && !budget.passed && training > 0 ? '训练次数已用完' : '';
      if (reason) return entrant.name + ' ' + reason + '，没有有效提交。可沿用设置另开一届。';
    }
  }

  /** 切换到已结束的任意阶段时按该阶段末的战绩复算，不用后续轮次的成绩覆盖旧榜。 */
  snapshot(live: boolean, through?: number) {
    const r = this.record;
    const end = Math.min(through ?? r.stage, r.stage);
    const games = r.games.filter(g => g.stageIndex <= end);
    const { tables, totals } = arenaStandings(r.stages, r.entrants.length, r.seed, games, arenaCapacity(r.game), r.scoring, end);
    const current = end === r.stage;
    const status = !current ? 'finished' : live && (r.status === 'paused' || r.status === 'ready') ? 'resuming'
      : live || r.status === 'finished' || r.status === 'ready' ? r.status : 'paused';
    return {
      ...this.index(), stage: end, status, error: status === 'paused' ? r.error : undefined,
      resumeIssue: status === 'paused' ? this.resumeIssue() : undefined,
      game: r.game, scoring: r.scoring, seed: r.seed, maxTurns: r.maxTurns, startedAt: r.startedAt,
      finishedAt: current ? r.finishedAt : undefined,
      configId: r.configId, stages: r.stages, entrants: r.entrants.map(({ name, aiUserId, runtime }) => ({ name, aiUserId, runtime })),
      autoPlay: r.autoPlay, playback: r.playback, nextPlayback: r.nextPlayback, trainingConcurrency: r.trainingConcurrency,
      games, tables, totals, active: current ? this.active : undefined, exhibitions: current ? r.exhibitions : [],
      limit: stagedGameCount(r.stages, r.entrants.length, arenaCapacity(r.game), true),
      runs: r.runs.filter(run => run.stage <= end).map(run => {
        const p = this.programs.get(run.id);
        return { ...run, version: arenaVersion(run), ...(p?.clock && {
          ...p.clock.snapshot(), pausedMs: p.clock.pausedMs, training: p.training,
        }) };
      }),
    };
  }

  async replay(id: string) {
    const { games, exhibitions, runs } = this.record;
    if (!isArtifactId(id)) return;
    if (games.some(g => g.replayId === id) || exhibitions.some(g => g.replayId === id)) return this.root.readReplay(id, ARENA_REPLAY_BYTES);
    const run = runs.find(r => r.tests.some(t => t.replayId === id));
    if (run) return (await this.root.openChild(run.id)).readReplay(id, ARENA_REPLAY_BYTES);
  }

  /** 只允许本人发起的比赛里已封存的成品或正式提交快照。 */
  async source(id: string, hash?: string) {
    const run = this.record.runs.find(r => r.id === id && r.status === 'finished' && r.hash);
    if (!run) return;
    if (hash && hash !== run.hash && !run.actions.some(a => a.type === 'submission' && a.hash === hash)) return;
    const source = await (await this.root.openChild(run.id)).readFinal(hash ?? run.hash!);
    return { source, hash: hash ?? run.hash };
  }

  private next(): ArenaDraw | null {
    const r = this.record;
    return stagedSchedule(r.stages, r.entrants.length, r.seed, r.games, arenaCapacity(r.game), true) as ArenaDraw | null;
  }

  /** 恢复按阶段和签表验证记录，不重复启动有提交的席位或重赛已完成局。 */
  async execute(host: ArenaHost) {
    const r = this.record;
    if (r.status === 'finished') return;
    const startingReady = r.status === 'ready';
    try {
      const blocked = this.resumeIssue();
      if (blocked) throw new Error(blocked);
      delete r.error;
      for (const run of r.runs) if (run.status === 'finished') await arenaSource(this.root, run);
      for (const g of r.games) {
        host.signal.throwIfAborted();
        if (g.players.some((player, i) => !r.runs.some(run => run.player === player && run.stage === g.stageIndex
          && run.status === 'finished' && arenaVersion(run) === g.versions[i]))) throw new Error('对局版本不匹配');
        await this.root.readReplay(g.replayId, ARENA_REPLAY_BYTES);
      }
      let draw = this.next();
      while (draw) {
        host.signal.throwIfAborted();
        r.stage = draw.stageIndex;
        const stage = r.stages[r.stage];
        const completed = r.games.filter(g => g.stageIndex === r.stage);
        const lastRound = completed.at(-1)?.round ?? 0;
        if (r.games.length && lastRound !== draw.round && r.nextPlayback === 'pause') {
          delete r.nextPlayback;
          r.status = 'paused';
          return;
        }
        const window = arenaWindow(stage, lastRound, draw.round);
        if (window) {
          const { afterRound, settings } = window;
          const table = arenaStandings(r.stages, r.entrants.length, r.seed, r.games, arenaCapacity(r.game), r.scoring, r.stage).tables[r.stage];
          const target = stage.roundRules && stage.system === 'swiss' && (!stage.melee || stage.swissWinsRequired) ? swissTarget(stage) : Infinity;
          const players: number[] = table.rows.filter(row => !row.out
            && (!('swissWins' in row && 'swissLosses' in row) || Math.max(Number(row.swissWins), Number(row.swissLosses)) < target))
            .flatMap(row => row.players);
          r.status = 'coding';
          await this.save();
          const roundGames = stagedRound(r.stages, r.entrants.length, r.seed, r.games, arenaCapacity(r.game));
          const jobs = await Promise.allSettled(players.map(player => {
            const team = roundGames.flatMap(g => {
              const seat = g.players.indexOf(player);
              return seat < 0 ? [] : g.players.filter((_: number, i: number) => g.teams[i] === g.teams[seat]);
            });
            for (const table of draw!.draw?.tables ?? []) team.push(...(table.teams.find(group => group.includes(player)) ?? []));
            return this.code(host, player, table.rows.flatMap(row => row.players).length, afterRound,
              settings, stage.drawRules ? team : []);
          }));
          const failure = jobs.find(job => job.status === 'rejected');
          if (failure) throw failure.reason;
        }
        host.signal.throwIfAborted();
        // 首轮交卷后释放任务。恢复时保留已封存的稿件，并继续正常检查后续改稿窗口。
        if (r.autoPlay === false && !r.startedAt && !r.games.length && !startingReady) {
          r.status = 'ready';
          return;
        }
        if (r.nextPlayback && lastRound !== draw.round) {
          if (r.nextPlayback === 'pause') {
            delete r.nextPlayback;
            r.status = 'paused';
            return;
          }
          r.playback = r.nextPlayback;
          delete r.nextPlayback;
        }
        r.startedAt ??= new Date().toISOString();
        r.status = 'playing';
        await this.save();
        // 只连续执行同一轮，下一轮须重新检查中场改稿条件。
        const scheduledRound = draw.round;
        while (draw && draw.stageIndex === r.stage && draw.round === scheduledRound) {
          const fixture = draw;
          this.active = { ...fixture };
          this.viewFrame = undefined;
          const choices = fixture.players.map(player => this.currentVersion(player, fixture.stageIndex, fixture.index));
          const { result, replay } = await host.withRoom(() => playArena(r, this.root, fixture, choices, host.signal,
            live => { if (this.active?.index === fixture.index) this.active.live = live; },
            frame => { if (this.active?.index === fixture.index) this.viewFrame = { ...frame, index: fixture.index }; }));
          this.viewFrame = undefined;
          await this.root.writeReplay(result.replayId, replay);
          r.games.push(result);
          this.active = undefined;
          await this.save();
          draw = this.next();
        }
      }
      r.status = 'finished';
      r.finishedAt = new Date().toISOString();
    } catch (error) {
      r.status = 'paused';
      r.error = host.signal.aborted ? '比赛已暂停，已保存进度' : (error as Error).message;
    } finally {
      this.active = undefined;
      this.viewFrame = undefined;
      await this.save();
    }
  }

  /** 取开赛前最后一份有效稿，改稿失败时继续使用旧稿。 */
  private currentVersion(player: number, stage: number, index: number) {
    const run = this.record.runs.findLast(r => r.player === player && r.stage <= stage && r.status === 'finished'
      && r.hash && (r.after ?? 0) <= index);
    if (!run) throw new Error('选手没有可用的封存版本');
    return run;
  }

  private async code(host: ArenaHost, player: number, count: number, afterRound: number | undefined,
    settings: NonNullable<ArenaRecord['stages'][number]['intermission']> | ArenaRecord['stages'][number], team: number[]) {
    const r = this.record, stage = r.stage;
    const after = afterRound === undefined ? undefined : r.games.length;
    const prior = r.runs.findLast(old => old.stage === stage && old.afterRound === afterRound && old.player === player);
    if (prior?.status === 'finished') return;
    if (prior?.hash) {
      await (await this.root.openChild(prior.id)).readFinal(prior.hash);
      prior.status = 'finished';
      prior.finishedAt ??= new Date().toISOString();
      await this.save();
      return;
    }
    if (prior?.timedOut && afterRound !== undefined) return;
    if (prior?.timedOut || prior?.remainingMs === 0) throw new Error(r.entrants[player].name + ' 编程超时且没有提交');
    if (prior) prior.status = 'failed';
    const run: ArenaRun = {
      id: randomUUID(), player, stage, status: 'queued', limitSeconds: settings.minutes * 60,
      ...(afterRound !== undefined && { afterRound, after }),
      opponents: [], tests: [], actions: [],
      remainingMs: prior?.remainingMs ?? settings.minutes * 60_000,
      previousAttempt: prior?.remainingMs ? { remainingMs: prior.remainingMs } : undefined,
    };
    const workspace = await this.root.openChild(run.id, true);
    const program = new ArenaProgram(r, run, this.root, workspace, () => this.save(), count, settings, team);
    r.runs.push(run);
    this.programs.set(run.id, program);
    try {
      await this.save();
      host.signal.throwIfAborted();
      if (afterRound === undefined && r.stages[stage].skipOpening && program.previous) {
        const source = await arenaSource(this.root, program.previous);
        await workspace.writeFinal(source);
        run.hash = hashSource(source);
        run.inherited = run.hash;
        run.carried = true;
      } else await host.program(program);
      if (!run.hash) throw new Error(r.entrants[player].name + ' 没有有效提交。' + (run.error ?? ''));
      await workspace.readFinal(run.hash);
      run.status = 'finished';
    } catch (error) {
      run.status = 'failed';
      run.error = (error as Error).message;
      if (host.signal.aborted) throw error;
      if (run.hash) {
        await workspace.readFinal(run.hash);
        run.status = 'finished';
      } else if (run.timedOut && program.previous) {
        if (afterRound === undefined) {
          const source = await arenaSource(this.root, program.previous);
          await workspace.writeFinal(source);
          run.hash = hashSource(source);
          run.inherited = run.hash;
          run.carried = true;
          run.status = 'finished';
        }
        // 中场超时保留上次有效稿，版本号继续指向原稿。
      } else throw error;
    } finally {
      if (!host.signal.aborted) run.finishedAt = new Date().toISOString();
      this.programs.delete(run.id);
      await this.save();
    }
  }

  version(id: string) {
    const run = this.record.runs.find(r => arenaVersion(r) === id && r.hash && r.status === 'finished');
    if (!run) throw new RangeError('请选择这届比赛已封存的 Bot 版本');
    return run;
  }

  /** 赛后可混选不同阶段的作品与系统 Bot 打友谊赛，不调用模型，不改变签表与积分。 */
  async exhibit(input: z.infer<typeof EXHIBITION>, signal: AbortSignal) {
    const { stage: stageIndex, teamSize, versions, map } = input;
    const { game, stages, exhibitions } = this.record;
    const stage = stages[stageIndex];
    if (this.record.status !== 'finished' || exhibitions.length >= MAX_EXHIBITIONS) throw new RangeError('请在比赛结束后进行自由对战，每届最多 128 局');
    if (!stage || !stage.maps.includes(map) || versions.length > arenaCapacity(game) ||
      versions.every(id => id === 'system') || versions.length % teamSize || versions.length <= teamSize) throw new RangeError('对战地图、组队或版本选择无效');
    const choices = versions.map(id => id === 'system' ? null : this.version(id));
    const draw = {
      stageIndex, stage: stage.name ?? '第' + (stageIndex + 1) + '阶段', index: exhibitions.length, round: 1,
      players: choices.map(c => c?.player ?? -1), teams: choices.map((_, i) => 1 + Math.floor(i / teamSize)),
      map, seed: input.seed ?? randomInt(MAX_MATCH_SEED + 1),
    };
    const { result, replay } = await playArena(this.record, this.root, draw, choices, signal);
    await this.root.writeReplay(result.replayId, replay);
    exhibitions.push(result);
    await this.save();
    return result;
  }
}
