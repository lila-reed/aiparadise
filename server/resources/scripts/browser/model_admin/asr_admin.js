import { MODEL_ADMIN, ASR_MODELS, ASR_REGIONS } from '../../common/model_admin_protocol.js';
import { action, request, row } from './model_admin.js';

const get = id => document.getElementById('asr-' + id);
const REGIONS = { 'cn-beijing': '北京', 'ap-southeast-1': '新加坡' };

/** 登记百炼短语音识别连接，编辑时无需重新输入可用密钥。 */
export function bindASRAdmin() {
  const path = '/' + MODEL_ADMIN.asr;
  const form = get('settings');
  const list = get('list');
  const key = get('key');
  const message = get('message');
  let editing;
  get('model').replaceChildren(...ASR_MODELS.map(id => new Option(id, id)));
  get('region').replaceChildren(...ASR_REGIONS.map(id => new Option(REGIONS[id], id)));

  function edit(entry) {
    editing = entry;
    get('title').textContent = entry ? '编辑连接 #' + entry.id : '添加连接';
    get('submit').textContent = entry ? '保存更改' : '添加连接';
    get('cancel').hidden = !entry;
    get('name').value = entry?.name ?? '';
    get('model').value = entry?.model ?? ASR_MODELS[0];
    get('region').value = entry?.region ?? ASR_REGIONS[0];
    get('workspace').value = entry?.workspaceId ?? '';
    key.value = '';
    key.required = !entry?.available;
    key.placeholder = key.required ? '请输入 API Key' : '留空保留原密钥';
    if (entry) get('name').focus();
  }

  async function update(url, method, body) {
    if (form.inert) return;
    form.inert = list.inert = true;
    message.textContent = '正在处理…';
    try {
      const { entries } = await request(url, method, body);
      list.replaceChildren(...entries.map(entry => {
        const item = row(`${entry.name} · ${entry.model} #${entry.id}`,
          [REGIONS[entry.region], entry.workspaceId, entry.available ? '已保存密钥' : '密钥不可用'].join(' · '));
        item.append(action('编辑', () => edit(entry)), action('删除', () => {
          if (confirm(`删除「${entry.name}」？正在使用此连接的对局将无法继续识别语音。`)) {
            void update(path + '/' + entry.id, 'DELETE');
          }
        }));
        return item;
      }));
      if (!entries.length) list.textContent = '尚未添加识别连接。';
      if (method !== 'DELETE' || url === path + '/' + editing?.id) edit();
      message.textContent = method === 'DELETE' ? '连接已删除。' : method ? '连接已保存。' : '';
    } catch (error) {
      message.textContent = error.message;
    } finally {
      form.inert = list.inert = false;
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const data = {
      name: get('name').value.trim(), model: get('model').value,
      region: get('region').value, workspaceId: get('workspace').value.trim(),
    };
    if (key.value.trim()) data.apiKey = key.value.trim();
    void update(editing ? path + '/' + editing.id : path, editing ? 'PUT' : 'POST', data);
  });
  get('cancel').addEventListener('click', () => edit());
  void update(path);
}
