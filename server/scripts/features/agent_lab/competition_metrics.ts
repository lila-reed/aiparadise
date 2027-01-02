import { getSqliteManager } from '../../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { teamPlacements } from '../../../resources/scripts/common/games/shared/tournament_melee.js';
import { decisionTotals, type DecisionTime } from './decision_time.mjs';
import { readProgramMetrics, type ProgramMetrics } from './program_metrics.js';
import type { AgentWorkspace } from './agent_workspace.js';
import type { ArenaMatch } from './arena_match.js';
import type { MatchArchive } from './match_archive.js';
import { matchHistory } from './match_history.js';
import { readRevisions } from './ra2_intermission.js';
import { CUP_STAGES } from './ra2_cup_field.js';
import type { Ra2CupMatch } from './ra2_cup_match.js';

/** 编程窗口与实际使用的报名席位对应。after 是全局已赛局数，绝不拿队号当玩家索引。 */
interface Window {
  id: string;
  player: number;
  stage: number;
  after?: number;
  hash?: string;
  carried?: boolean;
  finishedAt?: string;
  remainingMs?: number;
  limitSeconds?: number;
}
type Coding = Window & ProgramMetrics;
interface Appearance {
  player: number;
  stage: number;
  kind: 'training' | 'official' | 'baseline';
  index: number;
  map?: string;
  result?: string;
  runId?: string;
  replayId?: string;
  timing?: DecisionTime | null;
}

/** 对每个选手分别合并原始频数。训练仅计本人发起且本人上场的对局。 */
export function aggregateMetrics(programs: Coding[], games: Appearance[]) {
  const rows = new Map<number, ReturnType<typeof create>>();
  function create(player: number) {
    return { player, windows: 0, lines: null as number | null, tokens: null as number | null, missingTokens: 0,
      submissions: 0, tools: Object.create(null) as Record<string, number>, lastSubmission: null as string | null,
      training: 0, wins: 0, draws: 0, losses: 0, official: 0, measured: 0, times: decisionTotals() };
  }
  function get(player: number) {
    if (!rows.has(player)) rows.set(player, create(player));
    return rows.get(player)!;
  }
  for (const p of programs) {
    const row = get(p.player);
    if (!p.carried) {
      row.windows++;
      if (p.lines !== null) row.lines = (row.lines ?? 0) + p.lines;
    }
    // 超时沿用旧稿仍可能消耗了模型用量。直接跳过编程时没有生成事件。
    if (p.tokens !== null) row.tokens = (row.tokens ?? 0) + p.tokens;
    else if (!p.carried || p.startedAt) row.missingTokens++;
    row.submissions += p.submissions;
    if (p.submittedAt && (!row.lastSubmission || row.lastSubmission < p.submittedAt)) row.lastSubmission = p.submittedAt;
    for (const [name, n] of Object.entries(p.tools)) row.tools[name] = (row.tools[name] ?? 0) + n;
  }
  for (const g of games) {
    if (g.kind === 'baseline') continue;
    const row = get(g.player);
    if (g.kind === 'training') {
      row.training++;
      if (g.result === '胜') row.wins++;
      if (g.result === '平') row.draws++;
      if (g.result === '负') row.losses++;
    } else row.official++;
    if (g.timing?.count) { row.measured++; row.times.merge(g.timing); }
  }
  return [...rows.values()].sort((a,b) => a.player - b.player).map(({ times, ...row }) =>
    ({ ...row, timing: timingSummary(times.summary(false)) }));
}

/** 频数保留在宿主归档，网页只需要汇总值。 */
function timingSummary(timing?: DecisionTime | null) {
  if (!timing?.count) return null;
  const { count, totalUs, medianUs, maxUs } = timing;
  return { count, totalUs, meanUs: totalUs / count, medianUs, maxUs };
}

async function report(root: AgentWorkspace, owner: number, id: string, stages: string[], runs: Window[], games: Appearance[]) {
  const programs: Coding[] = [];
  for (const run of runs) {
    const record = getSqliteManager().agentRuns.findAgentRun(run.id, owner, id);
    const metrics = readProgramMetrics(run.id);
    const hash = run.hash ?? record?.source_hash;
    if (hash && metrics.lines === null) {
      // 旧版提交事件没有行数，只在按需查看时读取本席经过哈希核验的正式稿。
      const source = await root.openChild(run.id).then(ws => ws.readFinal(hash)).catch(() => undefined);
      if (source !== undefined) metrics.lines = source.split(/\r?\n/).length - Number(source.endsWith('\n'));
    }
    if (hash && !metrics.finalized && !metrics.submissions) metrics.submittedAt = run.finishedAt ?? null;
    programs.push({ ...metrics, id: run.id, player: run.player, stage: run.stage, after: run.after,
      remainingMs: run.remainingMs ?? record?.remaining_ms ?? undefined, limitSeconds: run.limitSeconds,
      carried: run.carried, finishedAt: run.finishedAt });
  }
  return { stages, overall: aggregateMetrics(programs, games),
    tables: stages.map((_, i) => aggregateMetrics(programs.filter(p => p.stage === i), games.filter(g => g.stage === i))),
    programs, games: games.map(g => ({ ...g, timing: timingSummary(g.timing) })) };
}

/** 贪吃蛇、坦克多阶段比赛（包括每个独立改稿窗口）。 */
export function arenaMetrics(match: ArenaMatch) {
  const { record: r, root } = match;
  const games: Appearance[] = [];
  const windows = r.runs.map(run => {
    for (const t of run.tests) {
      const row = teamPlacements(t, r.stages[run.stage].placementPoints).get(t.teams[t.seat]);
      games.push({ player: run.player, stage: run.stage, kind: 'training', index: t.index, map: t.map,
        replayId: t.replayId, runId: run.id, timing: t.decisions?.[t.seat],
        result: row?.outcome === 'wins' ? '胜' : row?.outcome === 'draws' ? '平' : '负' });
    }
    const { id, player, stage, after, hash, carried, finishedAt, remainingMs, limitSeconds } = run;
    return { id, player, stage, after, hash, carried, finishedAt, remainingMs, limitSeconds };
  });
  for (const game of r.games) game.players.forEach((player, seat) => {
    if (player >= 0) games.push({ player, stage: game.stageIndex, kind: 'official', index: game.index,
      map: game.map, replayId: game.replayId, timing: game.decisions?.[seat] });
  });
  return report(root, r.owner, r.id, r.stages.map((s, i) => s.name || '第 ' + (i + 1) + ' 阶段'), windows, games);
}

/** 专项杯赛中两人一队，每队第一个控制器属于选手。 */
export function cupMetrics(match: Ra2CupMatch) {
  const { record: r, root } = match;
  const games: Appearance[] = [];
  const windows: Window[] = [];
  for (const run of r.runs) {
    const player = run.team, stage = CUP_STAGES.indexOf(run.stage);
    const { id, hash, finishedAt, remainingMs, limitSeconds } = run;
    if (run.previousAttempt) windows.push({ id: run.previousAttempt.id, player, stage, finishedAt: run.previousAttempt.finishedAt });
    windows.push({ id, player, stage, hash, finishedAt, remainingMs, limitSeconds });
    run.tests.forEach((t, index) => games.push({ player, stage, index, kind: 'training', map: t.summary.map,
      runId: run.id, replayId: t.replayId, timing: t.summary.decisions?.[0], result: t.result }));
  }
  r.games.forEach((g, index) => g.teams.forEach((player, side) => {
    if (player < r.entrants.length) games.push({ player, stage: CUP_STAGES.indexOf(g.stage), index, kind: 'official',
      map: g.map, replayId: g.replayId, timing: g.decisions?.[side * 2] });
  }));
  return report(root, r.owner, r.id, ['第一循环', '第二循环', 'G1', 'G2', 'G3', '决赛'], windows, games);
}

interface SavedGame {
  stageIndex?: number;
  players?: number[];
  map?: string;
  replayId?: string;
  candidateSeat?: number | null;
  result?: string;
  decisions?: (DecisionTime | null)[];
}

/** 红警普通赛和三款游戏的单阶段历史。重放旧赛程时只关联该次实际使用的改稿。 */
export async function matchMetrics(archive: MatchArchive, simulationId: string) {
  const { record: r, workspace } = archive;
  const { summary } = await archive.readSimulation(simulationId);
  if (!summary) throw new Error('没有可统计的赛程');
  const rules = (summary.rules ?? r.rules) as { stages?: { name: string; opening?: { minutes: number }; intermission?: {minutes: number} }[]; arena?: string };
  const windows: Window[] = r.players.map(({ input }, player) => ({
    player, stage: 0, id: input.id, limitSeconds: input.runOptions.timeLimitSeconds,
  }));
  const revisions = await readRevisions(archive);
  if (revisions?.simulationId === simulationId) for (const run of revisions.runs) {
    const phase = rules.stages?.[run.stageIndex];
    const minutes = (run.stageGames ? phase?.intermission : phase?.opening)?.minutes;
    windows.push({ id: run.id, player: run.player, stage: run.stageIndex, after: run.stageGames ? run.after : undefined,
      hash: run.hash, finishedAt: run.finishedAt, remainingMs: run.remainingMs, limitSeconds: minutes && minutes * 60 });
  }
  const games: Appearance[] = [];
  for (const run of windows) {
    const tests = matchHistory().trainingGames(run.id) as SavedGame[];
    tests.forEach((g, index) => games.push({ player: run.player, stage: run.stage, index, runId: run.id,
      kind: g.candidateSeat === null ? 'baseline' : 'training', map: g.map, replayId: g.replayId,
      result: g.result, timing: g.decisions?.[g.candidateSeat ?? 0] }));
  }
  const official = (Array.isArray(summary.games) ? summary.games : [summary]) as SavedGame[];
  official.forEach((g, index) => (g.players ?? r.players.map((_, i) => i)).forEach((player, seat) => {
    if (player >= 0 && player < r.players.length) games.push({ player, stage: g.stageIndex ?? 0, kind: 'official', index,
      map: g.map ?? rules.arena, replayId: g.replayId, timing: g.decisions?.[seat] });
  }));
  return report(workspace, r.owner, r.id, rules.stages?.map(s => s.name) ?? ['正式赛'], windows, games);
}
