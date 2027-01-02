import test from 'node:test';
import assert from 'node:assert/strict';
import { decisionTimer, decisionTotals } from '../features/agent_lab/decision_time.mjs';
import { aggregateMetrics } from '../features/agent_lab/competition_metrics.js';

test('frame statistics use all samples across matches and exclude solo controls', () => {
  const first = decisionTotals(), last = decisionTotals();
  for (const us of [1, 2, 3]) first.add(us);
  last.add(100);
  const [row] = aggregateMetrics([], [
    { player: 1, stage: 0, index: 0, kind: 'training', result: '胜', timing: first.summary() },
    { player: 1, stage: 0, index: 1, kind: 'baseline', result: '负', timing: last.summary() },
    { player: 1, stage: 1, index: 0, kind: 'official', timing: last.summary() },
  ]);
  assert.deepEqual(row.timing, { count: 4, totalUs: 106, meanUs: 26.5, medianUs: 2.5, maxUs: 100 });
  assert.equal(row.wins, 1);
  assert.equal(row.training, 1);
  assert.equal(row.official, 1);
});

test('a failed decision still records its time and propagates the error', () => {
  const timer = decisionTimer();
  assert.equal(timer.summary(), null);
  assert.throws(() => timer.measure(() => { throw new Error('sample'); }), /sample/);
  assert.equal(timer.summary()?.count, 1);
});
