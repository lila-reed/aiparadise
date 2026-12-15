import { HTTP_METHOD, HTTP_STATUS, JSON_MEDIA_TYPE } from '../../common/http_protocol.js';
import { LLM_CHAT_API, LLM_CHAT_LIMITS } from '../../common/llm_chat_protocol.js';
import { renderUserBar } from '../auth/user-bar.js';
import { onAuthSuccess } from '../auth/auth_dialog.js';
import { copyText } from '../clipboard.js';

const get = (id) => document.getElementById(id);
const view = {
  workspace: get('workspace'), chats: get('chats'), noChats: get('no-chats'), newChat: get('new-chat'),
  title: get('chat-title'), scroll: get('thread-scroll'), empty: get('empty'), messages: get('messages'), notice: get('notice'),
  composer: get('composer'), input: get('input'), send: get('send'), editBar: get('edit-bar'), cancelEdit: get('cancel-edit'),
  replyBar: get('reply-bar'), resumeReply: get('resume-reply'), settingsForm: get('settings-form'), settingsFields: get('settings-fields'),
  aiUser: get('chat-ai'), modelStatus: get('model-status'), prompt: get('prompt'), webSearch: get('web-search'),
  searchEntry: get('search-entry'), searchMaxCalls: get('search-max-calls'), searchOptions: get('search-options'),
  temperature: get('temperature'), topP: get('top-p'), maxOutputTokens: get('max-tokens'), saveSettings: get('save-settings'),
  deleteChat: get('delete-chat'), deleteDialog: get('delete-dialog'), deleteTitle: get('delete-title'), deleteDescription: get('delete-description'),
  editor: get('edit-message-dialog'), editorForm: get('edit-message-form'), editorContent: get('edit-message-content'),
  editorStatus: get('edit-message-status'), editorSave: get('save-message-edit'), editorCancel: get('cancel-message-edit'),
  historyToggle: get('show-history'), settingsToggle: get('show-settings'), scrim: get('scrim'),
};
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const PARAMETER_INPUTS = { temperature: view.temperature, topP: view.topP, maxOutputTokens: view.maxOutputTokens };
const NEW_TITLE = '新对话';
const CHAT_QUERY = 'chat';
const CONFIRM_DELETE = 'confirm';
const state = { chat: null, chats: [], aiUsers: [], searchEntries: [], defaultSearchId: null, defaultSettings: null, ready: false, busy: false, edit: null, pending: null };

view.input.maxLength = LLM_CHAT_LIMITS.messageLength;
view.prompt.maxLength = LLM_CHAT_LIMITS.promptLength;
view.temperature.max = LLM_CHAT_LIMITS.temperature;
view.topP.max = LLM_CHAT_LIMITS.topP;
view.maxOutputTokens.max = LLM_CHAT_LIMITS.outputTokens;

/** 与同源聊天 API 通信，保留生成失败时返回的最新对话。 */
async function api(id, body) {
  const result = await fetch(id ? `${LLM_CHAT_API.root}/${encodeURIComponent(id)}` : LLM_CHAT_API.root, body === undefined
    ? { credentials: 'same-origin' }
    : { method: HTTP_METHOD.post, credentials: 'same-origin', headers: { 'Content-Type': JSON_MEDIA_TYPE }, body: JSON.stringify(body) });
  const data = await result.json().catch(() => ({}));
  if (result.status === HTTP_STATUS.unauthorized) {
    state.ready = false;
    renderUserBar();
  }
  if (!result.ok) {
    throw Object.assign(new Error(data.error || '聊天请求失败，请稍后重试。'), { data });
  }
  return data;
}

/** 显示当前操作结果。 */
function notice(message = '', error = false) {
  view.notice.textContent = message;
  view.notice.dataset.error = String(error);
  view.notice.hidden = !message;
}

/** 以消息 ID 为索引取得当前分支上下文。 */
function pathTo(leafId) {
  const byId = new Map((state.chat?.messages ?? []).map((message) => [message.id, message]));
  const path = [];
  for (let message = byId.get(leafId); message; message = byId.get(message.parentId)) path.push(message);
  return path.reverse();
}

/** 按父消息建立分支菜单所用的消息索引。 */
function childrenByParent() {
  const children = new Map();
  for (const message of state.chat?.messages ?? []) {
    const siblings = children.get(message.parentId) ?? [];
    siblings.push(message);
    children.set(message.parentId, siblings);
  }
  return children;
}

/** 恢复同级分支上次打开的下文，新分支使用最近写入的下文。 */
function branchLeaf(start, children) {
  let leaf = start;
  while (children.has(leaf.id)) {
    const options = children.get(leaf.id);
    leaf = options.find(({ id }) => id === leaf.selectedChildId) ?? options.at(-1);
  }
  return leaf.id;
}

/** 创建供消息使用的原生按钮。 */
function actionButton(text, label, handler, className = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = text;
  button.className = className;
  if (label) button.setAttribute('aria-label', label);
  button.addEventListener('click', handler);
  return button;
}

/** 按最后活动时间渲染对话列表。 */
function renderHistory() {
  view.chats.replaceChildren(...state.chats.map(({ id, title, updatedAt }) => {
    const item = document.createElement('li');
    const button = actionButton('', '', () => openChat(id), 'chat-item');
    const name = document.createElement('strong');
    const time = document.createElement('time');
    name.textContent = title;
    time.dateTime = updatedAt;
    time.textContent = dateFormat.format(new Date(updatedAt));
    button.append(name, time);
    if (state.chat?.id === id) button.setAttribute('aria-current', 'true');
    item.append(button);
    return item;
  }));
  view.noChats.hidden = !state.ready || state.chats.length > 0;
  view.title.textContent = state.chat?.title ?? NEW_TITLE;
}

/** 渲染一条消息及其操作与分支切换控件。 */
function renderMessage(message, children) {
  const item = document.createElement('li');
  const assistant = message.role === 'assistant';
  item.className = assistant ? 'message message-assistant' : 'message message-user';
  if (message.id) item.dataset.messageId = message.id;
  const heading = document.createElement('div');
  heading.className = 'message-heading';
  heading.textContent = assistant ? message.aiName || '历史回复' : '你';
  if (assistant) {
    const source = document.createElement('span');
    source.className = 'message-source';
    source.textContent = `${message.provider} · ${message.model}`;
    heading.append(source);
  }
  const body = document.createElement('div');
  body.className = 'message-body';
  body.textContent = message.content;
  item.append(heading, body);
  if (!message.id) return item;

  const tools = document.createElement('div');
  tools.className = 'message-tools';
  const retry = actionButton('重试', assistant ? '重新生成这条回复' : '编辑并重发这条消息',
    () => assistant ? generateReply(message.parentId) : retryUserMessage(message));
  if (assistant) retry.dataset.modelRequired = 'true';
  tools.append(
    retry,
    actionButton('编辑', '编辑这条消息', () => openMessageEditor(message)),
    actionButton('分支', '从这条消息创建新对话', () => forkChat(message)),
    actionButton('复制', '复制这条消息的文本', () => copyMessage(message.content)),
    actionButton('删除', '删除这条消息及后续分支', () => deleteMessage(message), 'delete-message'),
  );
  const siblings = children.get(message.parentId);
  if (siblings.length > 1) {
    const index = siblings.findIndex(({ id }) => id === message.id);
    const previous = siblings[index - 1];
    const next = siblings[index + 1];
    const left = actionButton('‹', '上一分支', () => switchBranch(previous, children), 'arrow');
    const right = actionButton('›', '下一分支', () => switchBranch(next, children), 'arrow');
    left.dataset.boundary = String(!previous);
    right.dataset.boundary = String(!next);
    const counter = document.createElement('span');
    counter.textContent = `${index + 1} / ${siblings.length}`;
    counter.setAttribute('aria-label', `第 ${index + 1} 个分支，共 ${siblings.length} 个`);
    const navigation = document.createElement('span');
    navigation.className = 'branch-navigation';
    navigation.append(left, counter, right);
    tools.append(navigation);
  }
  item.append(tools);
  return item;
}

/** 展示当前路径、临时发送的消息及生成状态。 */
function renderMessages() {
  const pending = state.pending;
  const messages = pathTo(pending ? pending.parentId : state.chat?.activeLeafId);
  if (pending?.content) messages.push({ role: 'user', content: pending.content });
  const children = childrenByParent();
  const rows = messages.map((message) => renderMessage(message, children));
  if (pending) {
    const waiting = document.createElement('li');
    waiting.className = 'message waiting';
    waiting.setAttribute('role', 'status');
    const text = document.createElement('p');
    text.className = 'message-body';
    text.textContent = `${state.aiUsers.find(item => item.id === pending.settings.aiUserId)?.name ?? 'AI 用户'} 正在生成回复…`;
    waiting.append(text);
    rows.push(waiting);
  }
  view.messages.replaceChildren(...rows);
  view.messages.hidden = rows.length === 0;
  view.empty.hidden = rows.length > 0;
}

/** 仅按 AI 用户 ID 选择，实际连接由服务端在每次请求时解析。 */
function selectedUser() {
  return state.aiUsers.find(user => user.id === Number(view.aiUser.value));
}

/** 历史对话无用户或角色已删除时，必须显式重新选择。 */
function fillSettings(settings) {
  view.aiUser.replaceChildren(new Option('选择 AI 用户', ''), ...state.aiUsers.map(user => {
    const option = new Option(user.name + (user.available ? '' : '（暂无可用连接）'), user.id);
    option.disabled = !user.available;
    return option;
  }));
  view.aiUser.value = settings?.aiUserId ?? '';
  for (const input of Object.values(PARAMETER_INPUTS)) input.placeholder = '使用模型默认值';
  view.webSearch.checked = settings?.webSearch === true;
  fillSearch(settings?.searchEntryId, settings?.searchMaxCalls);
  view.prompt.value = settings?.prompt ?? '';
  for (const [parameter, input] of Object.entries(PARAMETER_INPUTS)) input.value = settings?.[parameter] ?? '';
}

/** 仅展示当前聊天对象可以调用的搜索服务。 */
function fillSearch(id, maxCalls) {
  const entries = state.searchEntries.filter(entry => entry.provider !== 'codex' || selectedUser()?.supportsCodexSearch);
  const selected = entries.find(entry => entry.id === (id ?? state.defaultSearchId));
  const hint = !entries.length ? '当前聊天对象没有可用搜索连接' : id && !selected ? '原连接不可用，请重新选择' : '请选择搜索连接';
  view.searchEntry.replaceChildren(new Option(hint, ''), ...entries.map(entry =>
    new Option(entry.name + (entry.id === state.defaultSearchId ? '（默认）' : ''), entry.id)));
  view.searchEntry.value = selected?.id ?? '';
  view.searchMaxCalls.value = selected ? maxCalls ?? selected.maxCalls : '';
  toggleSearch();
}

/** 未开启时隐藏并跳过搜索字段校验。 */
function toggleSearch() {
  view.searchOptions.hidden = view.searchEntry.disabled = !view.webSearch.checked;
  view.searchMaxCalls.disabled = !view.webSearch.checked || !view.searchEntry.value;
}

/** 从表单读取本次请求使用的模型与非空参数。 */
function readSettings() {
  if (!view.settingsForm.reportValidity()) return null;
  const settings = { aiUserId: Number(view.aiUser.value), prompt: view.prompt.value, webSearch: view.webSearch.checked };
  if (view.searchEntry.value) {
    settings.searchEntryId = view.searchEntry.value;
    const calls = view.searchMaxCalls.valueAsNumber;
    if (Number.isInteger(calls) && calls >= Number(view.searchMaxCalls.min) && calls <= Number(view.searchMaxCalls.max)) {
      settings.searchMaxCalls = calls;
    }
  }
  for (const [parameter, input] of Object.entries(PARAMETER_INPUTS)) {
    if (Number.isFinite(input.valueAsNumber)) settings[parameter] = input.valueAsNumber;
  }
  return settings;
}

/** 根据登录、分支和模型可用性更新操作状态。 */
function updateControls() {
  const usable = Boolean(selectedUser()?.available);
  const editable = state.ready && !state.busy;
  const awaitingReply = Boolean(state.chat?.messages.some(({ id, role }) => id === state.chat.activeLeafId && role === 'user'));
  view.settingsFields.disabled = !editable;
  view.saveSettings.disabled = !editable || !usable;
  view.deleteChat.disabled = !editable || !state.chat;
  view.editorSave.disabled = !editable;
  view.editorCancel.disabled = state.busy;
  view.editorContent.readOnly = state.busy;
  view.newChat.disabled = !editable;
  view.input.disabled = !editable || (awaitingReply && !state.edit);
  view.send.disabled = view.input.disabled || !usable || !view.input.value.trim();
  view.cancelEdit.disabled = !editable;
  view.resumeReply.disabled = !editable || !usable;
  view.editBar.hidden = !state.edit;
  view.replyBar.hidden = !awaitingReply || Boolean(state.edit) || Boolean(state.pending);
  view.modelStatus.textContent = state.aiUsers.some(user => user.available) ? '请选择可用的 AI 用户。' : '没有可用的聊天对象，请管理员检查 AI 用户的 API 连接或 Codex 订阅登录状态。';
  view.modelStatus.hidden = !state.ready || usable;
  for (const button of view.chats.querySelectorAll('button')) button.disabled = !editable;
  for (const button of view.messages.querySelectorAll('button')) {
    button.disabled = !editable || button.dataset.boundary === 'true' || (button.dataset.modelRequired === 'true' && !usable);
  }
}

/** 持久保留当前对话的链接，并把响应同步到页面。 */
function receive(result, syncSettings = true) {
  if (result.chats) state.chats = result.chats;
  if (Object.hasOwn(result, 'chat')) state.chat = result.chat;
  const url = new URL(location.href);
  if (state.chat) url.searchParams.set(CHAT_QUERY, state.chat.id);
  else url.searchParams.delete(CHAT_QUERY);
  history.replaceState(null, '', url);
  if (syncSettings) fillSettings(state.chat?.settings ?? state.defaultSettings);
  renderHistory();
  renderMessages();
}

/** 关闭或切换窄屏侧栏。 */
function showPanel(panel = '') {
  const opened = panel !== view.workspace.dataset.panel ? panel : '';
  view.workspace.dataset.panel = opened;
  view.historyToggle.setAttribute('aria-expanded', String(opened === 'history'));
  view.settingsToggle.setAttribute('aria-expanded', String(opened === 'settings'));
  view.scrim.hidden = !opened;
}

/** 串行处理页面操作，阻止重复点击提交。 */
async function run(work, reportError = (message) => notice(message, true)) {
  if (!state.ready || state.busy) return;
  state.busy = true;
  notice();
  updateControls();
  try {
    await work();
  } catch (error) {
    if (error.data?.chat) receive(error.data);
    reportError(error.message);
  } finally {
    state.busy = false;
    updateControls();
  }
}

/** 滚动至对话末尾，显示刚发送的消息或新生成的回复。 */
function scrollEnd() {
  view.scroll.scrollTop = view.scroll.scrollHeight;
}

/** 在切换对话时重置原对话的输入和侧栏。 */
function showChat(result) {
  state.edit = null;
  view.input.value = '';
  receive(result);
  showPanel();
  scrollEnd();
}

/** 打开已保存的对话。 */
function openChat(id) {
  return run(async () => showChat(await api(id)));
}

/** 在第一次发送或主动保存时登记新对话。 */
async function ensureChat(settings) {
  if (!state.chat) receive(await api(null, { settings }));
  return state.chat.id;
}

/** 切换到相邻的消息分支并保留选择。 */
function switchBranch(sibling, children) {
  if (!sibling) return;
  return run(async () => {
    const leafId = branchLeaf(sibling, children);
    const result = await api(state.chat.id, { action: LLM_CHAT_API.select, leafId });
    cancelEdit();
    receive(result, false);
    view.messages.querySelector(`[data-message-id="${sibling.id}"]`)?.scrollIntoView({ block: 'nearest' });
  });
}

/** 将用户消息复制到编辑器，发送时以同一父节点开启新分支。 */
function retryUserMessage(message) {
  state.edit = { message, draft: state.edit?.draft ?? view.input.value };
  view.input.value = message.content;
  notice();
  updateControls();
  view.input.focus();
}

/** 打开已有消息的正文编辑窗口。 */
function openMessageEditor(message) {
  view.editor.dataset.messageId = String(message.id);
  view.editorContent.value = message.content;
  view.editorStatus.hidden = true;
  view.editor.showModal();
}

/** 在编辑窗口内显示提交失败的原因。 */
function editorError(message) {
  view.editorStatus.textContent = message;
  view.editorStatus.hidden = false;
}

/** 复制目标消息的祖先路径，在新对话打开后为用户消息生成回复。 */
function forkChat(message) {
  const modelSelected = selectedUser()?.available;
  const settings = modelSelected ? readSettings() : undefined;
  if (modelSelected && !settings) return;
  return run(async () => {
    const result = await api(state.chat.id, { action: LLM_CHAT_API.fork, messageId: message.id, settings });
    showChat(result);
    if (message.role === 'user') {
      await requestGeneration(LLM_CHAT_API.reply, result.chat.activeLeafId, result.chat.settings);
    } else {
      notice('已创建分支对话。');
    }
  });
}

/** 复制完整的消息正文，兼容没有异步剪贴板接口的 HTTP 页面。 */
async function copyMessage(content) {
  try {
    await copyText(content);
  } catch {
    notice('无法复制文本，请选中消息后手动复制。', true);
    return;
  }
  notice('已复制消息文本。');
}

/** 仅在用户确认后发出删除请求。 */
function confirmDeletion(title, description, work) {
  view.deleteTitle.textContent = title;
  view.deleteDescription.textContent = description;
  view.deleteDialog.returnValue = '';
  view.deleteDialog.addEventListener('close', () => {
    if (view.deleteDialog.returnValue === CONFIRM_DELETE) run(work);
  }, { once: true });
  view.deleteDialog.showModal();
}

/** 删除消息及其后续分支，显示仍保留的上下文。 */
function deleteMessage(message) {
  const chatId = state.chat.id;
  confirmDeletion('删除消息', '将删除这条消息及其下的所有后续分支。此操作无法撤销。', async () => {
    const result = await api(chatId, { action: LLM_CHAT_API.deleteMessage, messageId: message.id });
    if (state.edit && !result.chat.messages.some(({ id }) => id === state.edit.message.id)) cancelEdit();
    receive(result, false);
    scrollEnd();
    notice('已删除消息及后续分支。');
  });
}

/** 删除整个对话，并打开列表中下一条可用的对话。 */
function deleteChat() {
  const { id, title } = state.chat;
  confirmDeletion('删除对话', `将删除「${title}」及其所有消息和分支。此操作无法撤销。`, async () => {
    const result = await api(id, { action: LLM_CHAT_API.deleteChat });
    showChat(result);
    if (result.chats.length) showChat(await api(result.chats[0].id));
    notice('已删除对话。');
  });
}

/** 取消改写并恢复先前的输入草稿。 */
function cancelEdit() {
  if (!state.edit) return;
  view.input.value = state.edit.draft;
  state.edit = null;
  updateControls();
}

/** 提交消息或重试，并显示相同设置快照对应的生成状态。 */
async function requestGeneration(action, parentId, settings, content) {
  const id = await ensureChat(settings);
  state.pending = { parentId, settings, content };
  renderMessages();
  updateControls();
  scrollEnd();
  let result;
  try {
    result = await api(id, { action, parentId, settings, content });
  } catch (error) {
    if (error.data?.chat && content) {
      state.edit = null;
      view.input.value = '';
    }
    throw error;
  } finally {
    state.pending = null;
    renderMessages();
  }
  if (content) {
    state.edit = null;
    view.input.value = '';
  } else {
    cancelEdit();
  }
  receive(result);
  scrollEnd();
}

/** 为选中的用户消息生成另一个回复。 */
function generateReply(parentId) {
  const settings = readSettings();
  if (settings) run(() => requestGeneration(LLM_CHAT_API.reply, parentId, settings));
}

view.newChat.addEventListener('click', () => {
  state.edit = null;
  view.input.value = '';
  notice();
  receive({ chat: null });
  showPanel();
  updateControls();
  view.input.focus();
});
view.historyToggle.addEventListener('click', () => showPanel('history'));
view.settingsToggle.addEventListener('click', () => showPanel('settings'));
view.scrim.addEventListener('click', () => showPanel());
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !view.editor.open && !view.deleteDialog.open) showPanel();
});
view.deleteChat.addEventListener('click', deleteChat);
view.editor.addEventListener('cancel', (event) => { if (state.busy) event.preventDefault(); });
view.editorContent.addEventListener('input', () => { view.editorStatus.hidden = true; });
view.editorForm.addEventListener('submit', (event) => {
  if (event.submitter === view.editorCancel) return;
  event.preventDefault();
  const content = view.editorContent.value;
  if (!content.trim()) {
    editorError('请输入消息内容。');
    return;
  }
  const messageId = Number(view.editor.dataset.messageId);
  run(async () => {
    view.editorStatus.hidden = true;
    const result = await api(state.chat.id, { action: LLM_CHAT_API.edit, messageId, content });
    view.editor.close();
    receive(result, false);
    view.messages.querySelector(`[data-message-id="${messageId}"]`)?.scrollIntoView({ block: 'nearest' });
    notice('已保存消息修改。');
  }, editorError);
});
view.cancelEdit.addEventListener('click', () => { cancelEdit(); view.input.focus(); });
view.resumeReply.addEventListener('click', () => generateReply(state.chat.activeLeafId));
view.aiUser.addEventListener('change', () => {
  fillSearch(view.searchEntry.value || undefined, view.searchMaxCalls.value || undefined);
  updateControls();
});
view.webSearch.addEventListener('change', toggleSearch);
view.searchEntry.addEventListener('change', () => {
  view.searchMaxCalls.value = state.searchEntries.find(entry => entry.id === view.searchEntry.value)?.maxCalls ?? '';
  toggleSearch();
});
view.input.addEventListener('input', updateControls);
view.input.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || view.send.disabled) return;
  event.preventDefault();
  view.composer.requestSubmit();
});
view.composer.addEventListener('submit', (event) => {
  event.preventDefault();
  if (view.send.disabled) return;
  const settings = readSettings();
  if (!settings) return;
  const parentId = state.edit ? state.edit.message.parentId : state.chat?.activeLeafId ?? null;
  const content = view.input.value.trim();
  run(() => requestGeneration(LLM_CHAT_API.send, parentId, settings, content));
});
view.settingsForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (view.saveSettings.disabled) return;
  const settings = readSettings();
  if (!settings) return;
  run(async () => {
    if (state.chat) receive(await api(state.chat.id, { action: LLM_CHAT_API.settings, settings }));
    else await ensureChat(settings);
    notice('已保存对话设置。');
  });
});

/** 装载用户栏、可用模型、历史列表与指定的聊天记录。 */
async function initialize() {
  try {
    const { user, aiUsers, defaultSettings, chats, searchEntries = [], defaultSearchId } = await api();
    renderUserBar(user);
    Object.assign(state, { aiUsers, defaultSettings, searchEntries, defaultSearchId, ready: true });
    const selectedId = new URL(location.href).searchParams.get(CHAT_QUERY);
    const firstId = chats.find(({ id }) => id === selectedId)?.id ?? chats[0]?.id;
    receive({ chats, ...(firstId ? await api(firstId) : {}) });
    scrollEnd();
  } catch (error) {
    notice(error.message, true);
  } finally {
    updateControls();
  }
}

renderUserBar();
onAuthSuccess(initialize);
initialize();
