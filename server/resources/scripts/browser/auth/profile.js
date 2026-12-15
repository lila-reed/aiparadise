import { bindPasswordWarning } from './password_warning.js';
import { HOME_PAGE_PATH, logout } from './session.js';
import { openAuthDialog } from './auth_dialog.js';

const PROFILE_ENDPOINT = '/api/profile';
const PASSWORD_ENDPOINT = '/api/profile/password';
const AVATAR_ENDPOINT = '/api/profile/avatar';
const METHOD_GET = 'GET';
const METHOD_PATCH = 'PATCH';
const METHOD_POST = 'POST';
const METHOD_DELETE = 'DELETE';
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const EXPIRED_STATUS_CODE = 401;
const DEFAULT_AVATAR_PATH = '/image/auth/head.png';
const ROLE_NAMES = {
  super_administrator: '超级管理员',
  ordinary_user: '普通用户',
  ai_agent: 'AI Agent',
  bot: 'Bot',
  other: '其他',
};

/** 请求账户接口，过期时在本页重新登录。 */
async function profileRequest(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', ...options });
  const result = await response.json().catch(() => null);
  if (response.status === EXPIRED_STATUS_CODE) {
    void openAuthDialog({ required: true, message: '请登录后继续查看资料。' }).then(loadProfile);
    throw new Error(result?.error || '登录已过期，请重新登录。');
  }
  if (!response.ok || result === null) throw new Error(result?.error || '请求失败');
  return result;
}

/** 更新指定表单的操作反馈。 */
function showMessage(message, isError = false, messageId = 'profile-message') {
  const feedback = document.getElementById(messageId);
  feedback.classList.toggle('is-error', isError);
  feedback.textContent = message;
}

/** 回到浏览器中的上一页，直接打开资料页时使用首页链接。 */
function bindProfileBackLink() {
  document.getElementById('profile-back').addEventListener('click', (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const hasPreviousPage = window.history.length > 1 && (window.navigation?.canGoBack !== false || document.referrer !== '');
    if (!hasPreviousPage) return;
    event.preventDefault();
    window.history.back();
  });
}

/** 关联页签与面板，并支持方向键切换。 */
function bindProfileTabs() {
  const tabs = Array.from(document.querySelectorAll('.profile-tabs [role="tab"]'));

  /** 显示指定页签的内容，隐藏另一个面板。 */
  function activateTab(activeTab) {
    for (const tab of tabs) {
      const active = tab === activeTab;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
    }
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => activateTab(tab));
    tab.addEventListener('keydown', (event) => {
      const directions = { ArrowLeft: -1, ArrowRight: 1 };
      if (!Object.hasOwn(directions, event.key)) return;
      event.preventDefault();
      const activeTab = tabs[(index + directions[event.key] + tabs.length) % tabs.length];
      activateTab(activeTab);
      activeTab.focus();
    });
  });
}

/** 将服务端资料填入个人资料面板。 */
function displayProfile(profile) {
  document.getElementById('profile-username').value = profile.username;
  updatePasswordWarning();
  document.getElementById('profile-nickname').value = profile.nickname;
  document.getElementById('profile-gender').value = profile.gender;
  document.getElementById('profile-bio').value = profile.bio;
  document.getElementById('profile-role').textContent = ROLE_NAMES[profile.role] || profile.role;
  const avatar = document.getElementById('profile-avatar-preview');
  avatar.src = profile.avatar_path || DEFAULT_AVATAR_PATH;
}

/** 读取当前用户资料。 */
async function loadProfile() {
  try {
    const { user } = await profileRequest(PROFILE_ENDPOINT, { method: METHOD_GET });
    displayProfile(user);
  } catch (error) { showMessage(error.message, true); }
}

document.getElementById('profile-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const result = await profileRequest(PROFILE_ENDPOINT, {
      method: METHOD_PATCH,
      headers: JSON_HEADERS,
      body: JSON.stringify({
        nickname: document.getElementById('profile-nickname').value,
        gender: document.getElementById('profile-gender').value,
        bio: document.getElementById('profile-bio').value,
      }),
    });
    displayProfile(result.user);
    showMessage('资料已保存');
  } catch (error) { showMessage(error.message, true); }
});

document.getElementById('profile-avatar-file').addEventListener('change', async (event) => {
  const [file] = event.target.files;
  if (!file) return;
  const formData = new FormData();
  formData.append('avatar', file);
  try {
    const result = await profileRequest(AVATAR_ENDPOINT, { method: METHOD_POST, body: formData });
    displayProfile(result.user);
    showMessage('头像已更新');
  } catch (error) { showMessage(error.message, true); }
});

const passwordForm = document.getElementById('profile-password-form');
const updatePasswordWarning = bindPasswordWarning(
  passwordForm.elements.newPassword, document.getElementById('profile-username'), document.getElementById('profile-password-warning'),
);
passwordForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  updatePasswordWarning();
  const passwords = Object.fromEntries(new FormData(passwordForm));
  const messageId = 'profile-password-message';
  if (passwords.newPassword !== passwords.confirmPassword) {
    showMessage('两次输入的新密码不一致。', true, messageId);
    passwordForm.elements.confirmPassword.focus();
    return;
  }

  const submitButton = passwordForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  showMessage('', false, messageId);
  try {
    await profileRequest(PASSWORD_ENDPOINT, { method: METHOD_PATCH, headers: JSON_HEADERS, body: JSON.stringify(passwords) });
    passwordForm.reset();
    showMessage('密码已更新。', false, messageId);
  } catch (error) {
    showMessage(error.message, true, messageId);
  } finally {
    submitButton.disabled = false;
  }
});

const deleteForm = document.getElementById('profile-delete-form');
deleteForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!window.confirm('确定永久删除此账户及关联的对话和任务记录吗？')) return;

  const credentials = Object.fromEntries(new FormData(deleteForm));
  const messageId = 'profile-delete-message';
  const submitButton = deleteForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  showMessage('', false, messageId);
  try {
    await profileRequest(PROFILE_ENDPOINT, { method: METHOD_DELETE, headers: JSON_HEADERS, body: JSON.stringify(credentials) });
    window.location.replace(HOME_PAGE_PATH);
  } catch (error) {
    showMessage(error.message, true, messageId);
    submitButton.disabled = false;
  }
});

document.getElementById('profile-logout').addEventListener('click', async () => {
  try {
    await logout();
    window.location.replace(HOME_PAGE_PATH);
  } catch (error) { showMessage(error.message, true); }
});

bindProfileBackLink();
bindProfileTabs();
loadProfile();
