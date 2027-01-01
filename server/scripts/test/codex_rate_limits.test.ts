import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nativeCodexPath } from '../../lilanode/server/scripts/agent_tools/codex/compact.js';
import { normalizeCodexRateLimits, queryCodexLimits } from '../../lilanode/server/scripts/agent_tools/codex/rate_limits.js';

test('只发初始化和只读查询，读取多个窗口并单列 credits', async () => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new PassThrough(), stderr: new PassThrough() });
  const requests: string[] = [];
  child.stdin.on('data', chunk => {
    const request = JSON.parse(String(chunk));
    requests.push(request.method);
    if (request.id === 1) child.stdout.write('{"id":1,"result":{}}\n');
    if (request.id === 2) child.stdout.write(JSON.stringify({ id: 2, result: { rateLimitsByLimitId: {
      codex: { limitName: 'Codex', primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 2_000_000_000 },
        secondary: { usedPercent: 80, windowDurationMins: 10080, resetsAt: null },
        credits: { hasCredits: true, unlimited: false, balance: '17.5' } },
      other: { limitName: null, limitId: 'other', primary: { usedPercent: 100 } },
    } } }) + '\n');
  });
  assert.deepEqual(await queryCodexLimits(child as unknown as ChildProcessWithoutNullStreams, 500), [
    { label: 'Codex · 5 小时额度', remaining: 75, unit: '%', resetsAt: 2_000_000_000_000 },
    { label: 'Codex · 1 周额度', remaining: 20, unit: '%' },
    { label: 'Codex · 账户积分', remaining: 17.5, unit: 'credits' },
    { label: 'other · 主要额度', remaining: 0, unit: '%' },
  ]);
  assert.deepEqual(requests, ['initialize', 'initialized', 'account/rateLimits/read']);
});

test('兼容旧快照，忽略无效窗口与无限 credits', () => {
  assert.deepEqual(normalizeCodexRateLimits({ rateLimitsByLimitId: {}, rateLimits: {
    primary: { usedPercent: 150 }, secondary: { usedPercent: -1 }, credits: { unlimited: true, balance: '999' },
  } }), [{ label: '主要额度', remaining: 0, unit: '%' }]);
});

/** 仅用空临时 home 验证本机 CLI 能响应、退出，不导入账户凭据。 */
test('本机 Codex app-server 在隔离空目录中启动并可清理', async () => {
  const home = await mkdtemp(join(tmpdir(), 'codex-rate-limits-'));
  try {
    const child = spawn(nativeCodexPath(), ['-c', 'cli_auth_credentials_store="file"', 'app-server', '--listen', 'stdio://'], {
      cwd: home, windowsHide: true, env: { HOME: home, USERPROFILE: home, CODEX_HOME: home, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    });
    const closed = once(child, 'close');
    await assert.rejects(queryCodexLimits(child, 7000), /^Error: Codex 额度读取失败$/);
    await closed;
  } finally { await rm(home, { recursive: true, force: true }); }
});
