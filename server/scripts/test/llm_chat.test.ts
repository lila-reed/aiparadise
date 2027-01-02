import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { HTTP_METHOD, HTTP_STATUS, JSON_MEDIA_TYPE } from '../../resources/scripts/common/agent_lab_protocol.js';
import { LLM_CHAT_API } from '../../resources/scripts/common/llm_chat_protocol.js';
import { initializeLoginManager } from '../login/login_manager.js';
import { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import { LLMChatService } from '../features/llm_chat/llm_chat.js';
import type { LLMChat } from '../../lilanode/server/scripts/sqlite/llm_chat_store.js';
import { getSqliteManager, initializeSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import { EUserRole } from '../../lilanode/server/scripts/sqlite/user.data.js';
import { initializeUploadManager } from '../utility/upload_manager.js';
import { saveSearchSettings } from '../../lilanode/server/scripts/agent_tools/search/settings.js';
import { changeSearchEntry } from '../../lilanode/server/scripts/agent_tools/search/settings.js';

/** 聊天服务集成测试使用的固定参数。 */
const TEST = {
  host: '127.0.0.1',
  port: 0,
  storage: ':memory:',
  uploadDirectory: '.bin/uploads',
  provider: 'openai-chatgpt',
  failingModel: 'model-unavailable',
  workingModel: 'model-fallback',
  firstKey: 'first-local-key',
  secondKey: 'second-local-key',
  prompt: 'Use the selected branch.',
  upstreamError: 502,
} as const;

/** 本地服务收到的模型请求。 */
interface ModelRequest {
  /** 请求消息。 */
  messages: Array<{ role: string; content: string }>;
  /** 请求模型。 */
  model: string;
  /** 请求采样温度。 */
  temperature?: number;
  /** 请求输出上限。 */
  max_completion_tokens?: number;
}

test('AI 用户驱动聊天，按密钥和模型路由切换并保留回复来源与历史分支', async () => {
  initializeSqliteManager(TEST.storage);
  initializeUploadManager(resolve(TEST.uploadDirectory));
  initializeLoginManager();
  const sqlite = getSqliteManager();
  const admin = sqlite.createUser('chat-admin', EUserRole.SuperAdministrator);
  const owner = sqlite.createUser('chat-user', EUserRole.OrdinaryUser);
  const ai = sqlite.createUser('chat-ai', EUserRole.AIAgent, { nickname: 'Chat AI', avatarPath: '/image/ai/chat.png', aiBaseId: 'deepseek' });
  const token = randomUUID();
  sqlite.createLoginSession(token, owner.id);
  const otherToken = randomUUID();
  sqlite.createLoginSession(otherToken, admin.id);
  sqlite.models.addKey(TEST.provider, TEST.firstKey, admin.id);
  sqlite.models.addKey(TEST.provider, TEST.secondKey, admin.id);
  sqlite.models.setRoutes(ai.id, [
    { provider: TEST.provider, model: TEST.failingModel },
    { provider: TEST.provider, model: TEST.workingModel },
  ]);

  const requests: Array<ModelRequest & { authorization: string | undefined }> = [];
  let removeWorkingRoute = false;
  let service: LLMChatService;
  let origin: string;
  const server = createServer(async (request, response) => {
    try {
      if (request.url === '/model') {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ModelRequest;
        requests.push({ ...body, authorization: request.headers.authorization });
        if (removeWorkingRoute) {
          sqlite.models.setRoutes(ai.id, [{ provider: TEST.provider, model: TEST.failingModel }]);
          removeWorkingRoute = false;
        }
        const valid = body.model === TEST.workingModel && request.headers.authorization === `Bearer ${TEST.secondKey}`;
        const status = valid ? HTTP_STATUS.ok : HTTP_STATUS.tooManyRequests;
        response.writeHead(status, { 'Content-Type': JSON_MEDIA_TYPE }).end(JSON.stringify({
          choices: [{ message: { content: body.messages.at(-1)?.content === 'API search'
            ? '{"tool":"web_search","query":"API query"}' : `reply-${requests.length}` } }],
        }));
        return;
      }
      const result = await service.handle(request, new URL(request.url ?? '/', origin));
      response.writeHead(result.statusCode, result.headers).end(result.body);
    } catch (error) {
      response.writeHead(HTTP_STATUS.internalServerError).end();
      console.error(error);
    }
  });

  try {
    await once(server.listen(TEST.port, TEST.host), 'listening');
    origin = `http://${TEST.host}:${(server.address() as AddressInfo).port}`;
    const realConfig = await LLMConfig.load();
    const definition = realConfig.getProvider(TEST.provider).definition;
    const catalog = new LLMConfig([{
      ...definition,
      base_url: origin,
      client_urls: { ...definition.client_urls, completions: `${origin}/model`, responses: '', anthropic: '' },
    }]);
    service = new LLMChatService(catalog, sqlite.llmChat);
    const call = async (id = '', body?: object, bearer: string = token) => fetch(origin + LLM_CHAT_API.root + (id ? `/${id}` : ''), {
      method: body ? HTTP_METHOD.post : HTTP_METHOD.get,
      headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': JSON_MEDIA_TYPE },
      body: body && JSON.stringify(body),
    });
    const resultChat = async (response: Response, status = HTTP_STATUS.ok): Promise<LLMChat> => {
      const data = await response.json();
      assert.equal(response.status, status, JSON.stringify(data));
      return data.chat;
    };
    const settings = { aiUserId: ai.id, prompt: TEST.prompt, temperature: 0.3, maxOutputTokens: 256 };

    assert.equal((await call('', undefined, '')).status, HTTP_STATUS.unauthorized);
    const catalogResponse = await (await call()).json();
    assert.equal('providers' in catalogResponse, false);
    assert.deepEqual(catalogResponse.aiUsers, [{ id: ai.id, name: 'Chat AI', avatarPath: '/image/ai/chat.png', available: true }]);
    assert.equal(catalogResponse.defaultSettings.aiUserId, ai.id);
    assert.equal(JSON.stringify(catalogResponse).includes(TEST.firstKey), false);
    assert.equal(JSON.stringify(catalogResponse).includes(TEST.provider), false);
    assert.equal((await call('', { settings: { ...settings, provider: TEST.provider, model: TEST.workingModel } })).status, HTTP_STATUS.badRequest);

    const { id } = await resultChat(await call('', { settings }));
    assert.equal((await call(id, undefined, otherToken)).status, HTTP_STATUS.notFound);
    const first = await resultChat(await call(id, { action: LLM_CHAT_API.send, parentId: null, content: 'question', settings }));
    assert.equal(requests.length, 4);
    assert.deepEqual(requests.map(({ model, authorization }) => [model, authorization]), [
      [TEST.failingModel, `Bearer ${TEST.firstKey}`],
      [TEST.failingModel, `Bearer ${TEST.secondKey}`],
      [TEST.workingModel, `Bearer ${TEST.firstKey}`],
      [TEST.workingModel, `Bearer ${TEST.secondKey}`],
    ]);
    const [userNode, reply] = first.messages;
    assert.equal(first.activeLeafId, reply.id);
    assert.equal(reply.provider, TEST.provider);
    assert.equal(reply.model, TEST.workingModel);
    assert.equal(reply.aiUserId, ai.id);
    assert.equal(reply.aiName, ai.nickname);
    assert.deepEqual(requests.at(-1)?.messages.map(({ content }) => content), [TEST.prompt, 'question']);
    assert.equal(requests.at(-1)?.temperature, settings.temperature);
    assert.equal(requests.at(-1)?.max_completion_tokens, settings.maxOutputTokens);
    assert.equal(Object.hasOwn(requests.at(-1)!, 'max_tokens'), false);

    const followup = await resultChat(await call(id, { action: LLM_CHAT_API.send, parentId: reply.id, content: 'follow-up', settings }));
    const secondReply = followup.messages.at(-1)!;
    const alternate = await resultChat(await call(id, { action: LLM_CHAT_API.reply, parentId: userNode.id, settings }));
    const alternateReply = alternate.messages.at(-1)!;
    assert.notEqual(alternateReply.id, reply.id);
    assert.equal(alternate.messages.find(({ id: messageId }) => messageId === userNode.id)?.selectedChildId, alternateReply.id);
    assert.ok(alternate.messages.some(({ id: messageId }) => messageId === secondReply.id));
    const revised = { ...settings, temperature: 0.4 };
    const edited = await resultChat(await call(id, {
      action: LLM_CHAT_API.send, parentId: null, content: 'edited question', settings: revised,
    }));
    assert.equal(edited.messages.filter(({ parentId }) => parentId === null).length, 2);
    assert.deepEqual(requests.at(-1)?.messages.map(({ content }) => content), [TEST.prompt, 'edited question']);
    const restored = await resultChat(await call(id, { action: LLM_CHAT_API.select, leafId: secondReply.id }));
    assert.equal(restored.activeLeafId, secondReply.id);
    assert.equal(restored.messages.find(({ id: messageId }) => messageId === userNode.id)?.selectedChildId, reply.id);

    // 第一次尝试期间管理员撤掉备用模型，后续请求不能继续使用已撤销的授权。
    const countBeforeRemoval = requests.length;
    removeWorkingRoute = true;
    const failed = await resultChat(await call(id, {
      action: LLM_CHAT_API.send, parentId: secondReply.id, content: 'retry me', settings,
    }), TEST.upstreamError);
    assert.deepEqual(requests.slice(countBeforeRemoval).map(item => item.model), [TEST.failingModel, TEST.failingModel]);
    const failedUser = failed.messages.at(-1)!;
    assert.equal(failed.messages.filter(({ content }) => content === 'retry me').length, 1);
    sqlite.models.setRoutes(ai.id, [{ provider: TEST.provider, model: TEST.workingModel }]);
    const resumed = await resultChat(await call(id, { action: LLM_CHAT_API.reply, parentId: failedUser.id, settings }));
    assert.equal(resumed.messages.filter(({ content }) => content === 'retry me').length, 1);
    assert.equal(resumed.messages.at(-1)?.provider, TEST.provider);
    assert.equal(resumed.messages.at(-1)?.model, TEST.workingModel);
    assert.equal((await resultChat(await call(id))).activeLeafId, resumed.activeLeafId);

    assert.equal((await call(id, { action: LLM_CHAT_API.select, leafId: Number.MAX_SAFE_INTEGER })).status, HTTP_STATUS.badRequest);

    const requestCount = requests.length;
    const newQuestion = 'corrected first question';
    const newReply = '  corrected reply\nwith spacing  ';
    const editedUser = await resultChat(await call(id, { action: LLM_CHAT_API.edit, messageId: userNode.id, content: newQuestion }));
    const editedReply = await resultChat(await call(id, { action: LLM_CHAT_API.edit, messageId: reply.id, content: newReply }));
    assert.equal(editedUser.title, newQuestion);
    assert.equal(editedReply.activeLeafId, resumed.activeLeafId);
    assert.deepEqual(editedReply.messages, resumed.messages.map((message) => {
      if (message.id === userNode.id) return { ...message, content: newQuestion };
      if (message.id === reply.id) return { ...message, content: newReply };
      return message;
    }));
    assert.equal(requests.length, requestCount);

    const assistantFork = await resultChat(await call(id, { action: LLM_CHAT_API.fork, messageId: reply.id, settings: revised }));
    const [copiedUser, copiedReply] = assistantFork.messages;
    assert.notEqual(assistantFork.id, id);
    assert.deepEqual(assistantFork.settings, revised);
    assert.equal(assistantFork.messages.length, 2);
    assert.equal(copiedUser.content, newQuestion);
    assert.equal(copiedReply.content, newReply);
    assert.equal(copiedReply.provider, reply.provider);
    assert.equal(copiedReply.model, reply.model);
    assert.equal(copiedReply.aiUserId, ai.id);
    assert.equal(copiedReply.aiName, ai.nickname);
    assert.notEqual(copiedUser.id, userNode.id);
    assert.equal(copiedReply.parentId, copiedUser.id);
    assert.equal(copiedUser.selectedChildId, copiedReply.id);
    assert.equal(assistantFork.activeLeafId, copiedReply.id);
    assert.equal(requests.length, requestCount);

    const userFork = await resultChat(await call(id, { action: LLM_CHAT_API.fork, messageId: failedUser.id }));
    assert.notEqual(userFork.id, assistantFork.id);
    assert.equal(userFork.messages.at(-1)?.role, 'user');
    assert.equal(userFork.messages.some(({ content }) => content === 'edited question'), false);
    await resultChat(await call(userFork.id, { action: LLM_CHAT_API.reply, parentId: userFork.activeLeafId, settings: revised }));
    assert.deepEqual(requests.at(-1)?.messages.map(({ content }) => content), [
      TEST.prompt, newQuestion, newReply, 'follow-up', secondReply.content, 'retry me',
    ]);
    assert.deepEqual((await resultChat(await call(id))).messages, editedReply.messages);

    assert.equal((await call(id, { action: LLM_CHAT_API.deleteMessage, messageId: reply.id }, otherToken)).status, HTTP_STATUS.notFound);
    assert.equal((await call(id, { action: LLM_CHAT_API.deleteMessage, messageId: copiedUser.id })).status, HTTP_STATUS.badRequest);
    const pruned = await resultChat(await call(id, { action: LLM_CHAT_API.deleteMessage, messageId: reply.id }));
    assert.equal(pruned.activeLeafId, alternateReply.id);
    assert.deepEqual(pruned.messages.map(({ id }) => id), [userNode.id, alternateReply.id, ...edited.messages.slice(-2).map(({ id }) => id)]);
    assert.equal(pruned.messages.find(({ id }) => id === userNode.id)?.selectedChildId, alternateReply.id);
    assert.deepEqual((await resultChat(await call(assistantFork.id))).messages, assistantFork.messages);

    const alternateRoot = await resultChat(await call(id, { action: LLM_CHAT_API.deleteMessage, messageId: userNode.id }));
    assert.equal(alternateRoot.title, 'edited question');
    assert.equal(alternateRoot.activeLeafId, alternateRoot.messages.at(-1)?.id);
    const empty = await resultChat(await call(id, { action: LLM_CHAT_API.deleteMessage, messageId: alternateRoot.messages[0].id }));
    assert.equal(empty.activeLeafId, null);
    assert.equal(empty.title, '新对话');
    assert.deepEqual(empty.messages, []);

    assert.equal((await call(assistantFork.id, { action: LLM_CHAT_API.deleteChat }, otherToken)).status, HTTP_STATUS.notFound);
    const deleted = await call(assistantFork.id, { action: LLM_CHAT_API.deleteChat });
    assert.equal(deleted.status, HTTP_STATUS.ok);
    assert.equal((await deleted.json()).chat, null);
    assert.equal((await call(assistantFork.id)).status, HTTP_STATUS.notFound);
    assert.equal((await call(userFork.id)).status, HTTP_STATUS.ok);

    const account = randomUUID();
    const subscription = { provider: 'codex:' + account, model: 'default' };
    sqlite.models.addSubscription(account, 'Offline');
    sqlite.models.setRoutes(ai.id, [subscription]);
    let loggedIn = true;
    const prompts: string[][] = [];
    service = new LLMChatService(catalog, sqlite.llmChat, async id => loggedIn && id === account,
      async (id, model, context) => {
        assert.equal(id, account);
        assert.equal(model, 'default');
        prompts.push(context.map(message => message.content));
        if (context.at(-1)?.content === 'fallback') throw new Error('offline failure');
        return 'subscription reply';
      });
    assert.equal((await (await call()).json()).defaultSettings.aiUserId, ai.id);
    const send = (content: string, parentId: number | null = null) =>
      call(id, { action: LLM_CHAT_API.send, parentId, content, settings });
    const subscribed = await resultChat(await send('hello'));
    assert.equal(subscribed.messages.at(-1)?.provider, subscription.provider);
    await resultChat(await send('next', subscribed.activeLeafId));
    assert.deepEqual(prompts[1], [TEST.prompt, 'hello', 'subscription reply', 'next']);
    loggedIn = false;
    assert.equal((await (await call()).json()).aiUsers[0].available, false);
    assert.equal((await send('offline')).status, HTTP_STATUS.badRequest);
    assert.equal(prompts.length, 2);
    loggedIn = true;
    sqlite.models.setRoutes(ai.id, [subscription, { provider: TEST.provider, model: TEST.workingModel }]);
    assert.equal((await resultChat(await send('fallback'))).messages.at(-1)?.provider, TEST.provider);
    assert.equal(prompts.length, 3);

    const searchCalls: Array<{ authorization: string | null; query: string; count?: number }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input, init) => {
      if (String(input).startsWith(origin + '/')) return originalFetch(input, init);
      assert.equal(input, 'https://open.bigmodel.cn/api/paas/v4/web_search', 'only GLM search is intercepted here');
      const body = JSON.parse(String(init?.body)) as { search_query: string; count?: number };
      searchCalls.push({ authorization: new Headers(init?.headers).get('authorization'), query: body.search_query, count: body.count });
      return Response.json({ search_result: [{ title: 'Offline source', content: 'Source text for the answer.', link: 'https://example.test/source' }] });
    }) as typeof fetch;
    try {
      saveSearchSettings({
        provider: 'glm', cached: true, count: 5, maxCalls: 1, engine: 'search_std', recency: 'noLimit',
        domain: '', intent: false, codexCount: 5, codexContextSize: 'medium',
      }, { apiKey: 'offline-chat-search-key', adminId: admin.id });
      const searchSettings = { ...settings };
      let mockMode: 'disabled' | 'search' = 'disabled';
      let requestAnotherSearch = false;
      const searchPrompts: string[][] = [];
      let modelCalls = 0;
      service = new LLMChatService(catalog, sqlite.llmChat, async id => loggedIn && id === account,
        async (_id, _model, context) => {
          const contents = context.map(message => message.content);
          searchPrompts.push(contents);
          modelCalls += 1;
          if (mockMode === 'disabled') return '{"tool":"web_search","query":"public query"}';
          const hasSearchSource = contents.some(content => content.includes('Offline source'));
          if (!hasSearchSource || requestAnotherSearch) return '{"tool":"web_search","query":"public query"}';
          return 'answer from offline source';
        });
      const disabledChat = await resultChat(await call('', { settings: searchSettings }));
      const disabledSend = await resultChat(await call(disabledChat.id, {
        action: LLM_CHAT_API.send, parentId: null, content: 'question without search', settings: searchSettings,
      }));
      assert.equal(searchCalls.length, 0, 'web search remains disabled by default or false setting');
      assert.equal(disabledSend.messages.at(-1)?.content, '{"tool":"web_search","query":"public query"}');

      mockMode = 'search';
      modelCalls = 0;
      const enabledSettings = { ...settings, webSearch: true };
      const enabledChat = await resultChat(await call('', { settings: enabledSettings }));
      assert.equal((await resultChat(await call(enabledChat.id))).settings.webSearch, true);
      const searched = await resultChat(await call(enabledChat.id, {
        action: LLM_CHAT_API.send, parentId: null, content: 'question with search', settings: enabledSettings,
      }));
      assert.equal(searchCalls.length, 1, 'maxCalls: 1 allows only one GLM search');
      assert.equal(searchCalls[0].authorization, 'Bearer offline-chat-search-key');
      assert.equal(searchCalls[0].query, 'public query');
      assert.ok(searchPrompts.some(contents => contents.includes('question with search')), 'the current branch is sent to the model');
      assert.ok(searchPrompts.some(contents => contents.some(content => content.includes('Offline source') && content.includes('https://example.test/source'))),
        'the model receives the source-bearing search result before answering');
      assert.equal(searched.messages.at(-1)?.content, 'answer from offline source', 'the model answers after receiving the search result');
      assert.equal(modelCalls, 2, 'the model receives one follow-up with the search result');

      requestAnotherSearch = true;
      modelCalls = 0;
      const limitedChat = await resultChat(await call('', { settings: enabledSettings }));
      const limited = await resultChat(await call(limitedChat.id, {
        action: LLM_CHAT_API.send, parentId: null, content: 'question that requests another search', settings: enabledSettings,
      }));
      assert.equal(searchCalls.length, 2, 'the second search request is blocked at maxCalls: 1');
      assert.equal(modelCalls, 2, 'the exhausted search request does not call the model again');
      assert.match(limited.messages.at(-1)?.content ?? '', /(?:maxCalls|次数|search|搜索)/i,
        'a further search request after the configured limit returns an explanation');

      const disabledSettings = { ...settings, webSearch: false };
      const noSearchAfterDisableChat = await resultChat(await call('', { settings: disabledSettings }));
      await resultChat(await call(noSearchAfterDisableChat.id, {
        action: LLM_CHAT_API.send, parentId: null, content: 'question after disabling search', settings: disabledSettings,
      }));
      assert.equal(searchCalls.length, 2, 'turning web search off prevents further GLM calls');
      sqlite.models.setRoutes(ai.id, [{ provider: TEST.provider, model: TEST.workingModel }]);
      const apiChat = await resultChat(await call(enabledChat.id, {
        action: LLM_CHAT_API.send, parentId: null, content: 'API search', settings: enabledSettings,
      }));
      assert.equal(searchCalls.at(-1)?.query, 'API query');
      assert.match(requests.at(-1)?.messages.at(-1)?.content ?? '', /Offline source/);
      assert.equal(apiChat.messages.length, 4, 'tool messages stay out of the stored branches');
      assert.equal(apiChat.messages.at(-1)?.provider, TEST.provider);

      const secondarySearchKey = 'offline-secondary-search-key';
      const secondaryEntry = changeSearchEntry(admin.id, { action: 'save', value: {
        name: 'Secondary GLM', settings: {
          provider: 'glm', cached: true, count: 5, maxCalls: 1, engine: 'search_std', recency: 'noLimit',
          domain: '', intent: false, codexCount: 5, codexContextSize: 'medium', apiKey: secondarySearchKey,
        },
      } });
      assert.ok(secondaryEntry);
      const rootAfterEntry = await (await call()).json();
      assert.ok(rootAfterEntry.searchEntries.some((entry: Record<string, unknown>) => entry.id === secondaryEntry.entries.at(-1)?.id));
      const secondaryId = secondaryEntry.entries.at(-1)!.id;
      assert.equal(rootAfterEntry.searchEntries.find((entry: Record<string, unknown>) => entry.id === secondaryId).maxCalls, 1);
      assert.equal(rootAfterEntry.defaultSearchId, 'glm');
      assert.ok(changeSearchEntry(admin.id, { action: 'activate', id: null }));
      assert.equal((await (await call()).json()).defaultSearchId, null, 'an administrator can clear the default connection');

      const explicitlySelected = { ...enabledSettings, searchEntryId: secondaryId, searchMaxCalls: 2 };
      const selectedChat = await resultChat(await call('', { settings: explicitlySelected }));
      assert.equal((await resultChat(await call(selectedChat.id))).settings.searchEntryId, secondaryId, 'the explicit connection selection is saved');
      assert.equal((await resultChat(await call(selectedChat.id))).settings.searchMaxCalls, 2, 'the per-chat call limit is saved');
      sqlite.models.setRoutes(ai.id, [subscription]);
      requestAnotherSearch = true;
      modelCalls = 0;
      const previousSearchCount = searchCalls.length;
      const selectedResult = await resultChat(await call(selectedChat.id, {
        action: LLM_CHAT_API.send, parentId: null, content: 'search selected secondary connection', settings: explicitlySelected,
      }));
      assert.equal(searchCalls.length, previousSearchCount + 2);
      assert.equal(searchCalls.at(-1)?.authorization, `Bearer ${secondarySearchKey}`, 'the selected connection supplies the GLM key');
      assert.match(selectedResult.messages.at(-1)?.content ?? '', /搜索已达到上限/);

      assert.equal((await call('', { settings: { ...enabledSettings, searchMaxCalls: 17 } })).status, HTTP_STATUS.badRequest,
        'searchMaxCalls is bounded to 1 through 16');
      const unknownEntrySettings = { ...enabledSettings, searchEntryId: 'missing-search-entry' };
      const unknownEntryChat = await resultChat(await call('', { settings: enabledSettings }));
      assert.equal((await call(unknownEntryChat.id, {
        action: LLM_CHAT_API.send, parentId: null, content: 'unknown search connection', settings: unknownEntrySettings,
      })).status, HTTP_STATUS.badRequest, 'sending with an unknown search entry is rejected');
    } finally {
      globalThis.fetch = originalFetch;
    }

    sqlite.deleteUser(owner.id);
    assert.equal(sqlite.llmChat.get(owner.id, id), undefined);
  } finally {
    server.close();
    sqlite.close();
  }
});
