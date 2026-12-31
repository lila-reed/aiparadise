import { PORTAL_CONFIG_PATH } from '../../../common/portal.js';
import { TANK_RULES } from '../../../common/games/tank/tank_engine.js';

/** 阵营编号贯穿地图、席位、赛程和积分榜。 */
export const TEAMS = Object.freeze([
  { name: '红队', color: '#ff6a50', dark: '#ae3825' },
  { name: '蓝队', color: '#55befd', dark: '#1f609f' },
  { name: '黄队', color: '#ffcb4e', dark: '#a86c10' },
  { name: '绿队', color: '#61e1a0', dark: '#278555' },
  { name: '紫队', color: '#c29efa', dark: '#7748a4' },
  { name: '粉队', color: '#ff90bb', dark: '#aa436f' },
]);

/** 使用统一 24 单位线图标，不依赖图标字体或外部资源。 */
const ICONS = {
  book: 'M3 4q5-2 9 1 4-3 9-1v15q-5-2-9 1-4-3-9-1zM12 5v15',
  trophy: 'M7 3h10v6a5 5 0 0 1-10 0zM7 5H3v2a5 5 0 0 0 5 5m9-7h4v2a5 5 0 0 1-5 5m-4 2v6m-5 1h10',
  tune: 'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 4v4h4V4zM13 10v4h4v-4zM7 16v4h4v-4z',
  play: 'M6 3v18l14-9z',
  pause: 'M8 4v16M16 4v16',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
  download: 'M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5',
  dice: 'M4 3h16l1 1v16l-1 1H4l-1-1V4zM8 8h.2M12 12h.2M16 16h.2M8 16h.2M16 8h.2',
  close: 'm6 6 12 12M6 18 18 6',
  expand: 'M3 9V3h6M15 3h6v6M3 15v6h6m6 0h6v-6',
  sound: 'M4 9h4l5-5v16l-5-5H4zM16 8q4 4 0 8M19 5q7 7 0 14',
  silent: 'M3 9h4l5-5v16l-5-5H3zM16 9l6 6m0-6-6 6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  repeat: 'M3 11a9 9 0 1 1 3 8M3 4v7h7',
  history: 'M3 11a9 9 0 1 1 3 8M3 4v7h7m2-4v5l4 2',
  crosshair: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M2 12h5m10 0h5M12 2v5m0 10v5',
  tank: 'M4 13h15l3 3-3 4H5l-3-4zM6 13l1-6h7l2 6m-2-4 7-3M7 16.5h.2m4.7 0h.2m4.7 0h.2',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6M14 3l-4 18',
  plus: 'M12 4v16M4 12h16',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  check: 'm4 12 5 5L20 6',
};

/** 图标路径仅从本地常量选择。 */
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'symbol');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[name]);
  if (name === 'play') path.setAttribute('fill', 'currentColor');
  if (name === 'pause') path.setAttribute('stroke-width', '4');
  svg.append(path);
  return svg;
}

/** 生成纯文本节点，选手昵称和模型输出不解析为 HTML。 */
export function node(tag, className = '', text = '') {
  const item = document.createElement(tag);
  item.className = className;
  item.textContent = text;
  return item;
}

export const element = id => document.getElementById(id);

/** 把物理帧换算为比赛计时器。 */
export function clockText(ticks, round = Math.ceil) {
  const seconds = round(ticks / TANK_RULES.tickRate);
  return [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':');
}

/** 切换选中状态，原生按钮可使用 Tab 和空格操作。 */
export function selectChoice(group, value) {
  for (const button of group.querySelectorAll('[data-value]')) {
    button.setAttribute('aria-pressed', String(button.dataset.value === String(value)));
  }
}

/** 只显示服务器已启用的关联页面，门户加载失败不影响本地对战。 */
export function setupTankPage() {
  for (const slot of document.querySelectorAll('[data-icon]')) slot.replaceWith(icon(slot.dataset.icon));
  for (const emblem of document.querySelectorAll('.emblem')) emblem.append(icon('tank'));
  fetch(PORTAL_CONFIG_PATH).then(response => response.json()).then(({ enabledPlugins }) => {
    for (const link of document.querySelectorAll('[data-plugin]')) link.hidden = !enabledPlugins.includes(link.dataset.plugin);
  }).catch(() => {});
}
