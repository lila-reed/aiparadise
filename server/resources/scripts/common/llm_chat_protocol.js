/** 聊天页面和服务端共用的请求路径与操作。 */
export const LLM_CHAT_API = Object.freeze({
  root: '/api/llm-chat',
  send: 'send',
  reply: 'reply',
  select: 'select',
  settings: 'settings',
  edit: 'edit',
  fork: 'fork',
  deleteMessage: 'delete-message',
  deleteChat: 'delete-chat',
});

/** 聊天表单及服务端校验使用的输入范围。 */
export const LLM_CHAT_LIMITS = Object.freeze({
  messageLength: 16000,
  promptLength: 8000,
  temperature: 2,
  topP: 1,
  outputTokens: 32768,
});
