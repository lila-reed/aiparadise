import { randomUUID } from 'node:crypto';
import { swissTarget } from '../../../resources/scripts/common/games/shared/tournament_rounds.js';
import { ra2CodingWindow, ra2Version } from '../../../resources/scripts/common/games/ra2/ra2_rules.js';
import { ra2CupEliminated, ra2Standings } from '../../../resources/scripts/common/games/ra2/ra2_tournament.js';
import { stagedStandings, type Ra2StagedFixture } from '../../../resources/scripts/common/games/ra2/ra2_stages.js';
import { FILE_NOT_FOUND } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_constants.js';
import type { MatchArchive } from './match_archive.js';
import type { AgentWorkspace } from './agent_workspace.js';
import type { CompetitionBot } from './simulation_worker.js';
import type { Fixture, PlayedGame, Ra2Service } from './ra2_simulation.js';
import type { Ra2Coding, Ra2Rules, Ra2Simulation } from './ra2_configuration.js';
import { Ra2Program, type Ra2Revision } from './ra2_program.js';

/** 仅第一届自动赛程允许新增版本。原稿重赛不覆盖这些归档。 */
export interface RevisionLog { simulationId: string; runs: Ra2Revision[] }
export async function readRevisions(archive: MatchArchive): Promise<RevisionLog | undefined> {
  try { return await archive.workspace.readMetadata<RevisionLog>('revisions.json'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== FILE_NOT_FOUND) throw error;
  }
}

export function hasBreaks(rules: Ra2Rules) {
  return rules.stages?.some((stage, i) => Boolean(stage.intermission || i && stage.opening)) ?? Boolean(rules.intermission);
}

/** 每个改稿点固定一次参赛名单与历史版本。读取的源码仅用于构造本席稿件或沙箱。 */
export class Ra2Intermissions {
  private writes = Promise.resolve();
  private readonly versions = new Map<string, { player: number; run?: Ra2Revision }>();
  private readonly latest = new Map<number, Ra2Revision>();
  private readonly originals: CompetitionBot[];

  constructor(readonly log: RevisionLog, private readonly archive: MatchArchive, private readonly directory: AgentWorkspace,
    private readonly rules: Ra2Rules, private readonly seed: number, bots: CompetitionBot[], private readonly settings: Ra2Simulation,
    private readonly service: Ra2Service, private readonly signal: AbortSignal,
    private readonly program: (seat: Ra2Program) => Promise<void>, private readonly onWindow: (after: number | undefined) => void) {
    this.originals = bots.slice();
    bots.forEach((_, player) => this.versions.set(ra2Version(player, 0), { player }));
    for (const run of log.runs) if (run.hash) this.register(run);
  }

  private register(run: Ra2Revision) {
    this.versions.set(ra2Version(run.player, run.after), { player: run.player, run });
    this.latest.set(run.player, run);
  }

  /** 通过版本号校验当前对局的上场稿件，重启后也不能偷换成新稿。 */
  versionsFor(fixture: Fixture) {
    return fixture.players.map(player => {
      const run = this.log.runs.findLast(r => r.player === player && r.hash && r.after <= fixture.index);
      return ra2Version(player, run?.after ?? 0);
    });
  }

  private async bot(version: string): Promise<CompetitionBot> {
    const item = this.versions.get(version);
    if (!item) throw new Error('未找到已参赛的封存版本');
    const original = this.originals[item.player];
    const source = item.run
      ? await (await this.archive.openPlayer(item.run.id)).readFinal(item.run.hash!) : original.source;
    return { ...original, source, playerId: version };
  }

  save() {
    const write = this.writes.then(() => this.archive.workspace.writeMetadata('revisions.json', this.log));
    this.writes = write.catch(() => undefined);
    return write;
  }

  /** 仅在下一场确实存在时触发。新赛制按完整轮计数，旧档仍按局计数。 */
  async prepare(fixture: Fixture, games: PlayedGame[], bots: CompetitionBot[]) {
    const stageIndex = fixture.stageIndex ?? 0;
    const phase = this.rules.stages?.[stageIndex] ?? this.rules;
    const completed = games.filter(g => (g.stageIndex ?? 0) === stageIndex);
    const stageGames = completed.length;
    const lastRound = completed.at(-1)?.round ?? 0;
    // 同轮可能包含多组对局，只有下一轮第一局前才开放改稿。
    const stageRounds = phase.roundRules ? lastRound : undefined;
    const budget: Ra2Coding | undefined = phase.roundRules && stageGames && lastRound === fixture.round
      ? undefined : ra2CodingWindow(phase, stageIndex, stageRounds ?? stageGames);
    if (budget) {
      this.onWindow(games.length);
      try {
        const standings = ra2Standings(this.rules, bots.length, games, this.seed);
        const eliminated = this.rules.series === 'cup' ? ra2CupEliminated(this.rules, games) : undefined;
        // 新阶段的空积分榜不能用于复盘。邀请本阶段名单，提供上一阶段的最终积分。
        const prior = !stageGames && this.rules.stages ? stagedStandings(this.rules.stages, bots.length, this.seed,
          games as (PlayedGame & Ra2StagedFixture)[])[stageIndex - 1] : undefined;
        const stage = this.rules.stages?.[stageIndex];
        const target = stage?.roundRules && stage.system === 'swiss' && (!stage.melee || stage.swissWinsRequired) ? swissTarget(stage) : Infinity;
        const players = prior ? prior.rows.filter(row => row.qualified).flatMap(row => row.players)
          : standings.filter(row => !('out' in row && row.out) && !eliminated?.has(row.player)
            && (!('swissWins' in row && 'swissLosses' in row) || Math.max(Number(row.swissWins), Number(row.swissLosses)) < target)).map(row => row.player);
        const history = {
          seed: this.seed, games: games.slice(), directory: this.directory, standings: prior
            ? prior.rows.flatMap(row => row.players.map(player => ({ player, rank: row.rank, points: row.points }))) : standings,
          bot: (v: string) => this.bot(v),
        };
        const jobs = players.map(async (player: number) => {
          this.signal.throwIfAborted();
          const existing = this.log.runs.find(r => r.player === player && r.after === games.length);
          if (existing) {
            // 已经获得过这个窗口，不能通过取消或反复续赛获取额外的改稿时间。
            existing.status = existing.hash ? 'finished' : 'failed';
            return;
          }
          const last = this.latest.get(player);
          const previous = await this.bot(ra2Version(player, last?.after ?? 0));
          const run: Ra2Revision = { id: randomUUID(), player, stageIndex, after: games.length, stageGames,
            ...(stageRounds !== undefined && { stageRounds }), status: 'queued' };
          const workspace = await this.archive.workspace.openChild(run.id, true);
          const program = new Ra2Program(this.archive.record, this.rules, run, workspace, budget, this.settings,
            this.service, () => this.save(), previous.source, history);
          this.log.runs.push(run);
          await this.save();
          try {
            this.signal.throwIfAborted();
            await this.program(program);
            if (!run.hash) throw new Error('未能接续上轮提交');
            await workspace.readFinal(run.hash);
            this.register(run);
            run.status = 'finished';
          } catch (error) {
            run.status = 'failed';
            run.error = (error as Error).message;
            throw error;
          } finally {
            run.finishedAt = new Date().toISOString();
            await this.save();
          }
        });
        const settled = await Promise.allSettled(jobs);
        this.signal.throwIfAborted();
        const failed = settled.find(job => job.status === 'rejected');
        if (failed) throw failed.reason;
        await this.save();
      } finally { this.onWindow(undefined); }
    }
    const versions = this.versionsFor(fixture);
    for (const [index, player] of fixture.players.entries()) {
      if (bots[player].playerId !== versions[index]) bots[player] = await this.bot(versions[index]);
    }
    return versions;
  }
}
