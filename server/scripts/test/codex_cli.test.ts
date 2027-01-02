import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import type { CodexClientOptions } from '../../lilanode/server/scripts/agent_tools/codex/index.js';
import { checkResume, createWorkspace, TOKEN_SCHEMA } from './fixtures/codex_thread.js';

/** 本地替身只监听回环地址，使用系统分配的空闲端口。 */
const LOOPBACK = '127.0.0.1';
const LOCAL_TIMEOUT_MS = 20_000;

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
