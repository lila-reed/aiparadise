import assert from 'node:assert/strict';
import { runAgent } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/agents.js';
import { classify } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/classifier.js';
import { handleChannelMessage } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/channels.js';
import { evaluateResponse } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/evals.js';
import { runHarness } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/harness.js';
import { queryKnowledge } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/knowledge.js';
import { runWithMemory } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/memory.js';
import { tracedGenerate } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/observability.js';
import { runWithSkills } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/skills.js';
import { delegateToSubagents } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/subagents.js';
import { runWorkflow } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/workflows.js';
import { browse } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/browser.js';
import { requestConnection } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/connections.js';
import { executeInSandbox } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/sandbox.js';
import { createSignal, sendMastraSignal } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/signals.js';
import { emitMastraMetric, Metrics } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/metrics.js';
import { chatCompletion } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/common.js';
import type { ModelConnectionConfig } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/common.js';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import type { LLMProviderConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import type { BaseToolConfig } from '../../lilanode/server/scripts/agent_tools/mastra/wrappers/common.js';

let providerConfig!: LLMProviderConfig;
let baseConfig!: BaseToolConfig;

const checks: Array<[string, () => Promise<void>]> = [
  ['Agent', async () => assert.ok((await runAgent({ ...baseConfig, instructions: '简短回答。' }, '回复 OK')).length)],
  ['Classifier', async () => {
    const result = await classify({ ...baseConfig, id: 'test-classifier', instructions: '按内容分类。', categories: ['greeting', 'other'] }, '你好');
    assert.ok(['greeting', 'other'].includes(result.category));
  }],
  ['Channel', async () => {
    let sent = '';
    const result = await handleChannelMessage({ ...baseConfig, adapters: {}, channel: 'test', instructions: '简短回复。', send: async (_channel: string, text: string) => { sent = text; } }, '回复 OK');
    assert.equal(sent, result);
  }],
  ['Evaluator', async () => {
    const result = await evaluateResponse({ ...baseConfig, id: 'response-presence', description: 'Checks whether the agent produced output.', type: 'agent', criteria: '回答是否相关' }, '问候', '你好');
    assert.ok(result.score >= 0 && result.score <= 1);
  }],
  ['Harness', async () => assert.ok((await runHarness({ ...baseConfig, id: 'assistant-controller', modes: [], goal: '回复 OK', instructions: '简短回答。', maxTurns: 1 })).length)],
  ['Knowledge', async () => assert.ok((await queryKnowledge({ ...baseConfig, scopes: {}, instructions: '根据资料简短回答。', topK: 1, documents: [{ id: 'greeting', text: '测试资料内容为：接口正常。' }] }, '接口正常')).length)],
  ['Memory', async () => assert.ok((await runWithMemory({ ...baseConfig, instructions: '简短回答。', maxHistory: 4 }, '我叫小明', [{ role: 'assistant', content: '你好。' }])).length)],
  ['Observability', async () => {
    let traceOk = false;
    const result = await tracedGenerate({ ...baseConfig, instructions: '简短回答。', onTrace: (trace: { ok: boolean }) => { traceOk = trace.ok; } }, '回复 OK');
    assert.ok(result.length); assert.equal(traceOk, true);
  }],
  ['Skills', async () => assert.ok((await runWithSkills({ ...baseConfig, baseInstructions: '简短回答。', skills: [{ name: 'concise', instructions: '只用一句话回答。', description: 'Keep the response concise.' }] }, '回复 OK')).length)],
  ['Subagents', async () => {
    const result = await delegateToSubagents({ ...baseConfig, synthesisInstructions: '用一句话总结。', agents: [{ id: 'a', instructions: '简短回答。' }] }, '回复 OK');
    assert.equal(result.results.length, 1); assert.ok(result.summary.length);
  }],
  ['Workflow', async () => assert.equal((await runWorkflow({ ...baseConfig, instructions: '简短回答。', steps: ['回答 OK'] }, '开始')).length, 1)],
  ['Browser', async () => {
    const page = await browse({ allowedHosts: ['example.com'], runtime: { open: async (url: string) => ({ url }) } }, 'https://example.com');
    assert.equal(page.url, 'https://example.com/');
  }],
  ['Connections', async () => {
    const originalFetch = globalThis.fetch;
    let requested = '';
    globalThis.fetch = (async (url: string | URL | Request) => { requested = String(url); return new Response('ok'); }) as typeof fetch;
    try { assert.equal((await requestConnection({ baseUrl: 'https://example.com/api/' }, 'health')).status, 200); }
    finally { globalThis.fetch = originalFetch; }
    assert.equal(requested, 'https://example.com/api/health');
  }],
  ['Sandbox', async () => {
    const result = await executeInSandbox({ timeoutMs: 100, options: {}, runtime: { execute: async (code: string) => code } }, '2 + 2');
    assert.equal(result, '2 + 2');
  }],
  ['Signals', async () => {
    const signal = createSignal({ signalType: 'test', target: '' }, { value: 1 });
    assert.equal(signal.type, 'test'); assert.ok(signal.id);
    let sent = '';
    await sendMastraSignal({ sendMessage: async (message: string) => { sent = message; } }, 'hello', { resourceId: 'r', threadId: 't' });
    assert.equal(sent, 'hello');
  }],
  ['Metrics', async () => {
    const metrics = new Metrics({ namespace: 'test', prefix: 'mastra.' });
    assert.equal(metrics.increment('requests', 1), 1); assert.equal(metrics.snapshot()['test.mastra.requests'], 1);
    let emitted = false;
    emitMastraMetric({ emit: () => { emitted = true; } }, 'requests', 1);
    assert.equal(emitted, true);
  }],
  ['边界：缺少模型连接参数', async () => {
    await assert.rejects(chatCompletion({} as ModelConnectionConfig, [{ role: 'user', content: 'x' }]), /provider is required/);
  }],
  ['边界：非法浏览器 URL 与空白 host 列表', async () => {
    await assert.rejects(browse({ allowedHosts: ['example.com'], runtime: { open: async () => ({}) } }, 'file:///tmp/a'), /HTTP or HTTPS/);
    await assert.rejects(browse({ allowedHosts: [], runtime: { open: async () => ({}) } }, 'https://example.com'), /allowed browser host/);
  }],
  ['边界：缺少通道、分类和评分参数', async () => {
    await assert.rejects(handleChannelMessage({ ...baseConfig, adapters: {}, channel: '', instructions: '回答' }, 'x'), /Channel name is required/);
    await assert.rejects(classify({ ...baseConfig, id: 'invalid', instructions: '分类', categories: [] }, 'x'), /category is required/);
    await assert.rejects(evaluateResponse({ ...baseConfig, id: 'invalid', description: '评分', type: 'agent', criteria: '' }, 'x', 'y'), /criteria are required/);
  }],
  ['边界：非法 Harness、Knowledge、Memory 和 Workflow 参数', async () => {
    await assert.rejects(runHarness({ ...baseConfig, id: 'invalid', modes: [], goal: 'x', instructions: '推进', maxTurns: 0 }), /maxTurns/);
    await assert.rejects(queryKnowledge({ ...baseConfig, scopes: {}, instructions: '回答', topK: 0, documents: [{ id: 'd', text: '内容' }] }, '内容'), /topK/);
    await assert.rejects(runWithMemory({ ...baseConfig, instructions: '回答', maxHistory: -1 }, 'x', []), /maxHistory/);
    await assert.rejects(runWorkflow({ ...baseConfig, instructions: '执行', steps: [] }, 'x'), /workflow step/);
  }],
  ['边界：非法 Sandbox、Signal、Skills、Subagents 和 Metrics 参数', async () => {
    await assert.rejects(executeInSandbox({ timeoutMs: 0, options: {}, runtime: { execute: async () => 'x' } }, 'x'), /timeoutMs/);
    assert.throws(() => createSignal({ signalType: '' }, {}), /signalType/);
    await assert.rejects(runWithSkills({ ...baseConfig, baseInstructions: '执行', skills: undefined as never }, 'x'), /Skills list is required/);
    await assert.rejects(delegateToSubagents({ ...baseConfig, agents: [], synthesisInstructions: '总结' }, 'x'), /subagent is required/);
    assert.throws(() => new Metrics({ namespace: '', prefix: '' }), /namespace is required/);
  }],
  ['边界：非法连接地址', async () => {
    await assert.rejects(requestConnection({ baseUrl: '' }, 'health'), /baseUrl is required/);
  }],
];

/** 使用指定服务商和模型验证 Mastra 封装及协议客户端。 */
async function mastra_test(id: string, model: string): Promise<void> {
  providerConfig = (await LLMConfig.load()).getProvider(id);
  const { getSqliteManager } = await import('../../lilanode/server/scripts/sqlite/sqlite_manager.js');
  const store = getSqliteManager().models;
  const [keyId] = store.keyIds(id);
  const apiKey = keyId && store.readKey(id, keyId);
  if (!apiKey) throw new Error('请先在管理后台配置密钥');
  const definition = providerConfig.definition;
  const protocol = (['completions', 'responses', 'anthropic'] as const)
    .find(candidate => definition.client_urls[candidate]);
  if (!protocol) throw new Error(`服务商 ${id} 未配置可用的 LLM 协议 URL`);
  const protocolConfig = definition.client_config[protocol];
  baseConfig = {
    provider: protocol,
    baseUrl: definition.base_url,
    model,
    apiKey,
    headers: protocolConfig.headers,
    defaultRequest: protocolConfig.default_request,
    ...(protocol === 'completions' ? { chatUrl: definition.client_urls.completions } : {}),
    ...(protocol === 'responses' ? { responsesUrl: definition.client_urls.responses } : {}),
    ...(protocol === 'anthropic' ? {
      messagesUrl: definition.client_urls.anthropic,
      anthropicVersion: protocolConfig.anthropic_version,
      apiKeyHeader: protocolConfig.api_key_header,
      apiKeyPrefix: protocolConfig.api_key_prefix,
    } : {}),
  } as BaseToolConfig;

  const protocolChecks: Array<[string, () => Promise<void>]> = [];
  for (const protocolName of ['completions', 'responses', 'anthropic'] as const) {
    if (!definition.client_urls[protocolName]) continue;
    protocolChecks.push([`${definition.name} ${protocolName} 协议真实请求`, async () => {
      const client = providerConfig.createClient(protocolName, model, apiKey);
      const text = await client.complete([{ role: 'user', content: '只回复：接口正常' }], { maxOutputTokens: 128 });
      assert.ok(text.trim().length > 0, '模型应返回非空文本');
      console.log(`${definition.name} ${protocolName} 回复：`, text.trim());
    }]);
  }
  let failed = 0;
  const selectedChecks = [...protocolChecks, ...checks];
  for (const [name, check] of selectedChecks) {
    try { await check(); console.log(`✓ ${name}`); }
    catch (error) { failed++; console.error(`✗ ${name}:`, error); }
  }
  if (failed) throw new Error(`${failed}/${selectedChecks.length} 项 Mastra 接口验证失败`);
  console.log(`全部 ${selectedChecks.length} 项 Mastra 接口验证通过。`);
}

export {mastra_test};
