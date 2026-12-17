import { MODEL_ADMIN } from '../../common/model_admin_protocol.js';
import { managerRequest } from '../auth/manager_request.js';

const { root, keys, users, devices, subscriptions } = MODEL_ADMIN;
const POLL_MS = 2000;
const get = id => document.getElementById(id);

/** 站内管理员请求，密钥只放入新增请求体。 */
export function request(path = '', method = 'GET', body) {
  return managerRequest(root + path, {
    method, headers: body && { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
}

/** 使用文本节点显示管理员填写的内容。 */
export function row(title, detail) {
  const item = document.createElement('li');
  const label = document.createElement('span');
  const description = document.createElement('small');
  description.textContent = detail;
  label.append(title, description);
  item.append(label);
  return item;
}

/** 创建列表项操作。 */
export function action(title, handler, disabled = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'user-action-button';
  button.textContent = title;
  button.disabled = disabled;
  button.addEventListener('click', handler);
  return button;
}

/** 后台服务商连接、只写密钥与设备授权。 */
export function bindModelAdmin() {
  const provider = get('key-provider');
  const message = get('model-message');
  const deviceForm = get('device-form');
  const progress = get('device-progress');
  let activeTask;
  let timer;

  /** 先清除验证码，再显示授权结果。 */
  function finish(text) {
    clearTimeout(timer);
    activeTask = undefined;
    progress.hidden = true;
    get('device-code').textContent = '';
    get('device-instructions').hidden = true;
    deviceForm.querySelector('button').disabled = false;
    message.textContent = text;
  }

  /** 仅通过不可逆编号删除，页面不持有任何已存储的密钥。 */
  async function remove(path, question) {
    if (!window.confirm(question)) return;
    try {
      const result = await request(path, 'DELETE');
      message.textContent = result.deleted === false ? '记录已移除，列表已刷新。'
        : result.loggedOut === false ? '已移除连接，但服务器未能退出专属 CLI 登录，请检查登录目录。' : '已删除';
      await refresh();
    } catch (error) {
      message.textContent = error.message;
      await refresh();
    }
  }

  /** 每条连接独立显示上次测试及本次目标模型。 */
  function addProbe(item, data, provider, keyId) {
    const last = data.probes?.find(row=>row.provider===provider && row.keyId===keyId);
    const name = document.createElement('input');
    name.placeholder = '填写模型名';
    name.setAttribute('aria-label','测试模型名');
    name.maxLength = 200;
    name.value = last?.model ?? data.providers.find(p=>p.id===provider)?.defaultModel ?? '';
    const detail = document.createElement('small');
    item.querySelector('span').append(detail);
    const show = result => {
      detail.textContent = result ? new Date(result.at).toLocaleString()+' · '+result.model+' · '+result.message : '尚未测试';
      detail.className = result && !result.ok ? 'probe-failed' : '';
    };
    show(last);
    const button = action('测试连接', async ()=>{
      if (!name.value.trim()) { name.focus(); message.textContent='请填写模型名'; return; }
      button.disabled = name.disabled = true;
      button.textContent='测试中…';
      try {
        show(await request('/probe','POST',{provider,keyId,model:name.value.trim()}));
        message.textContent='';
      } catch(error) { message.textContent=error.message; }
      finally { button.disabled=name.disabled=false; button.textContent='测试连接'; }
    });
    button.classList.add('probe-button');
    item.append(name,button);
  }

  /** 重新获取可公开的元数据。 */
  async function refresh() {
    try {
      const data = await request();
      const previous = provider.value;
      const api = data.providers.filter(item => !item.subscription);
      provider.replaceChildren(...api.map(item => new Option(item.name, item.id)));
      if (api.some(item => item.id === previous)) provider.value = previous;
      const list = get('key-list');
      list.replaceChildren(...data.keys.map(key => {
        const name = api.find(item => item.id === key.provider)?.name ?? key.provider;
        const item = row(name + ' · #' + key.id, '添加于 ' + key.createdAt + ' UTC');
        addProbe(item,data,key.provider,key.id);
        item.append(action('删除', () => remove('/' + keys + '/' + key.id, '确定删除 ' + name + ' 的密钥 #' + key.id + '？')));
        return item;
      }));
      if (!list.children.length) list.textContent = '还没有添加密钥。';
      const accounts = get('subscription-list');
      deviceForm.hidden = data.providers.some(item=>item.subscription && item.available);
      accounts.replaceChildren(...data.providers.filter(item => item.subscription).map(account => {
        const item = row(account.name, account.available ? '已登录 · 仅 Codex SDK' : '未登录或登录失效');
        addProbe(item,data,account.id);
        if (account.configured && account.available) {
          item.append(document.createTextNode('本机配置 · 在服务器管理'));
          return item;
        }
        if (account.configured && !data.supportsLocalSubscriptionRemoval) {
          item.append(document.createTextNode('当前服务未加载删除功能，请重启主站服务后刷新页面。'));
          return item;
        }
        const id = account.id.split(':')[1];
        item.append(action('删除', () => remove('/' + subscriptions + '/' + id,
          account.configured
            ? '删除失效的本机订阅“' + account.name + '”及关联的 AI 用户模型记录？本机配置会保留，重新登录后将再次显示。'
            : '退出此连接的 Codex 登录，并删除关联的 AI 用户模型记录？此操作不会取消付费订阅。')));
        return item;
      }));
      if (!accounts.children.length) accounts.textContent = '还没有添加订阅。';
    } catch (error) { message.textContent = error.message; }
  }

  /** 登录任务与发起管理员绑定，刷新页面不会泄露验证码。 */
  async function poll(task) {
    try {
      const result = await request('/' + devices + '/' + task);
      if (task !== activeTask) return;
      if (result.state === 'success') {
        finish('登录成功，已添加订阅。请在 AI 用户资料中配置模型。');
        deviceForm.reset();
        await refresh();
        return;
      }
      if (result.state === 'failed') return finish('登录失败或已过期，请检查设备授权设置并重试。');
      if (result.state === 'waiting') {
        get('device-state').textContent = '等待完成 ChatGPT 设备授权';
        get('device-url').href = result.url;
        get('device-code').textContent = result.code;
        get('device-instructions').hidden = false;
      }
      timer = setTimeout(() => poll(task), POLL_MS);
    } catch (error) { if (activeTask === task) finish(error.message); }
  }

  document.querySelector('[data-panel="models-panel"]').addEventListener('click', refresh);
  get('key-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button');
    const input = get('new-key');
    const apiKey = input.value.trim();
    input.value = '';
    button.disabled = true;
    try {
      await request('/' + keys, 'POST', { provider: provider.value, apiKey });
      message.textContent = '已添加密钥';
      await refresh();
    } catch (error) { message.textContent = error.message; }
    finally { button.disabled = false; }
  });
  deviceForm.addEventListener('submit', async event => {
    event.preventDefault();
    deviceForm.querySelector('button').disabled = true;
    message.textContent = '';
    get('device-state').textContent = '正在启动服务器上的 Codex…';
    progress.hidden = false;
    get('device-cancel').disabled = true;
    try {
      const { task } = await request('/' + devices, 'POST', { name: get('subscription-name').value });
      activeTask = task;
      get('device-cancel').disabled = false;
      await poll(task);
    } catch (error) { finish(error.message); }
  });
  get('device-cancel').addEventListener('click', async () => {
    const task = activeTask;
    if (!task) return;
    finish('已取消登录');
    try { await request('/' + devices + '/' + task, 'DELETE'); }
    catch (error) { message.textContent = error.message; }
  });
}

/** AI 用户专属模型列表。允许自定义模型名、调整次序、移除和清空。 */
export async function bindModelRoutes(userId) {
  const path = '/' + users + '/' + userId;
  let { providers, routes } = await request(path);
  const field = get('route-provider');
  const model = get('route-model');
  const form = get('route-form');
  const list = get('route-list');
  const message = get('route-message');
  get('model-routes').hidden = false;
  /** 订阅的可用状态由服务端逐账号检查，普通 API 沿用密钥状态。 */
  function status(item) {
    if (item?.subscription) return item.available ? '（已登录 · 仅 Codex SDK）' : '（未登录或登录失效）';
    return item?.available ? '' : '（未连接）';
  }
  field.replaceChildren(...providers.map(item => {
    const option = new Option((item.subscription ? 'Codex 订阅 · ' : '') + item.name + status(item), item.id);
    option.disabled = item.subscription && !item.available;
    return option;
  }));
  const first = providers.find(item => !item.subscription || item.available);
  field.value = first?.id ?? '';
  form.querySelector('button[type="submit"]').disabled = !first;
  const resetModel = () => { model.value = providers.find(item => item.id === field.value)?.defaultModel ?? ''; };
  field.addEventListener('change', resetModel);
  resetModel();

  /** 整表替换时阻止并发写入，只显示服务器确认的列表。 */
  async function save(next) {
    if (form.inert) return;
    form.inert = list.inert = true;
    message.textContent = '正在保存模型列表…';
    try {
      const result = await request(path, 'PUT', { routes: next });
      routes = result.routes;
      render();
      message.textContent = '模型列表已保存';
    } catch (error) {
      message.textContent = '模型列表保存失败，请重试。' + error.message;
    } finally {
      form.inert = list.inert = false;
    }
  }

  /** 移动或移除指定连接。 */
  function change(index, target) {
    const next = routes.slice();
    const [route] = next.splice(index, 1);
    if (target !== undefined) next.splice(target, 0, route);
    return save(next);
  }

  /** 显示当前顺序，边界上的移动按钮禁用。 */
  function render() {
    list.replaceChildren(...routes.map((route, index) => {
      const provider = providers.find(item => item.id === route.provider);
      const name = (provider?.subscription ? 'Codex 订阅 · ' : '') + (provider?.name ?? route.provider);
      const item = row((index + 1) + '. ' + name, route.model + status(provider));
      item.append(action('上移', () => change(index, index - 1), index === 0),
        action('下移', () => change(index, index + 1), index === routes.length - 1),
        action('移除', () => change(index)));
      return item;
    }));
    if (!routes.length) list.textContent = '尚未配置模型。';
  }
  render();
  form.addEventListener('submit', event => {
    event.preventDefault();
    const next = { provider: field.value, model: model.value.trim() };
    const provider = providers.find(item => item.id === next.provider);
    if (!provider || (provider.subscription && !provider.available)) {
      message.textContent = '请选择可用的连接';
      return;
    }
    if (!next.model) { message.textContent = '请输入模型名称'; return; }
    if (routes.some(item => item.provider === next.provider && item.model === next.model)) {
      message.textContent = '此连接已在列表中';
      return;
    }
    void save([...routes, next]);
  });
}
