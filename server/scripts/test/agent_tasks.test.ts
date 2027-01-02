import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentSession } from '../../lilanode/server/scripts/agent_tools/common/runtime.js';
import { chooseAgentAction, generateAgentSpeech, runAgentTask } from '../../lilanode/server/scripts/agent_tools/common/tasks.js';

/** 记录提示和取消信号，不发起模型请求。 */
function fakeSession(response: string | ((prompt: string, signal?: AbortSignal) => string | Promise<string>)) {
  const prompts: string[] = [];
  const agent: AgentSession = {
    async generate(prompt, options) {
      prompts.push(prompt);
      return { text: typeof response === 'string' ? response : await response(prompt, options?.abortSignal) };
    },
  };
  return { agent, prompts };
}

test('普通任务直接发送提示词，动作结果必须属于合法标识', async () => {
  const { agent, prompts } = fakeSession('完成');
  assert.equal(await runAgentTask(agent, '总结任务'), '完成');
  assert.equal(prompts[0], '总结任务');

  const selector = fakeSession('take-1');
  assert.equal(await chooseAgentAction(selector.agent, {
    privateView: 'My hand has a pair.',
    legalActions: [{ id: 'take-1', description: 'Take the available card' }],
  }), 'take-1');
  assert.match(selector.prompts[0], /My hand has a pair/);
  assert.match(selector.prompts[0], /take-1: Take the available card/);

  await assert.rejects(chooseAgentAction(fakeSession('take-1 because it is good').agent, {
    privateView: 'state', legalActions: [{ id: 'take-1', description: 'Take' }],
  }), /不在合法动作列表/);
  await assert.rejects(chooseAgentAction(fakeSession('unknown').agent, {
    privateView: 'state', legalActions: [{ id: 'take-1', description: 'Take' }],
  }), /不在合法动作列表/);
});

test('角色发言使用调用方提供的公开上下文，并校验内容和长度', async () => {
  const { agent, prompts } = fakeSession('安静地向大家问好。');
  assert.equal(await generateAgentSpeech(agent, {
    persona: 'A thoughtful host', publicContext: 'The round begins.', maxLength: 40,
  }), '安静地向大家问好。');
  assert.match(prompts[0], /A thoughtful host/);
  assert.match(prompts[0], /The round begins/);
  assert.doesNotMatch(prompts[0], /privateView/i);

  await assert.rejects(generateAgentSpeech(fakeSession('   ').agent, {
    persona: 'Host', publicContext: 'Round begins', maxLength: 40,
  }), /空发言/);
  await assert.rejects(generateAgentSpeech(fakeSession('This is too long').agent, {
    persona: 'Host', publicContext: 'Round begins', maxLength: 4,
  }), /超过最大长度/);
});

test('取消信号会传递给会话生成', async () => {
  const controller = new AbortController();
  let received: AbortSignal | undefined;
  const { agent } = fakeSession((_prompt, signal) => {
    received = signal;
    if (signal?.aborted) throw new Error('cancelled');
    return 'done';
  });
  controller.abort();
  await assert.rejects(runAgentTask(agent, 'work', { abortSignal: controller.signal }), /cancelled/);
  assert.equal(received, controller.signal);
});
