import { AGENT_LAB_API } from '../../common/agent_lab_protocol.js';

const GAMES = { snake01: '贪吃蛇', tank: '坦克大战', ra2: '红色警戒 2' };
const TABS = ['概览', '名次历史', '按赛制', '按地图'];
const percent = row => row.games ? (100 * row.wins / row.games).toFixed(1) + '%' : '—';
const nameOf = p => p.name || p.nickname || p.displayName || p.username || p.label || '未命名选手';
const offline = () => Boolean(document.getElementById('arena-copy'));

function node(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}

function action(text, click) {
  const el = node('button', '', text);
  el.type = 'button';
  el.onclick = click;
  return el;
}

/** 头像缺失或图片加载失败时保留昵称首字，离线复盘不访问网络。 */
function face(p, size) {
  const el = node('span', 'pc-face pc-' + size, [...nameOf(p)][0]);
  el.setAttribute('aria-hidden', 'true');
  if (!offline() && p.avatarPath) {
    const image = new Image();
    image.alt = '';
    if (size === 'mini') image.loading = 'lazy';
    image.onerror = () => image.remove();
    image.onload = () => { if (el.firstChild?.nodeType === Node.TEXT_NODE) el.firstChild.remove(); };
    image.src = p.avatarPath;
    el.append(image);
  }
  return el;
}

/** 房间的 id 通常是座位号。只有比赛报名表的 id 才能当作 AI 账号编号。 */
export function bindPlayerCard(el, profile, game) {
  const active = Boolean(profile);
  el.classList.toggle('pc-open', active);
  if (!active) {
    el.removeAttribute('aria-label');
    el.removeAttribute('title');
    el.removeAttribute('tabindex');
    el.removeAttribute('role');
    el.onclick = el.onkeydown = null;
    return el;
  }
  const label = '查看' + nameOf(profile) + '的选手资料';
  el.removeAttribute('aria-hidden');
  el.setAttribute('aria-label', label);
  el.title = label;
  if (el.tagName !== 'BUTTON') {
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    el.onkeydown = event => {
      if (['Enter', ' '].includes(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        el.click();
      }
    };
  }
  el.onclick = event => {
    event.stopPropagation();
    openProfile(profile, game);
  };
  return el;
}

export function playerAvatar(p, game, size = 'sm', clickable = true) {
  const item = face(p ?? { name: '?' }, size);
  if (!p || !clickable) return item;
  const button = node('button', 'pc-trigger');
  button.type = 'button';
  button.append(item);
  return bindPlayerCard(button, p, game);
}

export function playerLabel(p, game, label, size = 'sm', clickable = true) {
  const row = node('span', 'pc-label');
  if (p) row.append(playerAvatar(p, game, size, clickable));
  row.append(node('span', 'pc-text', label ?? (p ? nameOf(p) : '系统 Bot')));
  return row;
}

// 历史条目本身可点击，不嵌套按钮。小屏最多展示四个头像。
export function avatarStack(players = [], count = players.length) {
  const stack = node('span', 'pc-stack');
  for (const p of players.slice(0, 4)) stack.append(face(p, 'mini'));
  if (count > 4) stack.append(node('span', 'pc-more', '+' + (count - 4)));
  return stack;
}

function summary(stats) {
  const panel = node('div', 'pc-overview');
  const tiles = node('div', 'pc-tiles');
  for (const [label, value] of [['参赛届数', stats.entries], ['冠军', stats.titles], ['正式对局', stats.games], ['胜率', percent(stats)]]) {
    const tile = node('div');
    tile.append(node('strong', '', value), node('span', '', label));
    tiles.append(tile);
  }
  panel.append(tiles);
  if (!stats.games) {
    panel.append(node('p', 'pc-note', '暂无已结算的正式对局'));
    return panel;
  }
  const bar = node('div', 'pc-bar');
  const legend = node('div', 'pc-legend');
  for (const [i, label] of ['胜', '平', '负'].entries()) {
    const n = [stats.wins, stats.draws, stats.losses][i];
    const chunk = node('span');
    chunk.style.width = n / stats.games * 100 + '%';
    bar.append(chunk);
    legend.append(node('span', '', n + ' ' + label));
  }
  panel.append(bar, legend);
  return panel;
}

function detail(stats, tab) {
  const panel = node('div', 'pc-breakdown');
  const history = tab === 1;
  const items = [null, stats.history, stats.formats, stats.maps][tab];
  if (!items.length) return node('p', 'pc-note', '暂无可展示的记录');
  const table = node('table', history ? 'pc-history' : '');
  const heading = table.createTHead().insertRow();
  for (const text of history ? ['比赛', '赛制', '名次'] : [tab === 2 ? '赛制' : '地图', '场次', '胜 / 平 / 负', '胜率']) {
    heading.append(node('th', '', text));
  }
  const body = table.createTBody();
  function fill(rows) {
    body.replaceChildren();
    for (const item of rows) {
      const tr = body.insertRow();
      const cell = tr.insertCell();
      cell.textContent = item.name;
      if (history) {
        cell.append(node('small', '', item.date?.slice(0, 10)));
        const format = tr.insertCell();
        if (item.stages?.length > 1) {
          const stages = node('details');
          stages.append(node('summary', '', item.format));
          for (const stage of item.stages) {
            stages.append(node('small', '', [stage.name, stage.format, '第 ' + stage.rank + ' 名'].join(' · ')));
          }
          format.append(stages);
        } else format.textContent = item.format;
        tr.insertCell().textContent = item.title ? '冠军' : item.rank ? '第 ' + item.rank + ' 名' : '—';
        if (item.title) tr.className = 'pc-gold';
      } else {
        tr.insertCell().textContent = item.games;
        tr.insertCell().textContent = [item.wins, item.draws, item.losses].join(' / ');
        tr.insertCell().textContent = percent(item);
      }
    }
  }
  const formatsOf = item => item.stages?.length ? item.stages.map(stage => stage.format) : [item.format];
  const formats = history ? new Set(items.flatMap(formatsOf)) : new Set();
  if (formats.size > 1) {
    const filter = node('select');
    filter.setAttribute('aria-label', '筛选赛制');
    filter.add(new Option('全部赛制', ''));
    for (const format of formats) filter.add(new Option(format, format));
    filter.onchange = () => fill(items.filter(item => !filter.value || formatsOf(item).includes(filter.value)));
    panel.append(filter);
  }
  fill(items);
  panel.append(table);
  return panel;
}

/** 只在点开时读取登录者可见的比赛。切换游戏或关闭卡片时取消旧请求。 */
function openProfile(p, game) {
  const id = p.aiUserId ?? p.userId ?? (game ? p.id : undefined);
  const isAI = p.isAI ?? Boolean(game || p.aiUserId);
  const dialog = node('dialog', 'pc-dialog');
  dialog.setAttribute('aria-label', '选手资料');
  const close = action('×', () => dialog.close());
  close.className = 'pc-close';
  close.setAttribute('aria-label', '关闭资料卡');
  const header = node('div', 'pc-header');
  const identity = node('div', 'pc-identity');
  const model = node('span', 'pc-model');
  const initialModel = p.models?.[p.runtime] ?? p.model;
  model.textContent = isAI ? initialModel || p.runtime || (id ? '读取模型信息中…' : '系统内置') : p.bio || '真人玩家';
  identity.append(node('span', 'pc-kind', isAI ? id ? 'AI 选手' : '系统 Bot' : '玩家资料'), node('h2', '', nameOf(p)), model);
  header.append(face(p, 'large'), identity, close);
  dialog.append(header);
  document.body.append(dialog);
  let request;
  dialog.onclose = () => { request?.abort(); dialog.remove(); };
  dialog.onclick = event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  };
  dialog.showModal();
  if (!isAI || !id || offline()) {
    if (offline() && !initialModel) model.textContent = p.runtime || '离线复盘';
    return;
  }
  const controls = node('div', 'pc-controls');
  const selector = node('select');
  selector.setAttribute('aria-label', '统计游戏');
  for (const [value, label] of Object.entries(GAMES)) selector.add(new Option(label, value));
  selector.value = game || 'ra2';
  controls.append(node('strong', '', '参赛记录'), selector);
  const tabs = node('div', 'pc-tabs');
  const content = node('div', 'pc-content');
  content.setAttribute('aria-live', 'polite');
  dialog.append(controls, tabs, content, node('p', 'pc-foot', '仅统计你可查看的比赛。胜率按正式对局计算，不含训练和自由对战。'));
  let current = 0;
  let stats;
  function render() {
    [...tabs.children].forEach((el, i) => el.setAttribute('aria-pressed', String(i === current)));
    if (stats) content.replaceChildren(current ? detail(stats, current) : summary(stats));
    content.scrollTop = 0;
  }
  TABS.forEach((label, index) => tabs.append(action(label, () => { current = index; render(); })));
  async function load() {
    request?.abort();
    const { signal } = request = new AbortController();
    stats = undefined;
    render();
    content.replaceChildren(node('p', 'pc-note', '正在读取比赛记录…'));
    try {
      const response = await fetch(AGENT_LAB_API.root + '/' + AGENT_LAB_API.profiles + '/' + id + '/' + selector.value, { signal, cache: 'no-store' });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (signal.aborted) return;
      if (!p.avatarPath && data.avatarPath) header.firstChild.replaceWith(face(data, 'large'));
      model.textContent = initialModel || data.models?.[p.runtime] || data.model || '暂无模型信息';
      stats = data.stats;
      render();
    } catch {
      if (signal.aborted) return;
      if (!initialModel) model.textContent = p.runtime || '暂未获取模型信息';
      content.replaceChildren(node('p', 'pc-note', '暂时无法读取参赛记录'), action('重试', load));
    }
  }
  selector.onchange = load;
  void load();
}
