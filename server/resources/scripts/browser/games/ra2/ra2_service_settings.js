import { AGENT_LAB_API as API } from '../../../common/agent_lab_protocol.js';
import { isAdministrator } from '../../../common/portal.js';
import { node, element } from './ra2_ui.js';

const endpoint = API.root + '/' + API.ra2Service;
let revision = 0;

async function settings(address) {
  const response = await fetch(endpoint, address === undefined ? { cache: 'no-store' } : {
    method: 'POST', redirect: 'error', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || '无法读取红警服务配置');
  return data;
}

/** 仅管理员可以保存服务器本机地址。普通用户仍能重新检测和查看历史。 */
export async function bindRa2ServiceSettings(user, recheck) {
  const host = element('ra2-service-settings'), token = ++revision;
  host.replaceChildren();
  host.hidden = !isAdministrator(user);
  if (host.hidden) return;
  const form = node('form', 'service-settings');
  const label = node('label', '', '对战服务器地址');
  const input = node('input');
  input.type = 'text';
  input.placeholder = '留空自动检测本机 3021 端口';
  input.maxLength = 256;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', '对战服务器地址');
  label.append(input);
  const save = node('button', 'secondary', '保存并检测');
  save.type = 'submit';
  const note = node('p', 'hint', '仅允许本机 localhost 或 127.0.0.1；留空恢复自动检测。');
  const status = node('p', 'hint');
  status.setAttribute('role', 'status');
  form.append(label, save, note, status);
  host.append(form);
  input.disabled = save.disabled = true;
  try {
    const result = await settings();
    if (token !== revision) return;
    input.value = result.address || '';
    status.textContent = result.packageRoot ? '配套 npm 包已找到。' : '未找到配套 npm 包，请先安装。';
  } catch (error) {
    if (token !== revision) return;
    status.textContent = error.message;
  } finally { if (token === revision) input.disabled = save.disabled = false; }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (token !== revision) return;
    input.disabled = save.disabled = true;
    try {
      const result = await settings(input.value.trim());
      if (token !== revision) return;
      input.value = result.address || '';
      status.textContent = '地址已保存，正在重新检测。';
      await recheck();
    } catch (error) { if (token === revision) status.textContent = error.message; }
    finally { if (token === revision) input.disabled = save.disabled = false; }
  });
}
