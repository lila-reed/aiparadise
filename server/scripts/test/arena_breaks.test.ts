import assert from 'node:assert/strict';
import test from 'node:test';
import { arenaStage } from '../../resources/scripts/common/games/shared/arena.js';
import { arenaVersion, type ArenaRecord, type ArenaRun } from '../features/agent_lab/arena_field.js';
import { arenaWindow } from '../features/agent_lab/arena_match.js';
import { arenaBudget, arenaTrainingBudget, ArenaProgram, ARENA_TOOLS } from '../features/agent_lab/arena_program.js';
import type { AgentWorkspace } from '../features/agent_lab/agent_workspace.js';

/** 完整轮结束后才开放改稿，同一轮内的系列局不会重复开放。 */
test('中场按完整轮开放并继承阶段额度', () => {
  const stage = { ...arenaStage(4, ['board']), training: 3, matchesPerTest: 2,
    intermission: { every: 2, minutes: 3, training: 0 } };
  assert.equal(arenaWindow(stage, 0, 1)?.settings.minutes, stage.minutes);
  assert.equal(arenaWindow(stage, 2, 2), undefined);
  assert.equal(arenaWindow(stage, 1, 2), undefined);
  const window = arenaWindow(stage, 2, 3);
  assert.equal(window?.afterRound, 2);
  assert.equal(window?.settings.minutes, 3);
  assert.equal(arenaTrainingBudget(window!.settings).training, 0);
  assert.equal(arenaTrainingBudget(window!.settings).matchesPerTest, 2);
});

function run(player: number, stage = 0, afterRound?: number): ArenaRun {
  return { id: String(player) + '-' + stage + '-' + (afterRound ?? 0), player, stage, afterRound,
    status: 'finished', hash: 'sealed', limitSeconds: 60, opponents: [], tests: [], actions: [] };
}

test('历史版本只开放已上场的对手并保护当前队友', async () => {
  const old = [0, 1, 2, 3].map(p => run(p));
  const current = { ...run(0, 0, 2), after: 4, status: 'queued' as const };
  const future = run(4, 1);
  const stage = { ...arenaStage(4, ['board']), teamSize: 2, training: 2 };
  const record = { game: 'snake01', stages: [stage], runs: [...old, current, future],
    games: [{ index: 0, versions: old.map(arenaVersion) }, { index: 4, versions: [arenaVersion(future)] }] } as unknown as ArenaRecord;
  const workspace = {} as AgentWorkspace;
  const program = new ArenaProgram(record, current, workspace, workspace, async () => {}, 4, stage, [0, 1]);
  assert.equal(program.previous, old[0]);
  await assert.rejects(program.setOpponents({ opponents: ['S1-P2'] }));
  await assert.rejects(program.setOpponents({ opponents: ['S2-P5'] }));
  await program.setOpponents({ opponents: ['S1-P3'] });
  assert.deepEqual(current.opponents, ['S1-P3']);
});

test('同窗口恢复累加训练与复盘额度', () => {
  const prior = { ...run(0), batches: 2, knowledgeUsed: 1, reviewsUsed: 2 };
  assert.equal(arenaBudget([prior], 3).remaining, 1);
  const current = { ...run(0), id: 'retry', status: 'queued' as const };
  const stage = { ...arenaStage(2, ['board']), training: 3, knowledge: 1, reviews: 3 };
  const record = { game: 'snake01', stages: [stage], runs: [prior, current], games: [] } as unknown as ArenaRecord;
  const workspace = {} as AgentWorkspace;
  const program = new ArenaProgram(record, current, workspace, workspace, async () => {}, 2);
  assert.equal(program.usedBatches, 2);
  assert.equal(program.canUse(ARENA_TOOLS.guide), false);
  assert.equal(program.canUse(ARENA_TOOLS.review), true);
  program.consume(ARENA_TOOLS.review);
  assert.equal(program.canUse(ARENA_TOOLS.review), false);
});
