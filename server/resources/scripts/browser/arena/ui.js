import { button, node } from '../shared/tournament_ui.js';
import { SNAKE_BOARDS } from '../../common/games/snake01/snake_boards.js';
export { button, node };
import { AGENT_LAB_API } from '../../common/agent_lab_protocol.js';
import { ARENA_ROUTE } from '../../common/games/shared/arena.js';
import { TANK_ARENAS, TANK_MAX_SEATS } from '../../common/games/tank/tank_protocol.js';
import { MAX_REPLAY_PLAYERS } from '../../common/match_protocol.js';

export const archive = JSON.parse(document.getElementById('arena-copy')?.textContent ?? 'null');
export const game = archive?.report.game ?? (new URL(location.href).searchParams.get('game') === 'tank' ? 'tank' : 'snake01');
export const tank = game === 'tank';
export const title = tank ? '坦克大战' : '贪吃蛇';
export const capacity = tank ? TANK_MAX_SEATS : MAX_REPLAY_PLAYERS;
export const maps = tank ? TANK_ARENAS : SNAKE_BOARDS;
export const timeoutLabels = {
  native: '按游戏原规则', draw: '超时存活队判平',
  remaining: tank ? '按剩余坦克数' : '按存活蛇总长度', destroyed: '按全队击杀数',
};
export const unit = tank ? '帧' : '回合';
export const base = AGENT_LAB_API.root + '/' + ARENA_ROUTE + '/' + game;
export const el = id => document.getElementById(id);
export const dateText = value => new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
export const clock = ms => [Math.floor(Math.ceil(ms / 1000) / 60), Math.ceil(ms / 1000) % 60].map(v => String(v).padStart(2, '0')).join(':');
export const stateLabel = { ready: '等待开赛', coding: '编程中', playing: '对局中', queued: '排队中', finished: '已完赛', resuming: '恢复中', paused: '已暂停', failed: '未提交' };
export const branch = { upper: '胜者组', lower: '败者组', final: '决赛', reset: '决胜局' };

export function block(cls, ...items) {
  const box = node('div', cls);
  box.append(...items);
  return box;
}

export function select(values, selected, onChange, label) {
  const picker = node('select');
  for (const [value, text] of Object.entries(values)) picker.add(new Option(text, value));
  picker.value = String(selected);
  if (onChange) picker.onchange = () => onChange(picker.value);
  if (label) picker.setAttribute('aria-label', label);
  return picker;
}

export function input(value, onChange, min, max, placeholder = '') {
  const field = node('input');
  field.value = value ?? '';
  field.placeholder = placeholder;
  if (min !== undefined) {
    field.type = 'number';
    field.min = min;
    field.max = max;
    field.required = true;
  }
  field.oninput = () => onChange(field.type === 'number' ? field.valueAsNumber : field.value);
  return field;
}

export function label(name, field, cls) {
  const item = node('label', cls);
  item.append(node('span', '', name), field);
  return item;
}

export function notice(text = '') {
  el('notice').textContent = text;
  el('notice').hidden = !text;
}

/** 独立复盘按需解压一局或一个版本，代码只显示为文本，所有数据都来自当前文件。 */
async function unpack(data) {
  if (typeof data !== 'string') throw new Error('复盘文件中缺少这一项');
  if (!window.DecompressionStream) throw new Error('请在支持 gzip 解压的新版浏览器打开');
  const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

async function localRequest(path) {
  const url = new URL(path, 'https://archive.invalid');
  const [, id, endpoint, key] = url.pathname.split('/');
  if (id !== archive.report.id) throw new Error('比赛编号不符');
  if (!endpoint) return archive.report;
  if (endpoint === 'replays') return JSON.parse(await unpack(archive.replays[key]));
  if (endpoint === 'source') {
    const hash = url.searchParams.get('hash') || archive.report.runs.find(r => r.id === key)?.hash;
    return { hash, source: await unpack(archive.sources[hash]) };
  }
  throw new Error('离线复盘仅支持查阅');
}

export async function request(path = '', body, signal) {
  if (archive) return localRequest(path);
  const response = await fetch(base + path, {
    signal, ...(body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || '暂时无法读取赛事');
  return data;
}

/** 复盘文件只在用户点击时下载。 */
export function download(data, filename) {
  const link = node('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function linkBlob(link, data, filename) {
  if (link.href.startsWith('blob:')) URL.revokeObjectURL(link.href);
  link.href = URL.createObjectURL(new Blob([data], { type: 'text/plain;charset=utf-8' }));
  link.download = filename;
  link.hidden = false;
}

export function person(match, i) { return match.entrants[i]?.name ?? '系统 Bot'; }
export function versionLabel(match, r) { return person(match, r.player) + ' · ' + (match.stages[r.stage].name || '第 ' + (r.stage + 1) + ' 阶段')
  + (r.afterRound ? ' · 第 ' + r.afterRound + ' 轮后' : ''); }

/** 新局、录像和历史详情均按登录用户单独请求，响应文本全部以文本节点展示。 */
export function detail(text, content, open = false) {
  const item = node('details');
  item.open = open;
  item.append(node('summary', '', text), content);
  return item;
}
