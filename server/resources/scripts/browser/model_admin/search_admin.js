import { MODEL_ADMIN } from '../../common/model_admin_protocol.js';
import { managerRequest } from '../auth/manager_request.js';

const endpoint = MODEL_ADMIN.root + '/search';
const field = name => document.getElementById('search-' + name);
const numbers = ['count','maxCalls','codexCount'];
const choices = ['provider','engine','recency','domain','codexContextSize'];
const switches = ['cached','intent'];

/** 密钥只写，连通性测试仅使用已保存的配置。 */
export function bindSearchAdmin() {
  const form = field('settings');
  const list = field('list');
  const status = field('status');
  const key = field('key');
  const account = field('account');
  const provider = field('provider');
  let accounts = [];
  let editing;
  let data;
  let probes = [];

  /** 写请求只发送本次变更的条目。 */
  function request(path, method = 'GET', body) {
    return managerRequest(endpoint + path, {
      method, headers: body && { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    });
  }

  /** 操作期间阻止重复提交，保留保存失败的表单。 */
  async function run(task) {
    if (list.inert) return;
    list.inert = form.inert = field('add').disabled = true;
    status.textContent = '';
    try { await task(); }
    catch (error) { status.textContent = error.message; }
    finally { list.inert = form.inert = false; field('add').disabled = !data; }
  }

  /** 按引擎能力限制参数，保持不适用字段上次的有效值。 */
  function display() {
    const provider = field('provider').value;
    const engine = field('engine').value;
    const glm = provider === 'glm';
    const quark = engine === 'search_pro_quark';
    const sogou = engine === 'search_pro_sogou';
    const combined = !!field('domain').value.trim() && field('recency').value !== 'noLimit';
    field('codex').hidden = provider !== 'codex';
    field('glm').hidden = !glm;
    for (const section of ['glm', 'codex']) {
      for (const input of field(section).querySelectorAll('input, select')) input.disabled = section !== provider;
    }
    field('domain').disabled = !glm || quark;
    const count = field('count');
    count.disabled = !glm || quark || combined;
    count.step = count.min = sogou ? '10' : '1';
    field('rules').textContent = quark ? '夸克不支持指定条数和域名。' : combined ?
      '同时限定域名和时间时，由搜索引擎决定结果数量。' : sogou ? '搜狗支持 10、20、30、40 或 50 条。' : '';
    key.required = glm && !editing?.settings.hasKey;
    field('key-status').textContent = editing?.settings.hasKey ? '已保存独立密钥，留空保留，填写新值可替换。' : '请填写此连接的 API Key。';
    key.placeholder = editing?.settings.hasKey ? '留空保留已有密钥' : '输入 API Key';
  }

  /** 编辑只回填非敏感参数，服务类别在创建后固定。 */
  function open(entry) {
    form.reset();
    editing = entry;
    provider.disabled = !!entry;
    if (entry) {
      field('name').value = entry.name;
      for (const name of [...numbers, ...choices]) field(name).value = entry.settings[name];
      for (const name of switches) field(name).checked = entry.settings[name];
    }
    field('title').textContent = entry ? '编辑搜索连接' : '添加搜索连接';
    form.hidden = false;
    display();
    (entry ? field('name') : provider).focus();
    form.scrollIntoView({ block: 'nearest' });
  }

  /** 关闭时丢弃尚未保存的密钥。 */
  function close() {
    editing = undefined;
    form.reset();
    key.value = '';
    form.hidden = true;
  }

  /** 按条目测试，保留当前启用项。 */
  async function probe(entry) {
    const body = { entryId: entry.id, provider: entry.settings.provider };
    if (body.provider === 'codex') {
      body.accountId = account.value.slice('codex:'.length);
      body.model = field('model').value.trim();
      if (!body.accountId || !body.model) throw new Error('请先选择已登录的测试订阅并填写模型名。');
    }
    status.textContent = '正在测试「' + entry.name + '」…';
    const result = await request('/probe', 'POST', body);
    probes = [result, ...probes.filter(row => row.entryId !== entry.id)];
    status.textContent = result.message;
    render(data);
  }

  /** 用文本节点呈现名称和每条连接的测试记录。 */
  function render(next) {
    data = next;
    const active = data.entries.find(entry => entry.id === data.activeId);
    field('current').textContent = active ? '当前启用 · ' + active.name : '网络搜索已关闭';
    field('test-fields').hidden = !data.entries.some(entry => entry.settings.provider === 'codex');
    list.replaceChildren();
    for (const entry of data.entries) {
      const { id, name, settings } = entry;
      const selected = id === data.activeId;
      const row = document.createElement('li');
      row.classList.toggle('is-active', selected);
      const info = document.createElement('span');
      const title = document.createElement('strong');
      title.textContent = name;
      const details = document.createElement('small');
      const glm = settings.provider === 'glm';
      const engine = Array.from(field('engine').options).find(option => option.value === settings.engine);
      const count = settings.engine === 'search_pro_quark' || (settings.domain && settings.recency !== 'noLimit')
        ? '自动条数' : settings.count + ' 条';
      const summary = glm ? ['GLM', engine.text, count, settings.hasKey ? '已配置密钥' : '缺少密钥']
        : ['Codex', settings.cached ? '缓存' : '实时', settings.codexCount + ' 条', settings.codexContextSize];
      details.textContent = [...summary, '每轮最多 ' + settings.maxCalls + ' 次'].join(' · ');
      const last = document.createElement('small');
      const result = probes.find(item => (item.entryId ?? item.provider) === id);
      last.textContent = result ? new Date(result.at).toLocaleString() + ' · ' + result.message : '尚未测试';
      last.classList.toggle('probe-failed', !!result && !result.ok);
      info.append(title, details, last);
      row.append(info);
      /** 列表动作只操作该行编号。 */
      function action(label, task, disabled = false) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'user-action-button';
        button.textContent = label;
        button.disabled = disabled;
        button.onclick = () => run(task);
        row.append(button);
      }
      action(selected ? '停用' : '启用', async () => {
        render(await request('/activate', 'POST', { id: selected ? null : id }));
      }, !selected && glm && !settings.hasKey);
      action('测试连接', () => probe(entry), glm && !settings.hasKey);
      action('编辑', () => open(entry));
      action('删除', async () => {
        if (!window.confirm('删除「' + name + '」及其配置？' + (selected ? '删除后将关闭网络搜索。' : ''))) return;
        render(await request('/entries/' + id, 'DELETE'));
        if (editing?.id === id) close();
      });
      list.append(row);
    }
    if (!data.entries.length) list.textContent = '还没有搜索连接。';
  }

  field('add').onclick = () => open();
  field('cancel').onclick = close;
  provider.onchange = () => { key.value = ''; display(); };
  field('engine').onchange = () => {
    const count = field('count');
    if (field('engine').value === 'search_pro_sogou' && count.valueAsNumber % 10) count.value = '10';
    display();
  };
  form.oninput = display;
  form.onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const settings = { provider: provider.value, maxCalls: field('maxCalls').valueAsNumber, cached: true, count: 5 };
      if (provider.value === 'glm') {
        for (const name of ['engine', 'domain', 'recency']) settings[name] = field(name).value.trim();
        settings.intent = field('intent').checked;
        settings.count = field('count').disabled ? (settings.engine === 'search_pro_sogou' ? 10 : 5) : field('count').valueAsNumber;
        if (key.value.trim()) settings.apiKey = key.value.trim();
      } else {
        settings.cached = field('cached').checked;
        settings.codexCount = field('codexCount').valueAsNumber;
        settings.codexContextSize = field('codexContextSize').value;
      }
      const body = { name: field('name').value.trim(), settings };
      const path = editing ? '/entries/' + editing.id : '/entries';
      render(await request(path, editing ? 'PUT' : 'POST', body));
      status.textContent = editing ? '修改已保存。' : '连接已添加。点击「启用」可切换到此连接。';
      close();
    });
  };

  account.onchange=()=>{field('model').value=accounts.find(item=>item.id===account.value)?.defaultModel??'';};
  /** 登录状态在管理员进入搜索页时刷新。 */
  async function refreshAccounts(){
    try {
      const data=await managerRequest(MODEL_ADMIN.root);
      accounts=data.providers.filter(item=>item.subscription && item.available);
      account.replaceChildren(...accounts.map(item=>new Option(item.name,item.id)));
      if(!accounts.length) account.add(new Option('未登录订阅',''));
      account.onchange();

    } catch(error){status.textContent=error.message;}
  }
  document.querySelector('[data-panel="search-panel"]').addEventListener('click',refreshAccounts);
  run(async () => {
    const [entries, history] = await Promise.all([request('/entries'), request('/probe')]);
    probes = history.probes;
    render(entries);
  });
}
