import { AGENT_LAB_API as API } from '../../../common/agent_lab_protocol.js';

export const ROOT = API.root + '/' + API.ra2Matches;
export const TEAM_COLORS = ['#b44132', '#2a668e', '#187962', '#94632a', '#76509a', '#326b77', '#90486c', '#555d3b',
  '#955d21', '#4b5992', '#33704a', '#824e65', '#236d84', '#915036', '#674775', '#516625'];
export const RUN_STATUS = { running: '编程中', queued: '排队中', completed: '已交卷', interrupted: '已中断', failed: '未交卷' };
export const element = id => document.getElementById(id);

/** 所有选手名、模型文本和录像字段均作为纯文本写入。 */
export function node(tag, className = '', value) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (value !== undefined) item.textContent = value;
  return item;
}

export function button(title, action, style = 'link') {
  const item = node('button', style, title);
  item.type = 'button';
  item.onclick = action;
  return item;
}

/** 复盘、阵容和排名共用纯文本表格。 */
export function table(columns, rows) {
  const grid = node('table');
  const header = grid.createTHead().insertRow();
  for (const name of columns) header.append(node('th', '', name));
  const body = grid.createTBody();
  for (const row of rows) {
    const line = body.insertRow();
    for (const item of row) line.insertCell().append(item ?? '—');
  }
  return grid;
}

export function choose(group, value) {
  for (const item of group.children) item.setAttribute('aria-pressed', String(item.dataset.value === value));
}

export function teamBadge(index, size) {
  const team = Math.floor(index / size);
  const label = node('span', 'badge', size === 1 ? (index + 1) + ' 席' : (team + 1) + ' 队');
  label.style.setProperty('--team', TEAM_COLORS[team]);
  return label;
}

/** 路径固定为当前站点的私有接口，不从表单或 URL 读取对战服务器地址。 */
async function readJson(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: 'POST', redirect: 'error', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || '未能读取比赛，请稍后重试。');
  return data;
}

export function request(path = '', body) { return readJson(ROOT + path, body); }

/** 组队杯赛与单场比赛有独立的赛程和访问范围。 */
export const CUP_ROOT = API.root + '/' + API.ra2Cups;
export function requestCup(path = '', body) { return readJson(CUP_ROOT + path, body); }

/** 从单人实验台打开时只读取发起者有权限的这一份战报。 */
export function readRunReview(run, replay) {
  if (![run, replay].every(id => /^[a-f0-9-]{36}$/i.test(id))) throw new Error('录像链接无效');
  return readJson([API.root, API.runs, run, API.tests, replay].join('/') + '?review=1');
}

export function notify(message = '') {
  element('notice').textContent = message;
  element('notice').hidden = !message;
}

/** 兼容 SQLite 的 UTC 时间和 ISO 格式的归档时间。 */
export function dateTime(value) {
  const iso = /Z$|[+-]\d\d:\d\d$/.test(value) ? value : value.replace(' ', 'T') + 'Z';
  return new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function clock(seconds) {
  return [Math.floor(seconds / 60), Math.floor(seconds) % 60].map(value => String(value).padStart(2, '0')).join(':');
}
