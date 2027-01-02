import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { hashSource } from '../../features/agent_lab/agent_workspace.js';

/** 按照离线比赛流程返回的工具与最终答复。 */
const SCRIPT = [
  { type: 'tool', name: 'get_game_spec', argumentsJson: '{}', text: '' },
  { type: 'tool', name: 'save_bot', argumentsJson: '', text: '' },
  { type: 'tool', name: 'edit_bot', argumentsJson: '', text: '' },
  { type: 'tool', name: 'test_bot', argumentsJson: '{}', text: '' },
  { type: 'tool', name: 'submit_bot', argumentsJson: '{"summary":"offline"}', text: '' },
  { type: 'tool', name: 'finalize_bot', argumentsJson: '{}', text: '' },
  { type: 'final', name: '', argumentsJson: '{}', text: 'offline done' },
] as const;

/** 按线路与请求次序启动本机假模型，供离线集成测试使用。 */
async function startAgentModelServer(bot?: {
  source: string; className: string; versionedEdits?: boolean; directSubmissionModels?: string[];
}): Promise<{ baseUrl: string; close: () => Promise<void>; calls: string[] }> {
  const source = bot?.source ?? await readFile(new URL('./snake_agent_bot.js', import.meta.url), 'utf8');
  const edits = {
    save_bot: { source, summary: 'offline' },
    edit_bot: { hash: hashSource(source), before: 'class ' + (bot?.className ?? 'SnakeAgentBot'), after: 'class EditedBot', summary: 'rename' },
  };
  const calls: string[] = [];
  // 同一运行时也能并发测试多位选手，测试为各席位指定不同的模拟模型名。
  const counters = new Map<string, number>();
  const server = createServer(async (request, response) => {
    const lane = request.url === '/v1/chat/completions' ? 'mastra' : request.url === '/v1/responses' ? 'codex' : undefined;
    if (!lane || request.method !== 'POST') { response.writeHead(404).end(); return; }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const { model, input } = JSON.parse(Buffer.concat(chunks).toString());
      if (request.headers.authorization === 'Bearer rejected' || model === 'unavailable') {
        calls.push(lane + (request.headers.authorization === 'Bearer rejected' ? ':bad-key' : ':bad-model'));
        response.writeHead(401, { 'content-type': 'application/json' }).end('{"error":{"message":"invalid credential"}}');
        return;
      }
      const channel = lane + '/' + model;
      const index = counters.get(channel) ?? 0;
      const script = bot?.directSubmissionModels?.includes(model)
        ? SCRIPT.filter(step => step.name !== 'test_bot' && step.name !== 'edit_bot') : SCRIPT;
      // 改稿阶段的 Codex 会先收到强制读取本人上次提交的步骤。
      const prompt = Array.isArray(input) ? input.at(-1) : input;
      const readPrevious = lane === 'codex' && JSON.stringify(prompt ?? '').includes('\\"required\\":\\"read_bot\\"');
      if (!readPrevious) counters.set(channel, index + 1);
      const step = readPrevious ? { type: 'tool', name: 'read_bot', argumentsJson: '{}', text: '' } as const : script[index % script.length];
      if (step.type === 'final') calls.push(`${lane}:final`);
      else calls.push(`${lane}:${step.name}`);

      // 复盘时实际改变一次代码，否则提交的仍是保底稿，模型不会获得重复提交的权限。
      const args = step.name === 'edit_bot' && bot?.versionedEdits
        ? JSON.stringify({ ...edits.edit_bot, after: 'class EditedBot' + Math.floor(index / script.length) })
        : step.name === 'save_bot' || step.name === 'edit_bot' ? JSON.stringify(edits[step.name]) : step.argumentsJson;
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      if (lane === 'mastra') {
        const delta = step.type === 'tool' ? {
          role: 'assistant', tool_calls: [{
            index: 0, id: `call_${step.name}`, type: 'function', function: { name: step.name, arguments: args },
          }],
        } : { role: 'assistant', content: step.text };
        for (const choice of [
          { index: 0, delta, finish_reason: null },
          { index: 0, delta: {}, finish_reason: step.type === 'tool' ? 'tool_calls' : 'stop' },
        ]) {
          const chunk = { id: 'chatcmpl-offline', object: 'chat.completion.chunk', choices: [choice] };
          response.write(`data: ${JSON.stringify(chunk)}\n\n`);
        }
        response.write('data: [DONE]\n\n');
      } else {
        const text = JSON.stringify({ next: step.name || 'final', params: JSON.parse(args), reply: step.text });
        const item = { type: 'message', id: 'msg_offline', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] };
        const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
        for (const event of [
          { type: 'response.output_item.done', output_index: 0, item },
          { type: 'response.completed', response: { id: 'resp_offline', status: 'completed', output: [item], usage } },
        ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      }
      response.end();
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法读取假模型监听端口');
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    calls,
    close: () => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  };
}

export { startAgentModelServer };
