import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { TestContext } from 'node:test';
import { createCodexRuntime } from '../../../lilanode/server/scripts/agent_tools/codex/runtime.js';

/** 让真实 SDK 只向回环地址发请求，按对话轮次模拟 Responses 事件和用量。 */
export async function offlineCodexRuntime(
  context: TestContext,
  reply: (input: string, step: number) => string,
  inputTokens = 20,
) {
  let step = 0;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const { input } = JSON.parse(Buffer.concat(chunks).toString());
    const text = reply(JSON.stringify(input), ++step);
    const item = {
      type: 'message', id: 'msg_' + step, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text }],
    };
    const usage = { input_tokens: inputTokens, output_tokens: 5, total_tokens: inputTokens + 5 };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response: { id: 'resp_' + step, status: 'completed', output: [item], usage } },
    ]) response.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
    response.end();
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  context.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return createCodexRuntime({
    model: 'offline-test', apiKey: 'fake', baseUrl: 'http://127.0.0.1:' + address.port + '/v1', turnTimeoutMs: 20_000,
  });
}
