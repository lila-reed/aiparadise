import { button, node, table } from './ra2_ui.js';

const PHASE = { loading: '加载战场', live: '直播中', reconnecting: '等待重连', ended: '本局结束' };
const LOAD_TIMEOUT = 45000;
const FOCUS_DELAY = 300;
const MAX_RETRIES = 3;
const PROTOCOL = 1;

/** 独立显示本机程序包和服务端能力，避免把“已安装”解释成“游戏已启用”。 */
export function gameFeatures(server) {
  const features = [];
  if (server.identities) features.push('身份登记');
  if (server.spectator) features.push('受邀观战');
  if (server.connector?.online) features.push('比赛 Bot 已接入');
  else if (server.connector?.available) features.push('比赛 Bot 已安装，等待服务启用');
  else if (server.extensions?.provider === 'ap:connector') features.push(server.connector?.message);
  return features.length ? ' · ' + features.join(' · ') : '';
}

/** 两种赛制共用对话框。切换账号、场次或离开页面时立即停止接收旧消息。 */
let opened;
export function closeGame() {
  opened?.close();
  opened = undefined;
}
window.addEventListener('pagehide', closeGame);

function panel(name, title) {
  closeGame();
  const dialog = node('dialog', name);
  dialog.setAttribute('aria-label', title);
  const header = node('div', 'section-head');
  const controls = node('div', 'links');
  const exit = button('关闭', closeGame, 'link');
  controls.append(exit);
  header.append(node('h2', '', title), controls);
  dialog.append(header);
  document.body.append(dialog);
  const lifetime = new AbortController();
  const handle = {
    dialog, controls, signal: lifetime.signal,
    close() {
      lifetime.abort();
      if (dialog.open) dialog.close();
      dialog.remove();
      if (opened === handle) opened = undefined;
    },
  };
  dialog.onclose = handle.close;
  opened = handle;
  return handle;
}

/** 只展示本场封存的版本。所有按钮提交的是本场任务 ID，源码始终留在服务端。 */
export async function manageBots(request, id) {
  const { dialog, signal } = panel('game-bots', '在原游戏中对战');
  const body = node('div', 'dialog-body');
  const hint = node('p', 'hint', '发布后，该服务器的所有联机房主都能看到选手昵称、用户名和比赛记录。在原游戏启用 ap:connector，刷新比赛 Bot 即可选择对手。撤回不影响已开局的对战。');
  const message = node('p', 'minor', '正在读取交卷…');
  message.setAttribute('role', 'status');
  const list = node('ul', 'bot-versions');
  body.append(hint, message, list);
  dialog.append(body);
  dialog.showModal();
  async function load(action) {
    for (const item of list.querySelectorAll('button')) item.disabled = true;
    try {
      const result = await request('/' + id + '/bots', action);
      if (signal.aborted) return;
      if (!result.available) { message.textContent = result.message; return; }
      message.textContent = result.items.length ? '已发布 ' + result.items.filter(row => row.published).length +
        ' / ' + result.items.length + ' 个版本' : '暂无可发布的正式交卷。';
      list.replaceChildren(...result.items.map(({ runId, label, published }) => {
        const item = node('li');
        item.append(node('span', '', label), button(published ? '撤回' : '发布到游戏',
          () => load({ runId, publish: !published }), published ? 'secondary' : 'primary'));
        return item;
      }));
    } catch (error) {
      message.textContent = error.message;
      for (const item of list.querySelectorAll('button')) item.disabled = false;
    }
  }
  await load();
}

/** 归档只在发起者打开时按局领取，使用独立游戏源的原生回放，不作为 URL 或站点存储传递。 */
export async function playRecording(request, path, title, names) {
  const { dialog, controls, signal } = panel('live-game', title);
  const status = node('span', 'live-state', '正在读取录像…');
  status.setAttribute('role', 'status');
  const frame = node('iframe');
  frame.title = '红色警戒 2 游戏录像';
  frame.referrerPolicy = 'no-referrer';
  const fullscreen = button('全屏', () => frame.requestFullscreen().catch(() => { status.textContent = '当前浏览器不支持全屏'; }));
  const stats = node('div', 'scroll film-stats');
  const toggle = button('比赛统计', () => {
    stats.hidden = !stats.hidden;
    toggle.setAttribute('aria-pressed', String(!stats.hidden));
    toggle.textContent = stats.hidden ? '比赛统计' : '收起统计';
  });
  stats.hidden = toggle.hidden = fullscreen.hidden = true;
  controls.prepend(status, toggle, fullscreen);
  dialog.showModal();
  let timeout, instance, stopped = false, origin;
  function stop(message) {
    if (stopped) return;
    stopped = true;
    clearTimeout(timeout);
    if (instance) frame.contentWindow?.postMessage({ type: 'replay-dispose', instance }, origin);
    frame.remove();
    stats.hidden = toggle.hidden = fullscreen.hidden = true;
    if (message) status.textContent = message;
  }
  signal.addEventListener('abort', () => stop(), { once: true });
  try {
    const data = await request(path + '?play=1');
    if (signal.aborted) return;
    origin = data.webOrigin;
    if (location.origin !== data.parentOrigin || origin === location.origin || URL.parse(origin)?.origin !== origin ||
        !/^https?:/.test(origin) || typeof data.recording !== 'string') throw new Error('请核对游戏 Web 来源和录像格式。');
    status.textContent = '正在加载游戏…';
    let shown;
    const display = n => Number.isFinite(n) ? n.toLocaleString('zh-CN') : '—';
    function updateStats(tick) {
      const sample = data.samples?.findLast(s => s.tick <= tick);
      if (!sample || sample === shown) return;
      shown = sample;
      toggle.hidden = false;
      stats.replaceChildren(table(['第 ' + sample.tick + ' 帧采样', '击杀', '损失', '建造', '生产', '收入', '资金'],
        sample.players.map((s, i) => [names?.[i] || '席位 ' + (i + 1), ...[s.kills, s.losses, s.structures, s.units,
          s.income, s.credits].map(display)])));
    }
    window.addEventListener('message', event => {
      const msg = event.data;
      if (stopped || event.origin !== origin || event.source !== frame.contentWindow ||
          typeof msg?.instance !== 'string' || !msg.instance || msg.instance.length > 128) return;
      if (!instance && msg.type === 'replay-ready') {
        instance = msg.instance;
        const bytes = new TextEncoder().encode(data.recording).buffer;
        data.recording = '';
        frame.contentWindow.postMessage({ type: 'replay-open', instance, bytes }, origin, [bytes]);
        clearTimeout(timeout);
        timeout = setTimeout(() => stop('加载录像超时，请核对地图、MOD 与游戏资源。'), 90000);
      } else if (instance === msg.instance && msg.type === 'replay-state' && Number.isSafeInteger(msg.tick) && Number.isSafeInteger(msg.end)) {
        clearTimeout(timeout);
        fullscreen.hidden = !document.fullscreenEnabled;
        updateStats(msg.tick);
        const phase = msg.failed ? '校验失败' : msg.ended ? '已结束' : msg.paused ? '已暂停' : '播放中';
        status.textContent = phase + ' · ' + msg.tick + ' / ' + msg.end + ' 帧';
      } else if (instance === msg.instance && msg.type === 'replay-failed') stop('无法重演，请核对原游戏版本、地图和 MOD。');
    }, { signal });
    timeout = setTimeout(() => stop('游戏 Web 未响应。请确认已启用 /embed/replay，或使用采样复盘。'), 12000);
    frame.src = origin + '/embed/replay';
    dialog.append(frame, stats);
  } catch (error) { stop(error.message); }
}

/** 发起者只能读取这一轮的封存稿，使用纯文本呈现。 */
export async function showSource(request, path, name) {
  const { dialog, signal } = panel('large', name);
  const body = node('div', 'dialog-body', '正在读取封存稿…');
  dialog.append(body);
  dialog.showModal();
  try {
    const { source, hash } = await request(path);
    if (!signal.aborted) body.replaceChildren(node('p', 'minor', '版本 ' + hash.slice(0, 12)), node('pre', '', source));
  } catch (error) { body.textContent = error.message; }
}

/**
 * 每个房间只自动进入一次。关闭、断线或观看旧录像都不改变服务端赛程。
 * 翻到下一个房间时释放旧 iframe；当前局可随时用观战按钮重新领票。
 */
export function liveFollower(request) {
  let lastGame;
  return (id, broadcast, names) => {
    if (opened?.spectator && opened.spectator !== broadcast?.gameId) closeGame();
    if (!broadcast || lastGame === broadcast.gameId || opened || document.querySelector('dialog[open]')) return;
    lastGame = broadcast.gameId;
    watchGame(request, id, broadcast, names);
  };
}

/** 只向独立的游戏源发送一次性观战票。房间与视野由 AP 验证当前登录用户后授权。 */
export function watchGame(request, id, broadcast, names) {
  const { webOrigin: origin, parentOrigin, gameId } = broadcast;
  const handle = panel('live-game', '实时观战');
  handle.spectator = gameId;
  const { dialog, controls, signal } = handle;
  const status = node('span', 'live-state', '正在连接游戏…');
  status.setAttribute('role', 'status');
  const focus = node('select');
  focus.setAttribute('aria-label', '观战视角');
  focus.disabled = true;
  const frame = node('iframe');
  frame.title = '红色警戒 2 实时比赛';
  frame.referrerPolicy = 'no-referrer';
  const fullscreen = button('全屏', () => frame.requestFullscreen().catch(() => { status.textContent = '当前浏览器不支持全屏'; }));
  fullscreen.hidden = !document.fullscreenEnabled;
  controls.prepend(status, focus, fullscreen);
  dialog.showModal();
  if (location.origin !== parentOrigin || origin === parentOrigin || !/^https?:\/\//.test(origin) ||
    URL.parse(origin)?.origin !== origin) {
    status.textContent = '观战来源与当前站点不匹配';
    return;
  }
  let instanceId, roomId, pending, timeout, retry, cooldown;
  let attempts = 0, stopped = false, live = false, choices = [];
  function send(type, data = {}) {
    if (instanceId) frame.contentWindow?.postMessage({ ...data, type, version: PROTOCOL, instanceId }, origin);
  }
  function stop(message) {
    if (stopped) return;
    stopped = true;
    clearTimeout(timeout);
    clearTimeout(retry);
    clearTimeout(cooldown);
    send('dispose');
    frame.remove();
    focus.hidden = fullscreen.hidden = true;
    if (message) status.textContent = message + '。可关闭窗口查看进度和录像。';
  }
  signal.addEventListener('abort', () => stop(), { once: true });
  function startTimeout() {
    clearTimeout(timeout);
    timeout = setTimeout(() => stop('观战加载超时'), LOAD_TIMEOUT);
  }
  async function authorize() {
    if (stopped || pending) return;
    pending = true;
    startTimeout();
    try {
      const invitation = await request('/' + id + '/invite', { gameId });
      if (stopped) return;
      const { grant, ticket } = invitation;
      if (invitation.gameId !== gameId || (roomId && invitation.roomId !== roomId) || !grant?.readOnly ||
        !grant.choices?.includes(grant.focus) || !ticket) return stop('观战授权无效');
      roomId = invitation.roomId;
      choices = grant.choices;
      focus.replaceChildren(...choices.map(p => new Option(p ? p + ' · ' + (names[p - 1] || '玩家') : '全图', p)));
      focus.value = String(grant.focus);
      send('init', { gameId, roomId, ticket, focus: grant.focus });
    } catch (error) { stop(error.message); }
    finally { pending = false; }
  }
  focus.onchange = () => {
    const player = Number(focus.value);
    if (!live || focus.disabled || !choices.includes(player)) return;
    send('focus', { player });
    focus.disabled = true;
    cooldown = setTimeout(() => { cooldown = undefined; focus.disabled = !live; }, FOCUS_DELAY);
  };
  window.addEventListener('message', event => {
    const m = event.data;
    if (stopped || event.origin !== origin || event.source !== frame.contentWindow || m?.version !== PROTOCOL ||
      typeof m.instanceId !== 'string' || !m.instanceId || (instanceId && m.instanceId !== instanceId)) return;
    if (m.type === 'ready' && !instanceId) {
      instanceId = m.instanceId;
      void authorize();
    } else if (m.type === 'error') {
      live = false;
      focus.disabled = true;
      if (instanceId && m.retryable === true && attempts < MAX_RETRIES && !pending && !retry) {
        status.textContent = '正在重新连接…';
        retry = setTimeout(() => { retry = undefined; void authorize(); }, 700 * ++attempts);
      } else if (!retry) stop('无法观看本局 ' + String(m.code ?? '').slice(0, 48));
    } else if (instanceId && roomId && m.type === 'state' && m.gameId === gameId && m.roomId === roomId &&
      Object.hasOwn(PHASE, m.phase)) {
      live = m.phase === 'live';
      if (live || m.phase === 'ended') clearTimeout(timeout);
      if (live) attempts = 0;
      if (m.phase === 'ended') return stop(PHASE.ended);
      status.textContent = PHASE[m.phase] + ' · ' + m.tick + ' 帧';
      if (m.grant?.readOnly && choices.includes(m.grant.focus) && !cooldown) focus.value = String(m.grant.focus);
      focus.disabled = !live || Boolean(cooldown) || !m.grant?.readOnly;
    }
  }, { signal });
  startTimeout();
  frame.src = origin + '/embed/spectator';
  dialog.append(frame);
}
