import { MODEL_ADMIN, VOICE_DESIGN } from '../../common/model_admin_protocol.js';
import { action, request, row } from './model_admin.js';
import { queryCloudVoices, voiceDetail } from './speech_voices.js';

const get = id => document.getElementById(id);

/** 每次打开只读取所选密钥的本地列表，按需查询云端。 */
export function bindVoiceManager() {
  const dialog = get('voice-manager');
  const content = get('voice-manager-content');
  const message = get('voice-manager-message');
  const local = get('saved-voices');
  const cloud = get('cloud-voices');
  const pager = get('cloud-pager');
  const editor = get('voice-name-form');
  const name = get('voice-name');
  name.maxLength = VOICE_DESIGN.nameMax;
  let session, editing;

  /** 允许在查询时关闭弹窗，丢弃上次打开时尚未返回的结果。 */
  async function run(progress, task, done) {
    if (content.inert) return;
    const current = session;
    content.inert = true;
    message.textContent = progress;
    try {
      const result = await task();
      if (session === current && dialog.open) message.textContent = done(result);
    } catch (error) {
      if (session === current && dialog.open) message.textContent = error.message;
    } finally {
      if (session === current) content.inert = false;
    }
  }

  /** 云端保存和本地改名共用当前行内的表单。 */
  function edit(item, voice) {
    editing = voice;
    editor.hidden = !voice;
    name.value = voice?.name ?? '';
    if (!voice) return;
    item.append(editor);
    message.textContent = '';
    name.select();
  }

  /** 根据当前密钥的本地记录标注已保存项，保留云端分页位置。 */
  function renderCloud() {
    const { page, index, saved } = session;
    if (!page) return;
    cloud.replaceChildren(...page.voices.map(voice => {
      const existing = saved.get(voice.voiceId);
      const item = row(voice.voiceId, voiceDetail(voice));
      if (existing) {
        const label = document.createElement('strong');
        label.textContent = '已保存 · ' + existing.name;
        item.append(label);
      } else if (voice.saveToken) {
        item.append(action('保存到本地', () => edit(item, { id: voice.voiceId, saveToken: voice.saveToken })));
      }
      return item;
    }));
    if (!page.voices.length) cloud.textContent = '本页没有适用于当前模型的音色。';
    pager.hidden = !index && !page.hasMore;
    get('cloud-page').textContent = '第 ' + (index + 1) + ' 页';
    get('cloud-back').disabled = !index;
    get('cloud-next').disabled = !page.hasMore;
  }

  /** 仅显示服务器确认保存的名称，内置音色无需管理。 */
  function renderSaved({ voices }) {
    edit();
    const saved = voices.filter(voice => voice.saved);
    session.saved = new Map(saved.map(voice => [voice.id, voice]));
    get('saved-count').textContent = '（' + saved.length + '）';
    local.replaceChildren(...saved.map(voice => {
      const item = row(voice.name, voice.id);
      item.append(action('改名', () => edit(item, voice)), action('移除', () => {
        if (window.confirm('从本地列表移除「' + voice.name + '」？云端音色将保留。')) save(voice, null);
      }));
      return item;
    }));
    if (!saved.length) local.textContent = '此密钥尚未保存音色。';
    renderCloud();
  }

  /** 保存单个音色，避免覆盖其他管理员对列表的并发修改。 */
  function save(voice, value) {
    const body = { voiceId: voice.id, name: value, saveToken: voice.saveToken };
    return run('正在更新本地音色…', () => request(session.path, 'PUT', body), data => {
      renderSaved(data);
      return value === null ? '已从本地列表移除。' : '已保存「' + value + '」。';
    });
  }

  function query(index) {
    return run('正在查询云端音色…', () => queryCloudVoices(session.id, index), page => {
      edit();
      session.page = page;
      session.index = index;
      renderCloud();
      content.scrollTop = 0;
      return '';
    });
  }

  get('cloud-query').addEventListener('click', () => query(0));
  get('cloud-back').addEventListener('click', () => query(session.index - 1));
  get('cloud-next').addEventListener('click', () => query(session.index + 1));
  get('voice-name-cancel').addEventListener('click', () => edit());
  editor.addEventListener('submit', event => {
    event.preventDefault();
    if (!name.value.trim()) {
      message.textContent = '请填写自定义名称。';
      name.focus();
      return;
    }
    void save(editing, name.value.trim());
  });

  return entry => {
    session = { id: entry.id, path: '/' + MODEL_ADMIN.speechVoices + '/' + entry.id, saved: new Map() };
    edit();
    content.inert = false;
    get('voice-manager-entry').textContent = entry.name + ' · 千问 #' + entry.id;
    get('saved-count').textContent = '';
    local.replaceChildren();
    cloud.replaceChildren();
    pager.hidden = true;
    dialog.showModal();
    content.scrollTop = 0;
    void run('正在读取本地音色…', () => request(session.path), data => {
      renderSaved(data);
      return '';
    });
  };
}
