import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { hasCodexThread, readCodexContext, readCodexThreadContext, codexContextLimits } from '../../lilanode/server/scripts/agent_tools/codex/context_usage.js';

function localDay(date: Date) {
  return [String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')];
}

async function rollout(home: string, date: Date, threadId: string, rows: object[]) {
  const path = join(home, 'sessions', ...localDay(date));
  await mkdir(path, { recursive: true });
  const file = join(path, `rollout-${date.toISOString().replaceAll(':', '-')}-${threadId}.jsonl`);
  await writeFile(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8');
  return file;
}

function tokenCount(total: number, time = new Date().toISOString()) {
  return {
    timestamp: time,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { input_tokens: 9000, output_tokens: 50, total_tokens: 9050 },
        last_token_usage: { input_tokens: 40, output_tokens: 10, total_tokens: total },
      },
    },
  };
}

test('读取最后一次 last_token_usage.total_tokens，而不是累计 usage', async t => {
  const home = await mkdtemp(join(tmpdir(), 'codex-context-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = randomUUID();
  await rollout(home, new Date(), id, [
    { timestamp: new Date().toISOString(), type: 'session_meta', payload: { id } },
    tokenCount(23),
    tokenCount(47),
  ]);
  assert.equal(await readCodexContext(home, id), 47);
});

test('跨日按 thread id 找 rollout，并尊重 SDK 开始时间', async t => {
  const home = await mkdtemp(join(tmpdir(), 'codex-context-days-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = randomUUID();
  const started = Date.now() - 2 * 24 * 60 * 60 * 1000;
  const eventTime = new Date().toISOString();
  await rollout(home, new Date(), id, [tokenCount(81, eventTime)]);
  assert.equal(await readCodexContext(home, id, started), 81);
  assert.equal(await readCodexContext(home, id, started + 60_000), 81);
});

test('压缩后没有新 token_count 时不复用压缩前的旧样本', async t => {
  const home = await mkdtemp(join(tmpdir(), 'codex-context-compact-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = randomUUID();
  await rollout(home, new Date(), id, [
    tokenCount(111, '2026-12-15T08:00:00.000Z'),
    { timestamp: '2026-12-15T08:00:01.000Z', type: 'compaction', payload: {} },
  ]);
  assert.equal(await readCodexContext(home, id), undefined);

  await rollout(home, new Date(), id, [
    tokenCount(111, '2026-12-15T08:00:00.000Z'),
    { timestamp: '2026-12-15T08:00:01.000Z', type: 'event_msg', payload: { type: 'context_compacted' } },
    tokenCount(19, new Date().toISOString()),
  ]);
  assert.equal(await readCodexContext(home, id), 19);
});

test('最新 token_count 无有效 last usage 时不退回旧样本', async t => {
  const home = await mkdtemp(join(tmpdir(), 'codex-context-empty-sample-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = randomUUID();
  await rollout(home, new Date(), id, [
    tokenCount(91),
    { timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 500 } } } },
  ]);
  assert.equal(await readCodexContext(home, id), undefined);
});

test('只接受匹配 thread 文件，忽略其他线程、路径注入及超出查找窗口的旧 rollout', async t => {
  const home = await mkdtemp(join(tmpdir(), 'codex-context-isolation-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = randomUUID();
  await rollout(home, new Date(), randomUUID(), [tokenCount(42)]);
  assert.equal(await readCodexContext(home, id), undefined);
  assert.equal(await readCodexContext(home, '../escape'), undefined);

  const old = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
  const resumedAt = Date.now();
  await rollout(home, old, id, [tokenCount(42, old.toISOString()), tokenCount(77, new Date(resumedAt + 1).toISOString())]);
  assert.equal(await readCodexContext(home, id, old.getTime()), undefined);
  assert.equal(await hasCodexThread(home, id), true, 'resume lookup must find a thread older than the usage sampling window');
  assert.equal(await readCodexThreadContext(home, id, resumedAt), 77, 'resumed thread samples remain visible in its original old-date directory');

  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const yesterdayId = randomUUID();
  const yesterdayStart = Date.now();
  await rollout(home, yesterday, yesterdayId, [tokenCount(88, new Date(yesterdayStart + 1).toISOString())]);
  assert.equal(await readCodexThreadContext(home, yesterdayId, yesterdayStart), 88, 'yesterday session files can record today’s resumed turn');
});

test('只读 rollout 尾部，支持较大文件和缺失文件', async t => {
  const home = await mkdtemp(join(tmpdir(), 'codex-context-tail-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const id = randomUUID();
  const path = await rollout(home, new Date(), id, [tokenCount(62)]);
  const padding = JSON.stringify({ type: 'history', text: 'x'.repeat(300_000) }) + '\n';
  await writeFile(path, padding + JSON.stringify(tokenCount(62)) + '\n', 'utf8');
  assert.equal(await readCodexContext(home, id), 62);
  assert.equal(await readCodexContext(home, randomUUID()), undefined);
});

test('当前模型窗口优先于扩展窗口，缺少目录时不猜测阈值',async t=>{
  const home=await mkdtemp(join(tmpdir(),'codex-window-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  assert.equal((await codexContextLimits(home)).size,0);
  await writeFile(join(home,'models_cache.json'),JSON.stringify({models:[
    {slug:'astra',context_window:272000,max_context_window:872000},
    {slug:'fallback',max_context_window:1001},
    {slug:'unknown',context_window:null},
  ]}));
  assert.deepEqual([...(await codexContextLimits(home))],[['astra',244800],['fallback',900]]);
});
