import { MODEL_ADMIN, SPEECH_PROVIDERS as PROVIDERS } from '../../common/model_admin_protocol.js';
import { action, request, row } from './model_admin.js';
import { voiceOptions } from './speech_voices.js';
import { bindVoiceManager } from './voice_manager.js';

const get = id => document.getElementById(id);

/** 用编号区分重名连接，避免使用密钥片段作为提示。 */
function entryLabel(entry) {
  return `${entry.name} · ${PROVIDERS[entry.provider].name} #${entry.id}${entry.available ? '' : '（已失效）'}`;
}

/** 编辑连接时保留编号，所有引用该条目的角色一同使用新密钥。 */
export function bindSpeechAdmin() {
  const path = '/' + MODEL_ADMIN.speech;
  const form = get('speech-settings');
  const provider = get('speech-provider');
  const name = get('speech-name');
  const key = get('speech-key');
  const message = get('speech-message');
  const list = get('speech-list');
  const manageVoices = bindVoiceManager();
  let editing;

  function edit(entry) {
    editing = entry;
    get('speech-title').textContent = entry ? '编辑连接 #' + entry.id : '添加连接';
    get('speech-submit').textContent = entry ? '保存更改' : '添加连接';
    provider.disabled = !!entry;
    provider.value = entry?.provider ?? 'elevenlabs';
    name.value = entry?.name ?? '';
    key.value = '';
    key.required = !entry?.available;
    key.placeholder = key.required ? '请输入 API Key' : '留空保留原密钥';
    get('speech-cancel').hidden = !entry;
    if (entry) name.focus();
  }

  /** 仅使用服务端确认的条目刷新列表。 */
  async function update(url, method, body) {
    if (form.inert) return;
    form.inert = list.inert = true;
    message.textContent = '正在处理…';
    try {
      const { entries } = await request(url, method, body);
      list.replaceChildren(...entries.map(entry => {
        const item = row(entryLabel(entry), entry.available ? '已保存密钥' : '请编辑连接并重新填写密钥');
        if (entry.provider === 'qwen') {
          item.append(action('管理音色', () => manageVoices(entry), !entry.available));
        }
        item.append(action('编辑', () => edit(entry)), action('删除', () => {
          const warning = entry.provider === 'qwen' ? '此密钥的本地音色列表也会删除。' : '';
          if (window.confirm(`删除「${entry.name}」？${warning}使用此连接的默认语音将失效。`)) {
            void update(path + '/' + entry.id, 'DELETE');
          }
        }));
        return item;
      }));
      if (!entries.length) list.textContent = '尚未添加语音连接。';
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
    const data = { name: name.value.trim() };
    if (key.value.trim()) data.apiKey = key.value.trim();
    if (editing?.provider === 'qwen' && data.apiKey &&
        !window.confirm('更换 API Key 会清除原密钥的本地音色列表，云端音色不受影响。继续保存？')) return;
    if (editing) void update(path + '/' + editing.id, 'PUT', data);
    else void update(path, 'POST', { ...data, provider: provider.value });
  });
  get('speech-cancel').addEventListener('click', () => edit());
  void update(path);
}

/** 管理 AI Agent 的默认语音。失效的引用仅展示，不自动改绑到其它密钥。 */
export async function bindSpeechProfile(userId) {
  const path = '/' + MODEL_ADMIN.speechUsers + '/' + userId;
  const form = get('voice-form');
  const entry = get('voice-entry');
  const model = get('voice-model');
  const voice = get('voice-id');
  const list = get('voice-list');
  const speed = get('voice-speed');
  const param = get('voice-param');
  const audio = get('voice-audio');
  const message = get('voice-message');
  let entries, saved, provider;
  get('speech-profile').hidden = false;

  /** 保存、查询和试听串行执行，避免旧连接的响应覆盖当前输入。 */
  async function run(status, task) {
    if (form.inert) return;
    form.inert = true;
    message.textContent = status;
    try { message.textContent = await task(); }
    catch (error) { message.textContent = error.message; }
    finally { form.inert = false; }
  }

  function resetAudio() {
    audio.pause();
    audio.removeAttribute('src');
    audio.hidden = true;
  }

  /** 同类连接可沿用语速等参数，切换千问密钥时不沿用另一密钥的音色 ID。 */
  function selectEntry() {
    const selected = entries.find(item => item.available && item.id === Number(entry.value));
    get('voice-fields').hidden = !selected;
    list.hidden = true;
    list.replaceChildren();
    resetAudio();
    if (!selected) return;
    provider = PROVIDERS[selected.provider];
    const previous = saved?.entryId === selected.id || saved?.[provider.param] !== undefined ? saved : null;
    model.value = previous?.model ?? provider.model;
    voice.value = selected.provider === 'qwen' && previous?.entryId !== selected.id ? '' : previous?.voice ?? '';
    [speed.min, speed.max] = provider.speed;
    speed.value = previous?.speed ?? 1;
    get('voice-param-label').textContent = provider.label;
    [param.min, param.max] = provider.range;
    param.value = previous?.[provider.param] ?? provider.initial;
    message.textContent = '';
  }

  function render(data) {
    entries = data.entries;
    saved = data.config;
    const invalid = saved && !entries.some(item => item.id === saved.entryId && item.available);
    const placeholder = new Option(invalid ? '原连接 #' + saved.entryId + ' 已失效' : '请选择语音连接', '');
    placeholder.disabled = true;
    entry.replaceChildren(placeholder, ...entries.map(item => {
      const option = new Option(entryLabel(item), item.id);
      option.disabled = !item.available;
      return option;
    }));
    entry.value = invalid || !saved ? '' : String(saved.entryId);
    entry.disabled = !entries.some(item => item.available);
    get('voice-clear').hidden = !saved;
    form.hidden = false;
    selectEntry();
    if (invalid) return `原连接已失效，请重新选择或清除。原模型 ${saved.model}，音色 ${saved.voice}。`;
    return entry.disabled ? '暂无可用连接，请先在系统设置中添加。' : '';
  }

  function config() {
    return { entryId: Number(entry.value), model: model.value.trim(), voice: voice.value.trim(),
      speed: speed.valueAsNumber, [provider.param]: param.valueAsNumber };
  }

  function save(value) {
    return run('正在保存…', async () => {
      const hint = render(await request(path, 'PUT', { config: value }));
      return hint || (value ? '默认语音已保存。' : '默认语音已清除。');
    });
  }

  form.addEventListener('input', resetAudio);
  entry.addEventListener('change', selectEntry);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (entry.value) void save(config());
  });
  get('voice-clear').addEventListener('click', () => {
    if (window.confirm('清除此用户的默认语音？')) void save(null);
  });
  list.addEventListener('change', () => {
    if (!list.value) return;
    voice.value = list.value;
    const targetModel = list.selectedOptions[0].dataset.model;
    if (targetModel) model.value = targetModel;
  });
  voice.addEventListener('input', () => { list.value = voice.value; });
  get('voice-load').addEventListener('click', () => run('正在获取音色…', async () => {
    const { voices } = await request('/' + MODEL_ADMIN.speechVoices + '/' + entry.value);
    list.replaceChildren(new Option('选择音色', ''), ...voiceOptions(voices));
    list.hidden = !voices.length;
    if (voices.some(item => item.id === voice.value)) list.value = voice.value;
    return voices.length ? '可从列表选择，也可手动输入其他音色 ID。' : '暂无音色，请手动填写 ID。';
  }));
  get('voice-preview').addEventListener('click', () => {
    if (!form.reportValidity()) return;
    const text = get('voice-text').value.trim();
    if (!text) { message.textContent = '请填写试听文本。'; return; }
    resetAudio();
    void run('正在合成…', async () => {
      const { audio: data } = await request('/' + MODEL_ADMIN.speechPreview, 'POST', { config: config(), text });
      audio.src = 'data:audio/mpeg;base64,' + data;
      audio.hidden = false;
      return '试听已生成，点击播放。';
    });
  });
  await run('正在读取默认语音…', async () => render(await request(path)));
}
