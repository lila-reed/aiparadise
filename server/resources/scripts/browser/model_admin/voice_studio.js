import { MODEL_ADMIN, SPEECH_PROVIDERS, VOICE_CLONE, VOICE_DESIGN } from '../../common/model_admin_protocol.js';
import { initializeUserBar } from '../auth/user-bar.js';
import { copyText } from '../clipboard.js';
import { request } from './model_admin.js';
import { queryCloudVoices, voiceDetail, voiceOptions } from './speech_voices.js';

const get = id => document.getElementById(id);
const entry = get('entry');
const studio = get('studio');
const voices = get('voices');
const voice = get('voice');
const sampleFile = get('clone-file');
const sampleUrl = get('clone-url');
const samplePlayer = get('sample-audio');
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
    const creating = area === 'design' || area === 'clone';
    status.textContent = error.message + (creating ? ' 如创建结果不确定，请先查询云端音色再重试。' : '');
  } finally { studio.inert = entry.disabled = false; }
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
  voices.value = id;
  if (voices.selectedIndex === -1) voices.value = '';
  get('custom').hidden = !!voices.value;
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
  get('clone-result').hidden = true;
  get('cloned-id').textContent = '';
  get('clone-message').textContent = '';
  sampleFile.value = sampleUrl.value = '';
  setSampleSource();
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
    voices.prepend(...voiceOptions(data.voices));
    selectVoice(data.voices[0]?.id ?? '');
    return '';
  });
}

/** 云端音色须使用创建时的模型，审核状态不明时仅允许复制 ID。 */
function loadLibrary(index) {
  return run('library', '正在查询…', async () => {
    const { voices: items, hasMore } = await queryCloudVoices(entry.value, index);
    get('library').replaceChildren(...items.map(item => {
      const li = document.createElement('li');
      const code = document.createElement('code');
      code.textContent = item.voiceId;
      const detail = document.createElement('small');
      detail.textContent = voiceDetail(item);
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
    get('pager').hidden = !page && !hasMore;
    get('back').disabled = !page;
    get('next').disabled = !hasMore;
    return items.length ? '' : '本页没有适用于当前模型的音色。';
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
    const result = await request('/' + MODEL_ADMIN.voiceDesign + '/' + entry.value, 'POST', {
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

/** 两种创建方式独立保留输入和结果。 */
for (const mode of ['design', 'clone']) {
  get(mode + '-mode').addEventListener('click', () => {
    for (const item of ['design', 'clone']) {
      get(item + '-mode').setAttribute('aria-pressed', String(mode === item));
      get(item + '-panel').hidden = mode !== item;
    }
    get(mode === 'design' ? 'sample-audio' : 'design-audio').pause();
  });
}

/** 选文件后只在本地试听，提交时才读取并上传音频。 */
function setSampleSource() {
  const local = get('clone').elements.source.value === 'file';
  get('file-source').hidden = sampleFile.disabled = !local;
  get('url-source').hidden = sampleUrl.disabled = local;
  if (samplePlayer.src) URL.revokeObjectURL(samplePlayer.src);
  samplePlayer.removeAttribute('src');
  samplePlayer.load();
  samplePlayer.hidden = true;
  sampleFile.setCustomValidity('');
  get('clone-message').textContent = '';
  const file = sampleFile.files[0];
  if (!local || !file) return;
  if (!file.size || file.size > VOICE_CLONE.maxBytes || !sampleType(file)) {
    sampleFile.setCustomValidity('请选择非空且不超过 10 MB 的 WAV、MP3 或 M4A 文件。');
    sampleFile.reportValidity();
    return;
  }
  samplePlayer.src = URL.createObjectURL(file);
  samplePlayer.hidden = false;
}

/** 按扩展名统一浏览器的 x-wav、x-m4a 等 MIME 别名。 */
function sampleType(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  return Object.hasOwn(VOICE_CLONE.formats, ext) ? VOICE_CLONE.formats[ext] : '';
}

/** 在内存中转换文件，不向百炼发送本地文件名或路径。 */
function readSample(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('读取音频文件失败，请重新选择文件。'));
    reader.readAsDataURL(file.slice(0, file.size, sampleType(file)));
  });
}

for (const radio of get('clone').elements.source) radio.addEventListener('change', setSampleSource);
sampleFile.addEventListener('change', setSampleSource);
samplePlayer.addEventListener('loadedmetadata', () => {
  const duration = samplePlayer.duration;
  if (!Number.isFinite(duration) || sampleFile.disabled) return;
  const invalid = duration < VOICE_CLONE.minSeconds || duration > VOICE_CLONE.maxSeconds;
  sampleFile.setCustomValidity(invalid ? '请使用 5 至 60 秒的参考音频。' : '');
  if (invalid) sampleFile.reportValidity();
});
get('clone-copy').addEventListener('click', () => copyId(get('cloned-id').textContent, 'clone-message'));
get('clone-use').addEventListener('click', () => {
  selectVoice(get('cloned-id').textContent);
  get('script').focus();
});
get('clone').addEventListener('submit', event => {
  event.preventDefault();
  const message = get('clone-message');
  if (!sampleUrl.disabled) {
    const url = URL.parse(sampleUrl.value);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      message.textContent = '请使用不含用户名和密码的 HTTP 或 HTTPS 音频地址。';
      return;
    }
  }
  void run('clone', '正在复刻音色，请勿重复提交…', async () => {
    samplePlayer.pause();
    const audio = sampleFile.disabled ? sampleUrl.value.trim() : await readSample(sampleFile.files[0]);
    const result = await request('/' + MODEL_ADMIN.voiceClone + '/' + entry.value, 'POST', {
      prefix: get('clone-prefix').value, audio,
    });
    get('cloned-id').textContent = result.voiceId;
    get('clone-result').hidden = false;
    selectVoice(result.voiceId);
    return '已创建并选中复刻音色。若暂时无法合成，请查询云端审核状态。';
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
