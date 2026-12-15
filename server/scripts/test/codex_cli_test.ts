import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runCodex, type CodexClientOptions, type ThreadOptions } from '../../lilanode/server/scripts/agent_tools/codex/index.js';

/** 本地替身只监听回环地址，使用系统分配的空闲端口。 */
const LOOPBACK = '127.0.0.1';
const LOCAL_TIMEOUT_MS = 20_000;
const LIVE_TIMEOUT_MS = 120_000;
const TOKEN_SCHEMA = {
  type: 'object',
  properties: { token: { type: 'string' } },
  required: ['token'],
  additionalProperties: false,
} as const;

/** 使用空工作目录，避免将仓库内容附加到测试请求。 */
async function createWorkspace(context: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'codex-test-'));
  context.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const workingDirectory = join(root, 'work');
  await mkdir(workingDirectory);
  return workingDirectory;
}

/** 让两个独立的 CLI 进程传递随机标记，第二轮提示中不再提供标记。 */
async function checkResume(client: CodexClientOptions, thread: ThreadOptions, timeoutMs: number): Promise<void> {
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

test('真实 Codex CLI 通过本机 Responses 服务保存和恢复线程，并传递 JSON Schema', async context => {
  const workingDirectory = await createWorkspace(context);
  const home = join(workingDirectory, '..', 'home');
  await mkdir(home);
  const schemas: unknown[] = [];
  const key = randomUUID();
  // 从 CLI 发来的对话中提取标记，服务端自身不保留任何会话历史。
  const server = createServer(async (request, response) => {
    if (request.url !== '/v1/responses') {
      response.writeHead(404).end();
      return;
    }
    if (request.headers.authorization !== `Bearer ${key}`) {
      response.writeHead(401).end();
      return;
    }
    request.setEncoding('utf8');
    let body = '';
    for await (const chunk of request) body += chunk;
    const { input, text } = JSON.parse(body);
    const schema = text?.format?.schema;
    schemas.push(schema);
    const token = JSON.stringify(input).match(/请记住标记 ([\da-f-]+)/)?.[1];
    const answer = schema ? JSON.stringify({ token }) : token;
    const item = {
      type: 'message', id: 'msg_1', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: answer }],
    };
    const usage = { input_tokens: 13, output_tokens: 3, total_tokens: 16 };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp_1', status: 'completed', output: [item], usage } },
    ]) {
      response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    }
    response.end();
  });
  context.after(() => { server.close(); server.closeAllConnections(); });
  server.listen(0, LOOPBACK);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const client: CodexClientOptions = {
    apiKey: key,
    // 隔离用户登录态、CLI 配置及测试会话文件。
    env: {
      CODEX_HOME: home, HOME: home, USERPROFILE: home, PATH: process.env.PATH ?? '',
      ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }),
    },
    config: {
      model_provider: 'fixture',
      model_providers: {
        fixture: {
          name: 'offline', base_url: `http://${LOOPBACK}:${address.port}/v1`,
          wire_api: 'responses', env_key: 'CODEX_API_KEY',
        },
      },
      analytics: { enabled: false },
      check_for_update_on_startup: false,
    },
  };
  await checkResume(client, {
    workingDirectory, skipGitRepoCheck: true, webSearchMode: 'disabled', model: 'offline-test',
  }, LOCAL_TIMEOUT_MS);
  assert.deepEqual(schemas, [undefined, TOKEN_SCHEMA]);
});

test('真实账号冒烟测试，验证两轮调用和结构化输出', {
  skip: process.env.CODEX_LIVE_TEST !== '1' && '需显式设置 CODEX_LIVE_TEST=1',
}, async context => {
  const workingDirectory = await createWorkspace(context);
  await checkResume({}, {
    workingDirectory, skipGitRepoCheck: true, webSearchMode: 'disabled', model: process.env.CODEX_TEST_MODEL,
  }, LIVE_TIMEOUT_MS);
});
