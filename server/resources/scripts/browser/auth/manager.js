import { ADMIN_PLUGIN, enabledPlugins } from './plugins.js';
import { managerRequest } from './manager_request.js';
import { bindPortalAccess } from './portal_access.js';
import { RA2_PORTAL } from '../../common/portal.js';

const USERS_ENDPOINT = '/api/manager/users';
const RESET_ENDPOINT = '/api/manager/reset-database';
const SHUTDOWN_ENDPOINT = '/api/manager/shutdown';
const MANAGER_LOGIN_PATH = '/html/manager-login.html';
const HTTP_METHOD_GET = 'GET';
const HTTP_METHOD_POST = 'POST';
const HTTP_METHOD_PATCH = 'PATCH';
const HTTP_METHOD_DELETE = 'DELETE';
const USER_ROLE_ACTION = 'role';
const RESET_PASSWORD_ACTION = 'reset-password';
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const USERS_LIST_ID = 'users-list';
const MESSAGE_ID = 'manager-message';
const RESET_BUTTON_ID = 'reset-database';
const SHUTDOWN_BUTTON_ID = 'shutdown-server';
const DEFAULT_AVATAR_PATH = '/image/auth/head.png';
const AI_AGENT_ROLE = 'ai_agent';
const ROLE_NAMES = {
  super_administrator: '超级管理员',
  ordinary_user: '普通用户',
  ai_agent: 'AI Agent',
  bot: 'Bot',
  other: '其他',
};

let usersRefreshVersion = 0;

function showMessage(message) {
  document.getElementById(MESSAGE_ID).textContent = message;
}

/** 创建管理列表中的操作按钮。 */
function createUserActionButton(label, action, dangerous = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = dangerous ? 'danger-button user-action-button' : 'user-action-button';
  button.textContent = label;
  button.addEventListener('click', action);
  return button;
}

/** 在用户当前身份旁提供保存操作，避免仅切换选项时提交。 */
function createUserRoleEditor(user) {
  const editor = document.createElement('div');
  editor.className = 'user-role-editor';
  const select = document.createElement('select');
  select.setAttribute('aria-label', `${user.username}的用户类型`);
  for (const [role, name] of Object.entries(ROLE_NAMES)) {
    select.add(new Option(name, role));
  }
  if (!Object.hasOwn(ROLE_NAMES, user.role)) select.add(new Option(user.role, user.role));
  select.value = user.role;

  const save = createUserActionButton('保存', async () => {
    const role = select.value;
    select.disabled = true;
    save.disabled = true;
    try {
      await managerRequest(`${USERS_ENDPOINT}/${user.id}/${USER_ROLE_ACTION}`, {
        method: HTTP_METHOD_PATCH,
        headers: JSON_HEADERS,
        body: JSON.stringify({ role }),
      });
      user.role = role;
      await refreshUsers('用户类型已更新');
    } catch (error) {
      showMessage(error.message);
    } finally {
      select.disabled = false;
      save.disabled = select.value === user.role;
    }
  });
  save.setAttribute('aria-label', `保存${user.username}的用户类型`);
  save.disabled = true;
  select.addEventListener('change', () => { save.disabled = select.value === user.role; });
  editor.append(select, save);
  return editor;
}

/** 渲染用户列表及各账户的管理操作。 */
function renderUsers(users) {
  const tableBody = document.getElementById(USERS_LIST_ID);
  tableBody.replaceChildren();
  for (const user of users) {
    const row = document.createElement('tr');
    const avatarCell = document.createElement('td');
    const avatar = document.createElement('img');
    avatar.className = 'user-list-avatar';
    avatar.alt = `${user.nickname}的头像`;
    avatar.src = user.avatar_path || DEFAULT_AVATAR_PATH;
    avatarCell.append(avatar);
    const usernameCell = document.createElement('td');
    const nicknameCell = document.createElement('td');
    const genderCell = document.createElement('td');
    const roleCell = document.createElement('td');
    const actionsCell = document.createElement('td');
    usernameCell.textContent = user.username;
    nicknameCell.textContent = user.nickname;
    genderCell.textContent = user.gender;
    roleCell.append(createUserRoleEditor(user));
    const profileLink = document.createElement('a');
    profileLink.className = 'user-profile-link';
    profileLink.href = `/html/userprofile.html?id=${encodeURIComponent(user.id)}`;
    profileLink.textContent = user.role === AI_AGENT_ROLE ? '编辑资料' : '查看资料';
    actionsCell.append(
      profileLink,
      createUserActionButton('重置密码', () => resetUserPassword(user)),
      createUserActionButton('清空 Token', () => clearUserTokens(user.id)),
      createUserActionButton('删除用户', () => deleteUser(user.id), true),
    );
    row.append(avatarCell, usernameCell, nicknameCell, genderCell, roleCell, actionsCell);
    tableBody.append(row);
  }
}

/** 从服务端刷新用户列表并显示最近一次操作结果。 */
async function refreshUsers(message) {
  const version = ++usersRefreshVersion;
  try {
    const result = await managerRequest(USERS_ENDPOINT, { method: HTTP_METHOD_GET });
    if (version !== usersRefreshVersion) return;
    renderUsers(result.users);
    showMessage(message ?? `共 ${result.users.length} 位用户`);
  } catch (error) {
    if (version === usersRefreshVersion) showMessage(error.message);
  }
}

/** 确认后将指定账户的密码恢复为初始密码。 */
async function resetUserPassword(user) {
  if (!window.confirm(`确定将「${user.username}」的密码恢复为初始密码并撤销其全部登录会话吗？`)) return;
  try {
    await managerRequest(`${USERS_ENDPOINT}/${user.id}/${RESET_PASSWORD_ACTION}`, { method: HTTP_METHOD_POST });
    showMessage(`「${user.username}」的密码已恢复为初始密码 aiparadise`);
  } catch (error) {
    showMessage(error.message);
  }
}

async function deleteUser(userId) {
  if (!window.confirm('确定删除该用户及其全部 Token 吗？')) return;
  try {
    await managerRequest(`${USERS_ENDPOINT}/${userId}`, { method: HTTP_METHOD_DELETE });
    await refreshUsers();
  } catch (error) {
    showMessage(error.message);
  }
}

async function clearUserTokens(userId) {
  if (!window.confirm('确定清空该用户的全部 Token 吗？')) return;
  try {
    await managerRequest(`${USERS_ENDPOINT}/${userId}/clear-tokens`, { method: HTTP_METHOD_POST });
    showMessage('该用户的 Token 已清空');
  } catch (error) {
    showMessage(error.message);
  }
}

function bindTabs() {
  const tabs = document.querySelectorAll('.manager-tab');
  tabs.forEach((tab) => tab.addEventListener('click', () => {
    tabs.forEach((candidate) => candidate.classList.toggle('is-active', candidate === tab));
    document.querySelectorAll('.manager-main > .manager-panel').forEach((panel) => {
      panel.hidden = panel.id !== tab.dataset.panel;
    });
  }));
}

function bindResetDatabase() {
  document.getElementById(RESET_BUTTON_ID).addEventListener('click', async () => {
    if (!window.confirm('此操作将删除全部用户、Token、模型连接和密钥，并恢复首页入口默认设置，确定继续吗？')) return;
    try {
      await managerRequest(RESET_ENDPOINT, { method: HTTP_METHOD_POST });
      window.location.replace(MANAGER_LOGIN_PATH);
    } catch (error) {
      showMessage(error.message);
    }
  });
}

function bindShutdownServer() {
  document.getElementById(SHUTDOWN_BUTTON_ID).addEventListener('click', async () => {
    if (!window.confirm('确定停止服务器并结束进程吗？')) return;
    try {
      await managerRequest(SHUTDOWN_ENDPOINT, { method: HTTP_METHOD_POST });
      showMessage('服务器正在停机');
    } catch (error) {
      showMessage(error.message);
    }
  });
}

/** 地址公开展示在首页，恢复默认值后仍需显式保存。 */
function bindExperienceUrl() {
  const form = document.getElementById('ra2-portal');
  const input = document.getElementById('ra2-url');
  const status = document.getElementById('ra2-status');
  input.maxLength = RA2_PORTAL.maxLength;
  async function sync(save) {
    const options = save ? {
      method: HTTP_METHOD_PATCH, headers: JSON_HEADERS, body: JSON.stringify({ url: input.value.trim() }),
    } : {};
    for (const control of form.elements) control.disabled = true;
    try {
      const result = await managerRequest(RA2_PORTAL.endpoint, options);
      input.value = result.url;
      status.textContent = save ? '地址已保存，刷新首页即可查看。' : '可在「首页入口」中设置是否向普通用户展示此链接。';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      for (const control of form.elements) control.disabled = false;
    }
  }
  form.querySelector('button[type="button"]').addEventListener('click', () => {
    input.value = RA2_PORTAL.defaultUrl;
    status.textContent = '已填入默认地址，点击「保存地址」生效。';
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    sync(true);
  });
  sync(false);
}

bindExperienceUrl();
bindTabs();
bindPortalAccess();
bindResetDatabase();
bindShutdownServer();
refreshUsers();

/** 可选面板只有在服务端启用对应模块时才加载。 */
async function loadAdminPanels() {
  const plugins = await enabledPlugins();
  if (plugins.has(ADMIN_PLUGIN.models)) await loadModels();
}

/** 模型、语音与搜索设置共享同一组管理接口。 */
async function loadModels() {
  const { bindModelAdmin } = await import('../model_admin/model_admin.js');
  const { bindSearchAdmin } = await import('../model_admin/search_admin.js');
  const { bindSpeechAdmin } = await import('../model_admin/speech_admin.js');
  const { bindASRAdmin } = await import('../model_admin/asr_admin.js');
  bindModelAdmin();
  bindSearchAdmin();
  bindSpeechAdmin();
  bindASRAdmin();
  for (const panel of ['models-panel', 'search-panel', 'speech-panel', 'asr-panel']) {
    const tab = document.querySelector('[data-panel="' + panel + '"]');
    tab.hidden = false;
    if (location.hash === '#' + panel) tab.click();
  }
}

loadAdminPanels().catch(error => showMessage(error.message));
