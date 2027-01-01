import { initializeUserBar } from './user-bar.js';
import { openAuthDialog } from './auth_dialog.js';
import { canAccessEntry, PORTAL_CONFIG_PATH } from '../../common/portal.js';

const container = document.getElementById('portal-groups');
const groupTemplate = document.getElementById('portal-group-template');
const entryTemplate = document.getElementById('portal-entry-template');

/** 根据当前会话重建入口，跳过没有可见按钮的分组。 */
function renderGroups(groups, user) {
  const fragment = document.createDocumentFragment();
  for (const [index, group] of groups.entries()) {
    const entries = group.entries.filter(entry => canAccessEntry(entry, user));
    if (!entries.length) continue;
    const section = groupTemplate.content.firstElementChild.cloneNode(true);
    const heading = section.querySelector('h2');
    heading.id = `portal-group-${index}`;
    heading.textContent = group.title;
    section.setAttribute('aria-labelledby', heading.id);
    section.querySelector('.portal-group-icon').textContent = group.icon;
    section.querySelector('p').textContent = group.description;
    const nav = section.querySelector('nav');
    nav.setAttribute('aria-labelledby', heading.id);
    for (const entry of entries) {
      const link = entryTemplate.content.firstElementChild.cloneNode(true);
      link.href = entry.path;
      if (entry.external) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      link.querySelector('.portal-entry-icon').textContent = entry.icon;
      link.querySelector('strong').textContent = entry.title;
      link.querySelector('.portal-entry-content span').textContent = entry.description;
      nav.append(link);
    }
    fragment.append(section);
  }
  container.replaceChildren(fragment);
}

/** 配置加载失败时仍允许登录、注册。 */
async function loadGroups() {
  try {
    const response = await fetch(PORTAL_CONFIG_PATH);
    if (!response.ok) throw new Error(response.statusText);
    return (await response.json()).groups;
  } catch {
    container.textContent = '首页入口加载失败，请刷新页面重试。';
    return null;
  } finally {
    container.removeAttribute('aria-busy');
  }
}

const groups = loadGroups();
const url = new URL(location.href);
const mode = url.searchParams.get('auth');
const expired = url.searchParams.get('expired') === '1';
const user = await initializeUserBar(async currentUser => {
  const config = await groups;
  if (config) renderGroups(config, currentUser);
});
if (mode === 'login' || mode === 'register') {
  url.searchParams.delete('auth');
  url.searchParams.delete('expired');
  history.replaceState(null, '', url);
  if (!user) void openAuthDialog({ mode, message: expired ? '登录已过期，请重新登录。' : '' });
}
