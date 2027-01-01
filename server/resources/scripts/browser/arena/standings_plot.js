import { teamPlacements } from '../../common/games/shared/tournament_melee.js';
import { block, button, node, person } from './ui.js';

const SVG = 'http://www.w3.org/2000/svg';
const SERIES = ['#5de3c3', '#ffc976', '#75afff', '#eb94ce', '#ae9bff', '#d7e78b', '#eb7963', '#8cd6ef',
  '#c3c0bc', '#d683fe', '#a2cf6f', '#f7ab93'];
const WIDTH = 640, HEIGHT = 142, LEFT = 38, RIGHT = WIDTH - 14, TOP = 13, BOTTOM = HEIGHT - 23;

function shape(name, attrs, text) {
  const item = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attrs)) item.setAttribute(key, value);
  if (text !== undefined) item.textContent = text;
  return item;
}

/** 排名赛没有轮空奖励，直接按已结算的名次分绘制累计曲线。选手颜色按报名编号固定。 */
export function standingsPlot(match, games, inspect) {
  const lines = new Map();
  let max = 1;
  for (const g of games) {
    const place = teamPlacements(g, match.stages[g.stageIndex].placementPoints);
    for (const p of g.players) if (!lines.has(p)) lines.set(p, []);
    for (const [p, points] of lines) {
      const seat = g.players.indexOf(p);
      const value = (points.at(-1)?.value || 0) + (seat < 0 ? 0 : place.get(g.teams[seat]).points);
      points.push({ value, index: g.index });
      max = Math.max(value, max);
    }
  }
  const chart = shape('svg', { viewBox: '0 0 ' + WIDTH + ' ' + HEIGHT, role: 'img', 'aria-label': '逐局累计积分，横轴为正式赛局序' });
  const x = index => LEFT + (RIGHT - LEFT) * (index - games[0].index + 1) / games.length;
  const y = score => BOTTOM - (BOTTOM - TOP) * score / max;
  const text = { 'font-size': '12', fill: 'currentColor' };
  for (const v of new Set([max, Math.floor(max / 2), 0])) {
    chart.append(shape('line', { x1: LEFT, y1: y(v), x2: RIGHT, y2: y(v), stroke: 'currentColor', opacity: '.23' }),
      shape('text', { ...text, x: LEFT - 7, y: y(v) + 4, 'text-anchor': 'end' }, v));
  }
  const stride = Math.max(1, Math.ceil(games.length / 10));
  for (const [i, g] of games.entries()) {
    if (i && games[i - 1].stageIndex !== g.stageIndex) {
      const at = x(g.index - 1);
      chart.append(shape('line', { x1: at, y1: TOP, x2: at, y2: BOTTOM, stroke: 'currentColor', opacity: '.5', 'stroke-dasharray': '3 4' }));
    }
    if ((games.length - i - 1) % stride === 0) {
      chart.append(shape('text', { ...text, x: x(g.index), y: HEIGHT - 6, 'text-anchor': 'middle' }, g.index + 1));
    }
  }
  const legend = block('line chart-legend');
  const items = [];
  for (const [p, data] of [...lines].sort((a, b) => b[1].at(-1).value - a[1].at(-1).value)) {
    const color = SERIES[p % SERIES.length];
    const first = x(data[0].index - 1);
    const curve = shape('g', { stroke: color, fill: color });
    curve.append(shape('title', {}, person(match, p) + ' · ' + data.at(-1).value + ' 分'),
      shape('polyline', { points: first + ',' + BOTTOM + ' ' + data.map(d => x(d.index) + ',' + y(d.value)).join(' '),
        fill: 'none', 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    for (const d of data) if (games.length <= 24 || d === data.at(-1)) {
      const dot = shape('circle', { cx: x(d.index), cy: y(d.value), r: 3 });
      dot.append(shape('title', {}, person(match, p) + ' · 第 ' + (d.index + 1) + ' 局后 ' + d.value + ' 分'));
      curve.append(dot);
    }
    chart.append(curve);
    const key = button(person(match, p) + ' ' + data.at(-1).value, () => inspect(p), 'light chart-name');
    key.style.setProperty('--series', color);
    const focus = () => { for (const item of items) item.style.opacity = item === curve ? 1 : .17; };
    const clear = () => { for (const item of items) item.style.opacity = 1; };
    key.onpointerenter = key.onfocus = focus;
    key.onpointerleave = key.onblur = clear;
    items.push(curve);
    legend.append(key);
  }
  return block('arena-box trend', block('section-heading', node('h3', '', '积分走势'),
    node('small', 'dim', '按正式赛局序累计')), chart, legend);
}
