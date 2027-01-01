import { MODEL_ADMIN } from '../../common/model_admin_protocol.js';
import { managerRequest } from '../auth/manager_request.js';
import { showModelDirectory } from './model_directory.js';
import { copyDisplayedText } from './clipboard.js';

const { root, keys, users, devices, subscriptions, superGrok } = MODEL_ADMIN;
const POLL_MS = 2000;
const FILTER_THRESHOLD = 25;
const CHOICE_PAGE_SIZE = 100;
const AMOUNT = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 });
const RESET_TIME = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
const get = id => document.getElementById(id);
const isGrok = item => item?.kind === superGrok;
const subscriptionName = item => isGrok(item) ? 'SuperGrok 订阅 · ' : item?.subscription ? 'Codex 订阅 · ' : '';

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

/** 时间按浏览器所在时区显示，金额与套餐窗口各自保留原单位。 */
function balanceLine({ label, remaining, unit, resetsAt }) {
  const quota = unit === '%';
  const reset = resetsAt ? ' · ' + RESET_TIME.format(resetsAt) + ' 重置（本地时间）' : quota ? ' · 未提供重置时间' : '';
  return label + (quota ? ' 剩余 ' : ' ') + AMOUNT.format(remaining) + (quota ? '%' : ' ' + unit) + reset;
}

/** 控制台入口不携带账户信息，直接查询只提交连接标识。 */
function addBalance(item, account, keyId) {
  if (!account?.available) return;
  const kind = account.subscription ? 'quota' : account.balance?.kind;
  if (!kind) return;
  if (kind === 'dashboard') {
    const link = document.createElement('a');
    link.className = 'user-action-button balance-action';
    link.href = account.balance.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = '打开控制台 ↗';
    item.append(link);
    return;
  }
  const result = document.createElement('small');
  result.className = 'balance-result';
  result.setAttribute('role', 'status');
  const title = kind === 'quota' ? '查询额度' : '查询余额';
  const button = action(title, async () => {
    button.disabled = true;
    button.textContent = '查询中…';
    result.classList.remove('probe-failed');
    result.textContent = '';
    try {
      const { items, at } = await request('/' + MODEL_ADMIN.balance, 'POST', { provider: account.id, keyId });
      result.textContent = items.map(balanceLine).join('\n') + '\n查询于 ' + new Date(at).toLocaleString();
    } catch (error) {
      result.classList.add('probe-failed');
      result.textContent = error.message;
    } finally {
      button.disabled = false;
      button.textContent = title;
    }
  });
  button.classList.add('balance-action');
  item.append(button, result);
}

/** 后台服务商连接、只写密钥与设备授权。 */
export function bindModelAdmin() {
  const provider = get('key-provider');
  const message = get('model-message');
  const deviceForm = get('device-form');
  const grokForm = get('grok-form');
  const grokList = get('grok-list');
  const progress = get('device-progress');
  const code = get('device-code');
  const copyStatus = get('device-copy-status');
  let activeForm;
  let activeTask;
  let timer;
  let latestQuery;

  get('device-copy').addEventListener('click', () => {
    if (activeTask) void copyDisplayedText(code, copyStatus, '已复制');
  });

  /** 先清除验证码，再显示授权结果。 */
  function finish(text) {
    clearTimeout(timer);
    activeForm?.after(message);
    activeTask = undefined;
    activeForm = undefined;
    progress.hidden = true;
    code.textContent = copyStatus.textContent = '';
    get('device-url').removeAttribute('href');
    get('device-instructions').hidden = true;
    deviceForm.inert = grokForm.inert = grokList.inert = false;
    message.textContent = text;
  }

  /** 仅通过不可逆编号删除，页面不持有任何已存储的密钥。 */
  async function remove(path, question, grok = false) {
    if (!window.confirm(question)) return;
    const form = grok ? grokForm : path.startsWith('/' + keys + '/') ? get('key-form') : deviceForm;
    form.after(message);
    try {
      const result = await request(path, 'DELETE');
      message.textContent = result.deleted === false ? '记录已移除，列表已刷新。'
        : result.loggedOut !== false ? '已删除'
        : grok ? '本站凭据已删除，但未能确认 xAI 已撤销授权，请检查 xAI 账户设置。'
        : '已移除连接，但服务器未能退出专属 CLI 登录，请检查登录目录。';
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
    const account = data.providers.find(p => p.id === provider);
    name.value = last?.model ?? account?.defaultModel ?? '';
    const detail = document.createElement('small');
    item.querySelector('span').append(detail);
    const show = result => {
      detail.textContent = result ? new Date(result.at).toLocaleString()+' · '+result.model+' · '+result.message : '尚未测试';
      detail.className = result && !result.ok ? 'probe-failed' : '';
    };
    show(last);
    const button = action('测试连接', async ()=>{
      item.closest('.connection-card').querySelector('form').after(message);
      if (!name.value.trim()) { name.focus(); message.textContent='请填写模型名'; return; }
      button.disabled = name.disabled = true;
      button.textContent='测试中…';
      try {
        const result = await request('/probe','POST',{provider,keyId,model:name.value.trim()});
        show(result);
        if (!result.ok && isGrok(account)) await refresh();
        message.textContent='';
      } catch(error) { message.textContent=error.message; }
      finally { button.disabled=name.disabled=false; button.textContent='测试连接'; }
    });
    button.classList.add('probe-button');
    item.append(name,button);
    if (account?.available) {
      const errorText = document.createElement('small');
      errorText.className = 'probe-failed';
      errorText.setAttribute('role', 'status');
      item.querySelector('span').append(errorText);
      const browse = action('查询模型', async () => {
        latestQuery = browse;
        browse.disabled = true;
        browse.textContent = '查询中…';
        errorText.textContent = '';
        try {
          const { models } = await request('/' + MODEL_ADMIN.modelList, 'POST', { provider, keyId });
          if (latestQuery !== browse || !browse.isConnected || get('models-panel').hidden) return;
          const title = subscriptionName(account) + account.name + (keyId ? ' · #' + keyId : '');
          showModelDirectory(title, models, name);
        } catch (error) {
          errorText.textContent = error.message;
        } finally {
          browse.disabled = false;
          browse.textContent = '查询模型';
        }
      });
      browse.classList.add('directory-action');
      item.append(browse);
    }
    addBalance(item, account, keyId);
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
      grokList.replaceChildren(...data.providers.filter(isGrok).map(account => {
        const item = row(account.name, account.available ? '已授权 · SuperGrok 订阅额度' : '授权已失效');
        if (account.available) addProbe(item, data, account.id);
        else item.append(action('重新授权', () => {
          if (window.confirm('重新授权“' + account.name + '”会保留现有 AI 用户绑定。请确认登录正确的 xAI 账号。')) {
            void startLogin(grokForm, { provider: superGrok, reconnect: account.id });
          }
        }));
        item.append(action('删除', () => remove('/' + subscriptions + '/' + account.id,
          '移除 SuperGrok 连接“' + account.name + '”和关联的 AI 用户模型记录，并撤销本次授权？排在它后面的 API Key 可能重新生效。此操作不会取消订阅。', true)));
        return item;
      }));
      if (!grokList.children.length) grokList.textContent = '尚未连接 SuperGrok。';
      const accounts = get('subscription-list');
      const codex = data.providers.filter(item => item.subscription && !isGrok(item));
      deviceForm.hidden = codex.some(item => item.available);
      accounts.replaceChildren(...codex.map(account => {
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
        activeForm.reset();
        finish('登录成功。可测试连接，或在 AI 用户资料中配置模型。');
        await refresh();
        return;
      }
      if (result.state === 'failed') return finish(result.message || '登录失败或已过期，请检查设备授权设置并重试。');
      if (result.state === 'waiting') {
        const grok = activeForm === grokForm;
        get('device-state').textContent = grok
          ? '等待 xAI 授权，验证码有效至 ' + new Date(result.expiresAt).toLocaleTimeString() : '等待完成 ChatGPT 设备授权';
        get('device-url').textContent = grok ? '前往 xAI 授权 ↗' : '前往 OpenAI 授权 ↗';
        get('device-url').href = result.url;
        // 轮询同一验证码时保留手动选区和复制反馈。
        if (code.textContent !== result.code) {
          code.textContent = result.code;
          copyStatus.textContent = '';
        }
        get('device-instructions').hidden = false;
      }
      timer = setTimeout(() => poll(task), POLL_MS);
    } catch (error) { if (activeTask === task) finish(error.message); }
  }

  document.querySelector('[data-panel="models-panel"]').addEventListener('click', refresh);
  get('key-form').addEventListener('submit', async event => {
    event.preventDefault();
    event.currentTarget.after(message);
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
  /** 两种订阅使用各自的授权服务，页面一次仅展示一个设备码。 */
  async function startLogin(form, body) {
    if (activeForm) return;
    activeForm = form;
    deviceForm.inert = grokForm.inert = grokList.inert = true;
    message.textContent = '';
    form.after(progress, message);
    get('device-state').textContent = form === grokForm ? '正在获取 xAI 设备码…' : '正在启动服务器上的 Codex…';
    progress.hidden = false;
    get('device-cancel').disabled = true;
    try {
      const { task } = await request('/' + devices, 'POST', body);
      activeTask = task;
      get('device-cancel').disabled = false;
      await poll(task);
    } catch (error) { finish(error.message); }
  }
  deviceForm.addEventListener('submit', event => {
    event.preventDefault();
    void startLogin(deviceForm, { name: get('subscription-name').value });
  });
  grokForm.addEventListener('submit', event => {
    event.preventDefault();
    void startLogin(grokForm, { provider: superGrok, name: get('grok-name').value });
  });
  get('device-cancel').addEventListener('click', async () => {
    const task = activeTask;
    if (!task) return;
    clearTimeout(timer);
    activeTask = undefined;
    get('device-cancel').disabled = true;
    try {
      await request('/' + devices + '/' + task, 'DELETE');
      finish('已取消登录');
    } catch (error) {
      finish('未能确认取消，请检查连接列表。' + error.message);
      await refresh();
    }
  });
}

/** 查询和探测只使用正在编辑的连接。切换密钥时保留手填模型，丢弃旧连接的目录和结果。 */
function bindRouteTools(providers, field, model) {
  const key = get('route-key');
  const tools = get('route-actions');
  const choices = get('route-choices');
  const choice = get('route-choice');
  const filter = get('route-filter');
  const previous = get('route-prev');
  const next = get('route-next');
  const status = get('route-query-status');
  const probe = get('route-probe');
  const result = get('route-probe-result');
  let connection;
  let names = [];
  let page = 0;

  /** 对全部名称搜索，限制原生下拉框中的节点数量。翻页不影响已填写的模型。 */
  function renderChoices(index = 0) {
    const term = filter.value.trim().toLowerCase();
    const matches = term ? names.filter(name => name.toLowerCase().includes(term)) : names;
    const pages = Math.ceil(matches.length / CHOICE_PAGE_SIZE);
    page = index;
    const start = page * CHOICE_PAGE_SIZE;
    const visible = matches.slice(start, start + CHOICE_PAGE_SIZE);
    const hint = matches.length ? '选择模型（共 ' + matches.length + ' 个）' : '未找到匹配模型';
    choice.replaceChildren(new Option(hint, ''), ...visible.map(name => new Option(name, name)));
    choice.disabled = !matches.length;
    if (visible.includes(model.value)) choice.value = model.value;
    get('route-pages').hidden = pages <= 1;
    get('route-page').textContent = '第 ' + (page + 1) + ' / ' + pages + ' 页';
    previous.disabled = page === 0;
    next.disabled = page + 1 >= pages;
  }
  previous.addEventListener('click', () => renderChoices(page - 1));
  next.addEventListener('click', () => renderChoices(page + 1));
  filter.addEventListener('input', () => renderChoices());
  filter.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      choice.focus();
    }
  });
  choice.addEventListener('change', () => {
    if (!choice.value) return;
    model.value = choice.value;
    result.textContent = '';
  });
  model.addEventListener('input', () => {
    choice.value = model.value;
    if (choice.selectedIndex < 0) choice.value = '';
    result.textContent = '';
  });

  function resetConnection() {
    const account = providers.find(item => item.id === field.value);
    const keyId = key.value ? Number(key.value) : undefined;
    const current = connection = { provider: field.value, keyId };
    const available = account?.available && (account.subscription || keyId !== undefined);
    names = [];
    filter.value = result.textContent = status.textContent = '';
    choice.replaceChildren();
    choices.hidden = true;
    probe.disabled = !available;
    probe.textContent = '测试连接';
    const browse = action('查询模型', async () => {
      browse.disabled = true;
      browse.textContent = '查询中…';
      status.textContent = '';
      try {
        const { models } = await request('/' + MODEL_ADMIN.modelList, 'POST', current);
        if (connection !== current) return;
        names = models;
        filter.value = '';
        filter.hidden = names.length <= FILTER_THRESHOLD;
        choices.hidden = !names.length;
        renderChoices();
        if (!names.length) status.textContent = '此连接未返回可用模型，仍可手动填写。';
        else (filter.hidden ? choice : filter).focus();
      } catch (error) {
        if (connection === current) status.textContent = error.message;
      } finally {
        browse.disabled = false;
        browse.textContent = '查询模型';
      }
    }, !available);
    browse.classList.add('directory-action');
    tools.replaceChildren(browse);
    if (available) addBalance(tools, account, keyId);
    else status.textContent = '请先在管理页连接服务商，仍可手动填写模型名。';
  }

  probe.addEventListener('click', async () => {
    const current = connection;
    const name = model.value.trim();
    if (!name) { model.focus(); result.textContent = '请先填写或选择模型。'; return; }
    probe.disabled = true;
    probe.textContent = '测试中…';
    result.textContent = '';
    const show = (text, failed) => {
      if (connection !== current || model.value.trim() !== name) return;
      result.classList.toggle('probe-failed', failed);
      result.textContent = name + ' · ' + text;
    };
    try {
      const response = await request('/probe', 'POST', { ...current, model: name });
      show(response.message, !response.ok);
    } catch (error) { show(error.message, true); }
    finally {
      if (connection === current) {
        probe.disabled = false;
        probe.textContent = '测试连接';
      }
    }
  });

  function resetProvider() {
    const account = providers.find(item => item.id === field.value);
    const ids = account?.keyIds ?? [];
    key.replaceChildren(...ids.map(id => new Option('API Key #' + id, String(id))));
    get('route-key-field').hidden = ids.length < 2;
    model.value = account?.defaultModel ?? '';
    resetConnection();
  }
  key.addEventListener('change', resetConnection);
  field.addEventListener('change', resetProvider);
  resetProvider();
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
    if (isGrok(item)) return item.available ? '（已授权）' : '（请重新授权）';
    if (item?.subscription) return item.available ? '（已登录 · 仅 Codex SDK）' : '（未登录或登录失效）';
    return item?.available ? '' : '（未连接）';
  }
  field.replaceChildren(...providers.map(item => {
    const option = new Option(subscriptionName(item) + item.name + status(item), item.id);
    option.disabled = item.subscription && !item.available;
    return option;
  }));
  const first = providers.find(item => item.available) ?? providers.find(item => !item.subscription);
  field.value = first?.id ?? '';
  form.querySelector('button[type="submit"]').disabled = !first;
  bindRouteTools(providers, field, model);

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
    let subscriptionOnly = false;
    list.replaceChildren(...routes.map((route, index) => {
      const provider = providers.find(item => item.id === route.provider);
      if (isGrok(provider)) subscriptionOnly = true;
      const name = subscriptionName(provider) + (provider?.name ?? route.provider);
      const note = subscriptionOnly && !provider?.subscription ? '（排在 SuperGrok 后，已跳过）' : status(provider);
      const item = row((index + 1) + '. ' + name, route.model + note);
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
