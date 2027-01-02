import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import tank from '../../config/agents/tank.json' with { type: 'json' };
import arena from '../../config/agents/arena.json' with { type: 'json' };
import snake from '../../lilanode/server/config/agents/games/snake01.json' with { type: 'json' };
import { AGENT_EVENT } from '../../resources/scripts/common/agent_lab_protocol.js';
import { arenaStage } from '../../resources/scripts/common/games/shared/arena.js';
import { hashSource } from '../features/agent_lab/agent_workspace.js';
import { ARENA_ENTRY, validateArena, type ArenaGame } from '../features/agent_lab/arena_field.js';
import { ArenaMatch } from '../features/agent_lab/arena_match.js';
import type { ArenaProgram } from '../features/agent_lab/arena_program.js';

const SOURCE_LIMIT = 48_000;
const DRIVER = 'export default class Bot { decide() { return { turn: .4, throttle: .6, fire: true, use: false }; } }';

/** 只代替模型的提交行为，磁盘工作区、签表、QuickJS、录像和检查点都走真实代码。 */
async function fixture(t: TestContext, game: ArenaGame, stages: object[], count: number) {
  const owner = { id: 12, username: 'offline-' + randomUUID() };
  const archive = join(process.cwd(), '.bin', 'arena_' + game + '_' + owner.id + '_' + hashSource(owner.username).slice(0, 24));
  t.after(() => rm(archive, { recursive: true, force: true, maxRetries: 3 }));
  const seats = Array.from({ length: count }, (_, i) => ({ aiUserId: i + 1, runtime: 'mastra' as const }));
  const entrants = seats.map((seat, i) => ({ ...seat, name: '选手 ' + i, username: 'seat' + i }));
  const entry = ARENA_ENTRY.parse({ name: '离线赛程测试', configId: 'standard', stages, scoring: 'last', seats, seed: 123 });
  assert.equal(validateArena(game, entry), undefined);
  const simulation = game === 'tank' ? { ...tank.simulation, maxTicks: 90 } : snake[0].simulation;
  const match = await ArenaMatch.create(owner, game, entry, entrants, {
    id: 'standard', runtime: { simulation, maxTurns: game === 'tank' ? 90 : 320 },
  }, SOURCE_LIMIT);
  const reopen = () => ArenaMatch.open(owner, game, match.record.id, SOURCE_LIMIT);
  const signal = AbortSignal.timeout(60_000);
  const execute = (target: ArenaMatch, program: (p: ArenaProgram) => Promise<void>) =>
    target.execute({ signal, withRoom: task => task(), program });
  return { match, reopen, signal, execute };
}

async function submit(program: ArenaProgram, source: string) {
  await program.workspace.writeFinal(source);
  program.run.hash = hashSource(source);
}

test('断线后仅续写本人未交卷的草稿，重排队不刷新计时或训练次数', { timeout: 70_000 }, async t => {
  const source = await readFile(new URL('./fixtures/snake_agent_bot.js', import.meta.url), 'utf8');
  const stage = { ...arenaStage(3, ['board'], snake[0].rules), rounds: 1 };
  const { match, reopen, signal, execute } = await fixture(t, 'snake01', [stage], 3);
  const remainingMs = 789_321;
  await execute(match, async p => {
    if (p.run.player !== 0) return submit(p, source);
    const hash = await p.workspace.writeDraft(source);
    p.observe(AGENT_EVENT.candidate, { hash, summary: '首稿' });
    await p.benchmark(source, 1, signal);
    p.run.remainingMs = remainingMs;
    throw new Error('模拟连接中断');
  });
  assert.equal(match.record.status, 'paused');
  assert.match(match.record.error!, /模拟连接中断/);
  const sealed = match.record.runs.filter(run => run.status === 'finished').map(run => run.id);
  assert.equal(sealed.length, 2);
  const queued = await reopen();
  await execute(queued, async () => { throw new Error('排队期间服务关闭'); });
  assert.equal(queued.record.status, 'paused');
  assert.match(queued.record.error!, /排队期间/);
  const recovered = await reopen();
  await execute(recovered, async p => {
    assert.equal(p.run.player, 0);
    assert.equal(p.run.previousAttempt?.remainingMs, remainingMs);
    assert.equal(p.usedBatches, 1);
    assert.equal(await p.resumedDraft(), source);
    assert.equal(p.previouslyVerified(source), true);
    assert.equal(p.previouslyVerified(source + ' '), false);
    const review = JSON.parse((await p.review({ replayId: 'T1', seat: 0, from: 0, count: 5 })).report);
    assert.equal(review.game.ref, 'T1');
    assert.equal(review.detail.frames.at(-1).turn, Math.min(review.game.tick, review.game.mine.stats.survival + 1));
    assert.throws(() => p.repeatBatch({ batch: 8 }), /只能选择本人/);
    p.repeatBatch({ batch: 1 });
    const comparison = await p.benchmark(source, 2, signal);
    assert.ok(comparison.matches.every(g => g.comparison?.pointsDelta === 0 && g.comparison?.survivalDelta === 0));
    assert.deepEqual(p.run.tests.map(t => t.repeatOf), [0, 1]);
    assert.deepEqual(JSON.parse(p.history({ offset: 0 }).report).myTests.map((g: { ref: string }) => g.ref), ['T1', 'T2', 'T3', 'T4']);
    await submit(p, source);
  });
  assert.equal(recovered.record.status, 'finished', recovered.record.error);
  assert.equal(recovered.record.games.length, 1);
  assert.equal(recovered.record.runs.length, 5);
  assert.ok(sealed.every(id => recovered.record.runs.some(r => r.id === id && r.status === 'finished')));
  const done = await reopen();
  await execute(done, async () => { assert.fail('不可重赛'); });
  assert.equal(done.record.games[0].replayId, recovered.record.games[0].replayId);
});

test('首轮没有有效版本且预算耗尽时不再启动任何模型', async t => {
  const stage = { ...arenaStage(3, ['board'], snake[0].rules), rounds: 1 };
  const { match, reopen, execute } = await fixture(t, 'snake01', [stage], 3);
  await execute(match, async p => {
    if (p.run.player === 0) p.run.batches = arena.maxTestBatches;
    throw new Error('模拟无有效提交');
  });
  const retry = await reopen();
  assert.match(retry.snapshot(false).resumeIssue!, /训练次数已用完/);
  let resumed = false;
  await execute(retry, async () => { resumed = true; });
  assert.equal(resumed, false);
  const first = retry.record.runs.find(r => r.player === 0)!;
  first.remainingMs = 0;
  assert.match(retry.resumeIssue()!, /编程时间已用完/);
});

test('八人分组混战、三队双人排名、个人双败连续推进，训练与友谊赛独立于成绩', { timeout: 70_000 }, async t => {
  const stage = arenaStage(8, ['depot', 'canal']);
  const { match, reopen, signal, execute } = await fixture(t, 'tank', [
    { ...stage, system: 'groups', groups: 2, rounds: 2, advance: 6 },
    { ...stage, teamSize: 2, rounds: 3, advance: 4 },
    { ...stage, system: 'double', melee: false, rounds: 1, bestOf: 1 },
  ], 8);
  let trained = false;
  await execute(match, async p => {
    if (p.run.stage === 1 && !trained) {
      trained = true;
      const history = JSON.parse(p.history({ offset: 0 }).report);
      assert.equal(history.games.length, 4);
      assert.equal(history.slots, 4);
      // 8 人中排除自己和当前搭档，另加系统陪练。
      assert.equal(history.available.length, 7);
      await p.setOpponents({ opponents: history.selected });
      const batch = await p.benchmark(DRIVER, 1, signal);
      assert.equal(batch.passed, true, batch.report);
      for (const g of p.run.tests) {
        assert.equal(g.versions.length, 6);
        assert.equal(g.versions[g.seat], 'draft');
        assert.equal(g.teams[g.versions.indexOf('system')], g.teams[g.seat]);
        assert.equal(g.versions.filter(v => v.startsWith('S1-')).length, 4);
      }
      await p.setOpponents({ opponents: ['system'] });
      p.repeatBatch({ batch: 1 });
      const replay = await p.benchmark(DRIVER, 2, signal);
      for (const [i, old] of p.run.tests.slice(0, 2).entries()) {
        const newer = p.run.tests[i + 2];
        for (const key of ['map', 'seat', 'versions', 'teams', 'seed', 'stats', 'ranks', 'players'] as const) {
          assert.deepEqual(newer[key], old[key]);
        }
        assert.notEqual(newer.replayId, old.replayId);
        assert.equal(replay.matches[i].comparison?.killsDelta, 0);
      }
      assert.equal(JSON.parse(p.history({ offset: 0 }).report).repeatBatch, undefined);
      assert.deepEqual(p.run.opponents, ['system']);
      await p.benchmark(DRIVER, 3, signal);
      assert.deepEqual(p.run.tests.map(t => t.seat), [0, 1, 0, 1, 2, 3]);
      assert.equal(p.run.tests[4].versions.filter(v => v === 'system').length, 5);
    }
    await submit(p, DRIVER);
  });
  assert.equal(match.record.status, 'finished', match.record.error);
  assert.equal(trained, true);
  const result = match.snapshot(false);
  assert.deepEqual(result.stages.map((_, stage) => result.runs.filter(r => r.stage === stage).length), [8, 6, 4]);
  assert.equal(result.games.filter(g => g.stageIndex === 0).length, 4);
  assert.equal(result.games.filter(g => g.stageIndex === 1 && new Set(g.teams).size === 3 && g.players.length === 6).length, 3);
  assert.ok(result.games.some(g => g.bracket === 'lower'));
  assert.equal(result.games.filter(g => g.bracket === 'final').length, 1);
  assert.ok(result.games.every(g => g.versions.every((id, i) => match.version(id).player === g.players[i])));
  assert.deepEqual(result.totals.slice(0, 4).map(row => row.rank), [1, 2, 3, 4]);
  assert.equal(result.totals.reduce((n, r) => n + r.played, 0), result.games.reduce((n, g) => n + g.players.length, 0));
  const extra = await match.exhibit({ stage: 0, teamSize: 1, map: 'depot', versions: ['S1-P1', 'system'], seed: 123 }, signal);
  const saved = await reopen();
  assert.ok(await saved.replay(extra.replayId));
  assert.deepEqual(saved.snapshot(false).totals, result.totals);
  const past = saved.snapshot(false, 0);
  assert.equal(past.stage, 0);
  assert.equal(past.exhibitions.length, 0);
  assert.equal(past.tables.length, 1);
  assert.equal(past.runs.length, 8);
  assert.equal(past.games.length, 4);
});

for (const game of ['snake01', 'tank'] as const) {
  test(game + ' 完整轮中场、断点续赛与跨阶段晋级沿用真实作品', { timeout: 70000 }, async t => {
    const source = game === 'tank' ? DRIVER : await readFile(new URL('./fixtures/snake_agent_bot.js', import.meta.url), 'utf8');
    const maps = game === 'tank' ? ['depot', 'canal'] : ['compact', 'wide'];
    const start = { ...arenaStage(4, maps, game === 'tank' ? {} : snake[0].rules), rounds: 2, advance: 2,
      gamesPerRound: 2, mapPlan: maps, roundRules: true, drawRules: true, turnLimit: 3, timeoutRule: 'draw',
      intermission: { every: 1, minutes: 3, training: 1, matchesPerTest: 1, opponents: true } };
    const finish = { ...arenaStage(2, maps, start.rules), system: 'single', rounds: 1, bestOf: 3,
      roundRules: true, drawRules: true, opponentDivisor: 2, turnLimit: 5, skipOpening: true };
    const { match, signal, execute, reopen } = await fixture(t, game, [start, finish], 4);
    const sessions = new Set<string>();
    await execute(match, async p => {
      assert.equal(p.run.stage, 0);
      const key = p.run.player + '/' + (p.run.afterRound ?? 0);
      assert.ok(!sessions.has(key));
      sessions.add(key);
      if (p.run.afterRound) {
        assert.equal(p.run.afterRound, 1);
        assert.equal(p.run.after, 2);
        assert.equal(p.run.limitSeconds, 180);
        assert.equal(p.budget.matchesPerTest, 1);
        assert.equal(p.previous?.stage, 0);
        if (p.run.player === 0) {
          await p.setOpponents({ opponents: ['S1-P2'] });
          await p.benchmark(source, 1, signal);
          assert.ok(p.run.tests[0].versions.includes('S1-P2'));
          assert.ok(p.run.tests[0].tick <= 3);
        }
        if (p.run.player === 3) throw new Error('模拟改稿连接中断');
      }
      await submit(p, source);
    });
    assert.equal(match.record.status, 'paused', match.record.error);
    assert.equal(match.record.games.length, 2);
    assert.equal(sessions.size, 8);
    assert.equal(match.snapshot(false).tables.length, 1);
    const recovered = await reopen();
    let resumed = 0;
    await execute(recovered, async p => {
      assert.equal(p.run.player, 3);
      assert.equal(p.run.afterRound, 1);
      resumed++;
      await submit(p, source);
    });
    assert.equal(recovered.record.status, 'finished', recovered.record.error);
    assert.equal(resumed, 1);
    const report = recovered.snapshot(false);
    assert.deepEqual(report.games.slice(0, 4).map(g => g.map), [maps[0], maps[0], maps[1], maps[1]]);
    assert.ok(report.games.slice(2, 4).every(g => g.versions.every(v => v.endsWith('-R1'))));
    assert.ok(report.games.slice(0, 4).every(g => g.stopReason === 'timeout' && !g.winnerTeam && g.ranks.every(n => n === 1)));
    assert.equal(report.games[4].bestOf, 3);
    assert.equal(report.games[4].draw?.divisor, 2);
    assert.equal(report.runs.filter(r => r.carried).length, 2);
    assert.deepEqual((await reopen()).snapshot(false, 0).tables, report.tables.slice(0, 1));
  });
}
