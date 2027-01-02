import { PORTAL_ACCESS_ENDPOINT } from '../../common/portal.js';
import { managerRequest } from './manager_request.js';

/** 切换面板时保留未保存的选择，只提交本次修改过的入口。 */
export function bindPortalAccess() {
  const tab = document.querySelector('[data-panel="portal-panel"]');
  const form = document.getElementById('portal-access');
  const settings = document.getElementById('portal-settings');
  const status = document.getElementById('portal-status');
  const defaults = document.getElementById('portal-defaults');
  const save = document.getElementById('portal-save');
  let loaded = false;

  /** 空值表示跟随配置，显式选择即使与默认值相同也会保存。 */
  function render(groups) {
    settings.replaceChildren();
    for (const group of groups) {
      const section = document.createElement('section');
      const heading = document.createElement('h3');
      heading.textContent = group.title;
      section.append(heading);
      for (const entry of group.entries) {
        const label = document.createElement('label');
        const title = document.createElement('span');
        title.textContent = entry.icon + ' ' + entry.title;
        const select = document.createElement('select');
        select.name = entry.key;
        select.add(new Option(`跟随配置（${entry.defaultAllowUser ? '开放' : '关闭'}）`, ''));
        select.add(new Option('开放', 'true'));
        select.add(new Option('关闭', 'false'));
        select.value = select.dataset.saved = String(entry.override ?? '');
        label.append(title, select);
        section.append(label);
      }
      settings.append(section);
    }
  }

  /** 标出待保存的行，取消改动后自动禁用保存。 */
  function changes() {
    const overrides = {};
    let hasOverride = false;
    for (const select of settings.querySelectorAll('select')) {
      const changed = select.value !== select.dataset.saved;
      select.closest('label').classList.toggle('is-changed', changed);
      if (select.value) hasOverride = true;
      if (changed) overrides[select.name] = select.value === '' ? null : select.value === 'true';
    }
    const count = Object.keys(overrides).length;
    defaults.disabled = !hasOverride;
    save.disabled = !count;
    status.textContent = count ? `有 ${count} 项更改待保存` : '';
    return overrides;
  }

  /** 保存失败时保留草稿，读取失败时允许再次点击面板重试。 */
  async function sync(overrides) {
    if (form.inert) return;
    form.inert = true;
    status.textContent = overrides ? '正在保存…' : '正在读取入口设置…';
    try {
      const result = await managerRequest(PORTAL_ACCESS_ENDPOINT, overrides ? {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ overrides }),
      } : {});
      render(result.groups);
      loaded = true;
      changes();
      if (overrides) status.textContent = '已保存，刷新首页即可查看。';
      if (!result.groups.length) status.textContent = '暂无可设置的入口。';
    } catch (error) {
      status.textContent = loaded ? error.message : error.message + ' 请再次点击「首页入口」重试。';
    } finally {
      form.inert = false;
    }
  }

  settings.addEventListener('change', changes);
  defaults.addEventListener('click', () => {
    for (const select of settings.querySelectorAll('select')) select.value = '';
    changes();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!save.disabled) void sync(changes());
  });
  tab.addEventListener('click', () => { if (!loaded) void sync(); });
  if (location.hash === '#portal-panel') tab.click();
}
