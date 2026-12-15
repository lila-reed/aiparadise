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
  const save = document.getElementById('save-search');
  const status = field('status');
  const test = field('test');
  const key = field('key');
  const clear = field('clear');
  const account = field('account');
  let accounts = [];
  let saved;
  let probes = [];
  let busy = false;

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
    field('domain').disabled = quark;
    const count = field('count');
    count.disabled = quark || combined;
    count.step = count.min = sogou ? '10' : '1';
    field('rules').textContent = quark ? '夸克不支持指定条数和域名。' : combined ?
      '同时限定域名和时间时，由搜索引擎决定结果数量。' : sogou ? '搜狗支持 10、20、30、40 或 50 条。' : '';
    key.disabled = clear.checked;
    if (clear.checked || !glm) key.value = '';
    const previous = probes.find(row=>row.provider===provider);
    field('last').textContent = previous ? '上次测试 · '+new Date(previous.at).toLocaleString()+' · '+
      (previous.ok?'成功':'失败')+' · '+previous.message : '此服务尚未测试';
    field('last').className = previous && !previous.ok ? 'probe-failed' : 'model-help';
    test.hidden = field('last').hidden = provider==='off';
    test.disabled = busy || !saved || (glm ? !saved.hasKey : !account.value);
    save.disabled = busy || !saved;
  }
  /** 只展示服务端确认的数据，不回填密钥。 */
  function render(data) {
    saved = data;
    for (const name of [...numbers,...choices]) field(name).value=data[name];
    for (const name of switches) field(name).checked=data[name];
    field('key-status').textContent = data.hasKey ? '已配置密钥。输入新密钥可替换。' : '尚未配置密钥。';
    field('remove').hidden = !data.hasKey;
    clear.checked = false;
    key.value = '';
    display();
  }
  /** 检查当前显示的服务设置，测试模型与账号仅供测试。 */
  function options() {
    const body = {};
    for (const name of choices) body[name]=field(name).value.trim();
    for (const name of numbers) body[name]=field(name).valueAsNumber;
    for (const name of switches) body[name]=field(name).checked;
    if (body.provider==='glm' && clear.checked) body.clearKey=true;
    else if (body.provider==='glm' && key.value.trim()) body.apiKey=key.value.trim();
    return body;
  }
  account.onchange=()=>{field('model').value=accounts.find(item=>item.id===account.value)?.defaultModel??'';};
  field('engine').onchange=()=>{
    const count=field('count');
    if (field('engine').value==='search_pro_sogou' && count.valueAsNumber%10) count.value='10';
    display();
  };
  field('provider').onchange=()=>{clear.checked=false;display();};
  form.oninput=()=>{status.textContent='';display();};
  form.onchange=display;
  form.onsubmit=async event=>{
    event.preventDefault();
    if (save.disabled) return;
    form.inert=busy=true;
    status.textContent='正在保存…';
    try {
      const data=await managerRequest(endpoint,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(options())});
      render(data);
      status.textContent=data.provider==='glm'&&!data.hasKey?'已保存。配置密钥后才能使用 GLM。':'已保存搜索设置。';
    } catch(error){status.textContent=error.message;}
    finally {form.inert=busy=false;display();}
  };
  test.onclick=async()=>{
    if (busy || !saved) return;
    const input=options();
    const provider=input.provider;
    const fields=provider==='glm'?['engine','recency','domain','intent','count','apiKey','clearKey']:['cached','codexCount','codexContextSize'];
    if (fields.some(name=>input[name]!==saved[name])) {status.textContent='请先保存修改，再测试此服务。';return;}
    const body={provider};
    if(provider==='codex'){
      body.accountId=account.value.slice('codex:'.length);
      body.model=field('model').value.trim();
      if(!body.model){status.textContent='请填写测试模型名。';return;}
    }
    form.inert=busy=true;
    status.textContent='正在发起一次真实搜索…';
    try {
      const result=await managerRequest(endpoint+'/probe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      probes=[result,...probes.filter(item=>item.provider!==provider)];
      status.textContent='';
    } catch(error){status.textContent=error.message;}
    finally {form.inert=busy=false;display();}
  };
  /** 登录状态在管理员进入搜索页时刷新。 */
  async function refreshAccounts(){
    try {
      const data=await managerRequest(MODEL_ADMIN.root);
      accounts=data.providers.filter(item=>item.subscription && item.available);
      account.replaceChildren(...accounts.map(item=>new Option(item.name,item.id)));
      if(!accounts.length) account.add(new Option('未登录订阅',''));
      account.onchange();
      display();
    } catch(error){status.textContent=error.message;}
  }
  document.querySelector('[data-panel="search-panel"]').addEventListener('click',refreshAccounts);
  Promise.all([managerRequest(endpoint),managerRequest(endpoint+'/probe')]).then(([data,history])=>{
    probes=history.probes;
    render(data);
  }).catch(error=>{status.textContent=error.message;});
}
