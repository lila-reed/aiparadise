import { el, game, tank, title } from './ui.js';
import { enabledPlugins } from '../auth/plugins.js';

const single = new URL(location.href).searchParams.get('mode') === 'single';
document.body.dataset.game = game;
document.title = title + (single ? ' · 单场赛' : ' · 多阶段赛') + ' · AI Paradise';
el('arena-title').textContent = 'AI 编程赛';
if (!tank) el('engine-theme').href = '../css/snake01.css';
el('local').href = game + '.html';
el('local').hidden = true;
enabledPlugins().then(plugins => { el('local').hidden = !plugins.has(game); }).catch(() => {});
for (const link of document.querySelectorAll('a[data-game]')) {
  if (single) link.href += '&mode=single';
  if (link.dataset.game === game) link.setAttribute('aria-current', 'page');
}
el('staged').href = '?game=' + game;
el('single').href = '?game=' + game + '&mode=single';
el(single ? 'single' : 'staged').setAttribute('aria-current', 'page');

/** 单场沿用原有的对局、历史和录像协议。只装载选中项目的模板，避免与多阶段播放器的控件重名。 */
async function openSingle() {
  const response = await fetch(tank ? 'tank_match.html' : 'snake01.match.html');
  if (!response.ok) throw new Error('无法读取单场赛配置，请刷新重试。');
  const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
  const content = document.importNode(doc.getElementById('single-match').content, true);
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = tank ? '../css/tank_match.css' : '../css/snake_match.css';
  document.head.append(style);
  const header = document.querySelector('.arena-head');
  const bar = document.createElement('div');
  bar.className = 'arena-shell single-bar';
  bar.append(header);
  document.body.classList.add('single');
  document.body.replaceChildren(el('user-bar-host'), bar, content);
  if (tank) await import('../games/tank/tank_match_page.js');
  else await import('../games/snake01/snake_match.js');
}

(single ? openSingle() : import('./page.js')).catch(error => {
  const warning = document.createElement('p');
  warning.setAttribute('role', 'alert');
  warning.textContent = '赛事加载失败。' + error.message;
  document.querySelector('.arena-head').after(warning);
});
