import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createCodex, openCodexThread, runCodexTurn,
  type Input, type Thread, type ThreadEvent, type TurnOptions, type Usage,
} from '../../lilanode/server/scripts/agent_tools/codex/index.js';

/** 这些测试不启动进程，即使缺少平台 CLI 也可验证封装。 */
const CLIENT = { codexPathOverride: 'offline-stub-only' };
const THREAD_ID = 'test-thread';
const USAGE: Usage = {
  input_tokens: 13, output_tokens: 5, cached_input_tokens: 2, cache_write_input_tokens: 1, reasoning_output_tokens: 3,
};

/** 用可控事件序列复现 CLI 失败、断流和回调中断。 */
function stubThread(events: ThreadEvent[], onClose?: () => void): Pick<Thread, 'id' | 'runStreamed'> {
  /** 模拟 SDK 生成器的 finally 清理。 */
  async function* stream(): AsyncGenerator<ThreadEvent> {
    try {
      yield* events;
    } finally {
      onClose?.();
    }
  }
  return { id: THREAD_ID, runStreamed: async () => ({ events: stream() }) };
}

test('通过原生客户端和封装都能新建或恢复线程', async () => {
  const codex = await createCodex(CLIENT);
  assert.equal(codex.startThread().id, null);
  assert.equal((await openCodexThread({ client: CLIENT, threadId: THREAD_ID })).id, THREAD_ID);
  assert.equal((await openCodexThread({ client: CLIENT })).id, null);
});

test('显式密钥配置错误和无效线程 ID 不会退回其他账号或会话', async () => {
  await assert.rejects(createCodex({ apiKey: ' ' }), /apiKey/);
  await assert.rejects(openCodexThread({ threadId: '  ' }), /threadId/);
  await assert.rejects(openCodexThread({ threadId: '--last' }), /threadId/);
});

test('原样传递图文输入和回合选项，按顺序消费事件，取最后一条回复和所有已完成条目', async () => {
  const input: Input = [{ type: 'text', text: '描述图片' }, { type: 'local_image', path: 'board.png' }];
  const turn: TurnOptions = { outputSchema: { type: 'object' }, signal: new AbortController().signal };
  const events: ThreadEvent[] = [
    { type: 'thread.started', thread_id: THREAD_ID },
    { type: 'turn.started' },
    { type: 'item.started', item: { id: '1', type: 'agent_message', text: '' } },
    { type: 'item.completed', item: { id: '1', type: 'agent_message', text: '处理中' } },
    { type: 'item.completed', item: { id: '2', type: 'error', message: '非致命提示' } },
    { type: 'item.completed', item: { id: '3', type: 'agent_message', text: '{}' } },
    { type: 'turn.completed', usage: USAGE },
  ];
  const seen: ThreadEvent[] = [];
  const result = await runCodexTurn({
    id: THREAD_ID,
    async runStreamed(actualInput, actualOptions) {
      assert.equal(actualInput, input);
      assert.equal(actualOptions, turn);
      return stubThread(events).runStreamed(actualInput, actualOptions);
    },
  }, input, {
    turn,
    async onEvent(event) {
      assert.equal(event, events[seen.length]);
      await new Promise<void>(resolve => setImmediate(resolve));
      seen.push(event);
    },
  });
  assert.deepEqual(seen, events);
  assert.deepEqual(result, {
    threadId: THREAD_ID, finalResponse: '{}', usage: USAGE,
    items: events.flatMap(event => event.type === 'item.completed' ? [event.item] : []),
  });
});

test('失败、异常断流和回调异常均向上传递，并释放生成器', async () => {
  const failure: ThreadEvent = { type: 'turn.failed', error: { message: 'stub failure' } };
  await assert.rejects(runCodexTurn(stubThread([failure]), 'fail'), /stub failure/);
  await assert.rejects(runCodexTurn(stubThread([{ type: 'error', message: 'offline' }]), 'fail'), /offline/);
  await assert.rejects(runCodexTurn(stubThread([]), 'fail'), /turn.completed/);
  let closed = false;
  const thread = stubThread([{ type: 'turn.started' }], () => { closed = true; });
  await assert.rejects(runCodexTurn(thread, 'fail', { onEvent: () => { throw new Error('listener'); } }), /listener/);
  assert.ok(closed);
});

test('空输入和预先取消的回合在启动 CLI 前终止', async () => {
  const thread = await openCodexThread({ client: CLIENT });
  await assert.rejects(runCodexTurn(thread, '  '), TypeError);
  await assert.rejects(runCodexTurn(thread, []), TypeError);
  await assert.rejects(runCodexTurn(thread, [{ type: 'local_image', path: ' ' }]), TypeError);
  await assert.rejects(runCodexTurn(thread, 'cancel', { turn: { signal: AbortSignal.abort() } }), { name: 'AbortError' });
});
