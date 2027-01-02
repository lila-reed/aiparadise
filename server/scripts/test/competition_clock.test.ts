import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { CompetitionClock } from '../features/agent_lab/competition_clock.js';

test('比赛硬计时包含普通操作，重叠的测试到最后一份录像送达才恢复，失败也恢复', async () => {
  let now = 0;
  const clock = new CompetitionClock(1200, () => now);
  try {
    now = 5000;
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const a = clock.simulate(() => first.promise);
    now += 50000;
    const b = clock.simulate(() => second.promise);
    first.resolve();
    await a;
    now += 60000;
    assert.deepEqual(clock.snapshot(), { remainingMs: 1195000, paused: true });
    assert.equal(clock.pausedMs, 110000);
    second.reject(new Error('录像写入失败'));
    await assert.rejects(b, /写入失败/);
    assert.equal(clock.snapshot().paused, false);
    now += 1194999;
    assert.equal(clock.snapshot().remainingMs, 1);
    clock.check();
    now++;
    assert.throws(() => clock.check(), /编程时间已用完/);
    assert.ok(clock.signal.aborted);
    await assert.rejects(clock.simulate(async () => assert.fail()), /编程时间已用完/);
  } finally { clock.stop(); }
});

test('超时主动中断正在生成的模型，无需等到下一次工具调用', { timeout: 5000 }, async () => {
  const clock = new CompetitionClock(0.04);
  await once(clock.signal, 'abort');
  assert.equal(clock.stop().remainingMs, 0);
});

test('提前交卷冻结读数并拒绝后续模拟', async () => {
  let now = 0;
  const clock = new CompetitionClock(900, () => now);
  now = 24500;
  assert.equal(clock.stop().remainingMs, 875500);
  now += 900000;
  assert.equal(clock.stop().remainingMs, 875500);
  assert.equal(clock.signal.aborted, false);
  await assert.rejects(clock.simulate(async () => assert.fail()), /已经结束/);
});
