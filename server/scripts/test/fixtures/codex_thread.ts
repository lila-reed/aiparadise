import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { runCodex, type CodexClientOptions, type ThreadOptions } from '../../../lilanode/server/scripts/agent_tools/codex/index.js';

export const TOKEN_SCHEMA = {
  type: 'object',
  properties: { token: { type: 'string' } },
  required: ['token'],
  additionalProperties: false,
} as const;

/** 使用空工作目录，避免将仓库内容附加到测试请求。 */
export async function createWorkspace(context: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'codex-test-'));
  context.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const workingDirectory = join(root, 'work');
  await mkdir(workingDirectory);
  return workingDirectory;
}

/** 让两个独立的 CLI 进程传递随机标记，第二轮提示中不再提供标记。 */
export async function checkResume(client: CodexClientOptions, thread: ThreadOptions, timeoutMs: number): Promise<void> {
  const token = randomUUID();
  const signal = AbortSignal.timeout(timeoutMs);
  const first = await runCodex(`请记住标记 ${token}，不调用工具，只回复这个标记。`, {
    client, thread, turn: { signal },
  });
  assert.equal(first.finalResponse.trim(), token);
  assert.ok(first.threadId);
  const second = await runCodex('不调用工具，按指定 JSON 格式返回上轮标记，字段为 token。', {
    client, thread, threadId: first.threadId, turn: { signal, outputSchema: TOKEN_SCHEMA },
  });
  assert.equal(second.threadId, first.threadId);
  assert.deepEqual(JSON.parse(second.finalResponse), { token });
  assert.ok(second.usage);
}
