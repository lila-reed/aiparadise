import { ADMIN_PLUGIN, enabledPlugins } from './plugins.js';
import { managerRequest } from './manager_request.js';

const MANAGER_USERS_ENDPOINT = '/api/manager/users';
const DEFAULT_AVATAR_PATH = '/image/auth/head.png';
const AI_AGENT_ROLE = 'ai_agent';
const HTTP_METHOD_PATCH = 'PATCH';
const HTTP_METHOD_POST = 'POST';
const ROLE_NAMES = {
  super_administrator: '超级管理员',
  ordinary_user: '普通用户',
  ai_agent: 'AI Agent',
  bot: 'Bot',
  other: '其他',
};

/** 显示资料请求的结果。 */
function showMessage(message) {
  document.getElementById('view-message').textContent = message;
}

/** 显示服务器资源头像或上传头像。 */
function displayAvatar(user) {
  document.getElementById('view-avatar').src = user.avatar_path || DEFAULT_AVATAR_PATH;
}

/** 为 AI Agent 显示编辑字段并绑定保存和头像上传。 */
function bindProfileEditor(userEndpoint, user) {
  const form = document.getElementById('edit-profile-form');
  const nickname = document.getElementById('edit-nickname');
  const gender = document.getElementById('edit-gender');
  const bio = document.getElementById('edit-bio');
  const saveButton = document.getElementById('save-profile');
  const avatarFile = document.getElementById('edit-avatar-file');

  nickname.value = user.nickname;
  gender.value = user.gender;
  bio.value = user.bio;
  form.hidden = false;
  document.getElementById('edit-avatar').hidden = false;
  document.getElementById('view-profile-details').hidden = true;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    saveButton.disabled = true;
    showMessage('正在保存资料…');
    try {
      await managerRequest(`${userEndpoint}/profile`, {
        method: HTTP_METHOD_PATCH,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nickname: nickname.value, gender: gender.value, bio: bio.value }),
      });
      showMessage('资料已保存');
    } catch (error) {
      showMessage(error.message);
    } finally {
      saveButton.disabled = false;
    }
  });

  avatarFile.addEventListener('change', async () => {
    const [file] = avatarFile.files;
    if (!file) return;
    const formData = new FormData();
    formData.append('avatar', file);
    avatarFile.disabled = true;
    showMessage('正在上传头像…');
    try {
      const { user: updatedUser } = await managerRequest(`${userEndpoint}/avatar`, { method: HTTP_METHOD_POST, body: formData });
      displayAvatar(updatedUser);
      showMessage('头像已更新');
    } catch (error) {
      showMessage(error.message);
    } finally {
      avatarFile.value = '';
      avatarFile.disabled = false;
    }
  });
}

/** 读取并展示管理列表选中的用户资料。 */
async function loadUserProfile() {
  const userId = new URL(window.location.href).searchParams.get('id');
  if (!userId || !/^\d+$/.test(userId)) {
    showMessage('用户编号无效');
    return;
  }
  try {
    const userEndpoint = `${MANAGER_USERS_ENDPOINT}/${userId}`;
    const { user } = await managerRequest(`${userEndpoint}/profile`);
    document.getElementById('view-username').textContent = user.username;
    document.getElementById('view-nickname').textContent = user.nickname;
    document.getElementById('view-gender').textContent = user.gender;
    document.getElementById('view-role').textContent = ROLE_NAMES[user.role] || user.role;
    document.getElementById('view-bio').textContent = user.bio || '暂无';
    displayAvatar(user);
    if (user.role === AI_AGENT_ROLE) {
      bindProfileEditor(userEndpoint, user);
      if ((await enabledPlugins()).has(ADMIN_PLUGIN.models)) {
        const { bindModelRoutes } = await import('../model_admin/model_admin.js');
        const { bindSpeechProfile } = await import('../model_admin/speech_admin.js');
        await Promise.all([bindModelRoutes(user.id), bindSpeechProfile(user.id)]);
      }
    }
  } catch (error) {
    showMessage(error.message);
  }
}

loadUserProfile();
