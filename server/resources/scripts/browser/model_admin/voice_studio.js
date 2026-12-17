import { MODEL_ADMIN, SPEECH_PROVIDERS, VOICE_DESIGN } from '../../common/model_admin_protocol.js';
import { initializeUserBar } from '../auth/user-bar.js';
import { copyText } from '../clipboard.js';
import { request } from './model_admin.js';

const get = id => document.getElementById(id);
const entry = get('entry');
const studio = get('studio');
const voices = get('voices');
const voice = get('voice');
const qwen = SPEECH_PROVIDERS.qwen;
const examples = {
  '睡前故事': '温柔的成年女声，中低音区，气息轻柔而清晰。像在床边讲故事，语速稍慢，句子之间留出安静的停顿。',
  '旅行旁白': '富有亲和力的青年男声，音色明亮通透，语速自然，带一点发现新风景时的惊喜和笑意。',
  '深夜电台': '沉静的中年男声，低音饱满，略带沙哑的质感。咬字放松，节奏舒缓，像和老朋友聊天。',
};
let page = 0;
let createdId = '';

/** 在浏览器和服务器两端按相同的长度限制校验。 */
function count(id, min, max) {
  const input = get(id);
  input.minLength = min;
  input.maxLength = max;
  function refresh() {
    const length = input.value.trim().length;
    input.setCustomValidity(length < min ? '请至少输入 ' + min + ' 个字符。' : '');
    get(id + '-count').textContent = length + ' / ' + max + (min > 1 ? ' · 至少 ' + min + ' 字' : '');
  }
  input.addEventListener('input', refresh);
  refresh();
}

function button(text, handler) {
  const control = document.createElement('button');
  control.type = 'button';
  control.textContent = text;
  control.addEventListener('click', handler);
  return control;
}

/** 同一时间只允许一个请求，避免切换密钥或重复点击产生额外费用。 */
async function run(area, progress, task) {
  if (studio.inert) return;
  const status = get(area + '-message');
  studio.inert = entry.disabled = true;
  status.textContent = progress;
  try { status.textContent = await task(); }
  catch (error) {
    status.textContent = error.message + (area === 'design' ? ' 如创建结果不确定，请先查询云端音色再重试。' : '');
  } finally { studio.inert = entry.disabled = false; }
}

function designRequest(body) {
  return request('/' + MODEL_ADMIN.voiceDesign + '/' + entry.value, 'POST', body);
}

/** 预览和正式录音分别保留最近一次结果。 */
function showAudio(area, format, data, id) {
  const player = get(area + '-audio');
  const download = get(format);
  player.src = 'data:audio/' + (format === 'wav' ? 'wav' : 'mpeg') + ';base64,' + data;
  download.href = player.src;
  download.download = id.replace(/[^a-zA-Z0-9_-]/g, '_') + '.' + format;
  get(area + '-result').hidden = false;
}

function selectVoice(id) {
  voices.value = '';
  get('custom').hidden = false;
  voice.value = id;
  get('model').value = qwen.model;
}

async function copyId(id, message) {
  try { await copyText(id); get(message).textContent = '已复制音色 ID。'; }
  catch { get(message).textContent = '复制失败，请选中音色 ID 手动复制。'; }
}

/** 切换连接时清除上一个账户的音色和试听文件。 */
async function loadConnection() {
  createdId = '';
  for (const area of ['design', 'synthesis']) {
    const player = get(area + '-audio');
    player.removeAttribute('src');
    player.load();
    get(area + '-result').hidden = true;
    get(area + '-message').textContent = '';
  }
  get('created-id').textContent = '';
  for (const format of ['wav', 'mp3']) get(format).removeAttribute('href');
  get('library').replaceChildren();
  get('pager').hidden = true;
  get('library-message').textContent = '';
  voices.replaceChildren(new Option('手动输入音色 ID', ''));
  selectVoice('');
  await run('connection', '正在读取千问音色…', async () => {
    const data = await request('/' + MODEL_ADMIN.speechVoices + '/' + entry.value);
    for (const item of data.voices) voices.add(new Option(item.name + ' · ' + item.id, item.id), voices.length - 1);
    voices.selectedIndex = 0;
    voices.dispatchEvent(new Event('change'));
    return '';
  });
}

/** 云端音色须使用设计时的模型，审核状态不明时仅允许复制 ID。 */
function loadLibrary(index) {
  return run('library', '正在查询…', async () => {
    const result = await designRequest({ action: 'list', pageIndex: index });
    const items = result.voices.filter(item => item.targetModel === qwen.model);
    get('library').replaceChildren(...items.map(item => {
      const li = document.createElement('li');
      const code = document.createElement('code');
      code.textContent = item.voiceId;
      const detail = document.createElement('small');
      const state = { OK: '可用', DEPLOYING: '审核中', UNDEPLOYED: '审核未通过' }[item.status] ?? '状态未知';
      detail.textContent = state + ' · ' + item.createdAt;
      const buttons = document.createElement('div');
      buttons.className = 'buttons';
      buttons.append(button('复制 ID', () => copyId(item.voiceId, 'library-message')));
      if (item.status === 'OK') buttons.append(button('用于合成', () => {
        selectVoice(item.voiceId);
        get('script').focus();
      }));
      li.append(code, detail, buttons);
      return li;
    }));
    page = index;
    get('page').textContent = '第 ' + (page + 1) + ' 页';
    get('pager').hidden = !page && !result.hasMore;
    get('back').disabled = !page;
    get('next').disabled = !result.hasMore;
    return items.length ? '' : '本页没有此模型的设计音色。';
  });
}

count('prompt', 1, VOICE_DESIGN.promptMax);
count('preview', VOICE_DESIGN.previewMin, VOICE_DESIGN.previewMax);
count('script', 1, VOICE_DESIGN.previewMax);
[get('speed').min, get('speed').max] = qwen.speed;
[get('pitch').min, get('pitch').max] = qwen.range;
get('model').value = qwen.model;
for (const [label, text] of Object.entries(examples)) {
  get('examples').append(button(label, () => {
    get('prompt').value = text;
    get('prompt').dispatchEvent(new Event('input'));
  }));
}
entry.addEventListener('change', loadConnection);
voices.addEventListener('change', () => {
  get('custom').hidden = !!voices.value;
  voice.value = voices.value;
});
get('load').addEventListener('click', () => loadLibrary(0));
get('back').addEventListener('click', () => loadLibrary(page - 1));
get('next').addEventListener('click', () => loadLibrary(page + 1));
get('copy').addEventListener('click', () => copyId(createdId, 'design-message'));
get('use').addEventListener('click', () => { selectVoice(createdId); get('script').focus(); });

get('design').addEventListener('submit', event => {
  event.preventDefault();
  void run('design', '正在设计音色，请勿重复提交…', async () => {
    const result = await designRequest({
      action: 'create', prefix: get('prefix').value, voicePrompt: get('prompt').value.trim(),
      previewText: get('preview').value.trim(), language: get('language').value, sampleRate: Number(get('sample-rate').value),
    });
    createdId = result.voiceId;
    get('created-id').textContent = createdId;
    showAudio('design', 'wav', result.audio, createdId);
    selectVoice(createdId);
    if (!get('script').value.trim()) {
      get('script').value = get('preview').value.trim();
      get('script').dispatchEvent(new Event('input'));
    }
    return '已创建并选中该音色。若暂时无法合成，请查询云端审核状态。';
  });
});

get('synthesis').addEventListener('submit', event => {
  event.preventDefault();
  void run('synthesis', '正在合成语音…', async () => {
    const config = { entryId: Number(entry.value), model: qwen.model, voice: voice.value.trim(),
      speed: get('speed').valueAsNumber, pitch: get('pitch').valueAsNumber };
    const result = await request('/' + MODEL_ADMIN.speechPreview, 'POST', { config, text: get('script').value.trim() });
    showAudio('synthesis', 'mp3', result.audio, config.voice);
    return '已生成语音。';
  });
});

/** 录音棚只列出可解密的千问连接，密钥始终由服务端读取。 */
async function initialize() {
  const { entries } = await request('/' + MODEL_ADMIN.speech);
  const available = entries.filter(item => item.provider === 'qwen' && item.available);
  if (!available.length) {
    entry.replaceChildren(new Option('暂无可用的千问连接', ''));
    get('connection-message').textContent = '请在「管理连接」添加或更新千问 API Key，然后刷新页面。';
    return;
  }
  entry.replaceChildren(...available.map(item => new Option(item.name + ' #' + item.id, item.id)));
  studio.inert = false;
  await loadConnection();
}

void initializeUserBar();
initialize().catch(error => { get('connection-message').textContent = error.message; });
