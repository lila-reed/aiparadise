import { CURRENCY, PERIOD } from '../../../common/apps/bill/bill_sources.js';
import { DIRECTION } from '../../../common/apps/bill/bill_summary.js';

const FORMATTERS = Object.fromEntries(Object.values(CURRENCY).map(currency => [
  currency, new Intl.NumberFormat('zh-CN', { style: 'currency', currency }),
]));
let displayCurrency = CURRENCY.CNY;

/** 切换当前视图的货币符号和图表单位，不做汇率换算。 */
export function setDisplayCurrency(currency) {
  displayCurrency = currency;
}
const CENTS_PER_YUAN = 100;
const SVG_NS = 'http://www.w3.org/2000/svg';
const DAY_MS = 86400000;
const GRID_COUNT = 4;
const LABEL_GAP = 46;
const trend = document.getElementById('trend');

/** 汇总字段与图表颜色的对应关系。 */
export const SERIES = {
  [DIRECTION.EXPENSE]: 'expense',
  [DIRECTION.INCOME]: 'income',
  [DIRECTION.NEUTRAL]: 'neutral',
  [DIRECTION.INTERNAL]: 'internal',
};

/** 仅补充显示提示，保留有明确记录的零点时间。 */
export function formatTradeTime(time) {
  return /^\d{4}-\d{2}-\d{2}$/.test(time) ? time + ' 时间不详' : time;
}

/** 将分转换为本地化货币文本。 */
export function money(cents, currency = displayCurrency) {
  return FORMATTERS[currency].format(cents / CENTS_PER_YUAN);
}

/** 创建图表标签，分类文本只写入 textContent。 */
function label(parent, text, className = '') {
  const node = document.createElement('span');
  node.className = className;
  node.textContent = text;
  parent.append(node);
  return node;
}

/** 返回当前方向全部有金额的分类。 */
export function categoryRanking(categories, direction) {
  const series = SERIES[direction];
  const field = series + 'Cents';
  const rows = categories.filter(row => row[field] > 0).sort((a, b) => b[field] - a[field]);
  const sum = rows.reduce((total, row) => total + row[field], 0);
  return { series, field, rows, sum };
}

/** 横向柱长相对最大分类，百分比为该类型下所有分类的金额占比。 */
export function renderBars(categories, direction, onSelect) {
  const host = document.getElementById('bars');
  host.replaceChildren();
  const { series, field, rows, sum } = categoryRanking(categories, direction);
  if (!sum) label(host, '暂无' + direction + '金额', 'empty');
  for (const row of rows) {
    const button = document.createElement('button');
    button.className = series;
    button.title = '筛选分类 · ' + row.key;
    button.onclick = () => onSelect(row.key);
    const category = label(button, '', 'category');
    const separator = row.key.lastIndexOf(' · ');
    if (separator < 0) category.textContent = row.key;
    else {
      label(category, row.key.slice(0, separator));
      label(category, row.key.slice(separator + 3), 'category-source');
    }
    const track = label(button, '', 'track');
    label(track, '').style.width = row[field] / rows[0][field] * 100 + '%';
    label(button, money(row[field]));
    label(button, (row[field] / sum * 100).toFixed(1) + '%', 'ratio');
    host.append(button);
  }
  host.scrollTop = 0;
}

/** 构造 SVG 图元。 */
function svg(parent, tag, attrs, text = '') {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.textContent = text;
  parent.append(node);
  return node;
}

/** 日历序号使无交易的月份和日期也占据等宽位置。 */
function periodNumber(key, daily) {
  if (daily) return Date.parse(key) / DAY_MS;
  const [year, month] = key.split('-').map(Number);
  return year * 12 + month - 1;
}

/** 由时间轴的位置还原账单日期。 */
function periodLabel(value, daily) {
  if (daily) return new Date(value * DAY_MS).toISOString().slice(0, 10);
  return Math.floor(value / 12) + '-' + String(value % 12 + 1).padStart(2, '0');
}

/** 选择以分计的整齐刻度。 */
function gridStep(max) {
  const rough = Math.max(1, max / GRID_COUNT);
  const unit = 10 ** Math.floor(Math.log10(rough));
  return Math.ceil(rough / unit) * unit;
}

/** 屏幕与 PDF 共用日历轴、空档补零和金额刻度。 */
export function trendLayout(rows, series, daily, width, height, gap = LABEL_GAP) {
  const amounts = new Map(rows.map(row => [periodNumber(row.key, daily), row]));
  const first = periodNumber(rows[0].key, daily);
  const last = periodNumber(rows.at(-1).key, daily);
  const max = rows.reduce((peak, row) => Math.max(peak, ...series.map(key => row[SERIES[key] + 'Cents'])), 0);
  const step = gridStep(max || CENTS_PER_YUAN * GRID_COUNT);
  const top = 12;
  const bottom = height - 28;
  const left = Math.max(32, String(step * GRID_COUNT / CENTS_PER_YUAN).length * 8 + 14);
  const right = width - 22;
  const span = last - first;
  const x = index => left + (right - left) * (span ? (index - first) / span : 0.5);
  const y = cents => bottom - (bottom - top) * cents / (step * GRID_COUNT);
  const labels = [];
  const ticks = Math.min(span, Math.max(1, Math.floor((right - left) / gap)));
  const sameYear = rows[0].key.slice(0, 4) === rows.at(-1).key.slice(0, 4);
  for (let i = 0; i <= ticks; i++) {
    const index = first + Math.round(span * i / (ticks || 1));
    const date = periodLabel(index, daily);
    const text = daily ? date.slice(5).replace('-', '/') : sameYear ? Number(date.slice(5)) + '月' : date.slice(2).replace('-', '/');
    labels.push({ index, text });
  }
  // 长时间无交易时只画空档的首尾两个零点，避免为每个空白日创建节点。
  const indices = new Set();
  for (const index of amounts.keys()) {
    if (index > first) indices.add(index - 1);
    indices.add(index);
    if (index < last) indices.add(index + 1);
  }
  return { left, right, top, bottom, step, x, y, span, amounts, first, last, indices, labels };
}

/** 绘制等距自然日或月折线，空档回到零。 */
function drawTrend(rows, series, daily) {
  trend.replaceChildren();
  if (!rows.length) {
    label(trend, '暂无交易记录', 'empty');
    return;
  }
  const width = trend.clientWidth;
  const height = trend.clientHeight;
  const { left, right, top, bottom, step, x, y, span, amounts, first, last, indices, labels } =
    trendLayout(rows, series, daily, width, height);
  const plot = svg(trend, 'svg', { width, height, role: 'img', 'aria-label': '收支走势，单位为' + displayCurrency });
  for (let i = 0; i <= GRID_COUNT; i++) {
    const value = i * step;
    const dy = y(value);
    svg(plot, 'line', { x1: left, y1: dy, x2: right, y2: dy });
    svg(plot, 'text', { x: left - 9, y: dy + 4, 'text-anchor': 'end' }, value / CENTS_PER_YUAN);
  }
  for (const { index, text } of labels) {
    svg(plot, 'text', { x: x(index), y: height - 4, 'text-anchor': 'middle' }, text);
  }

  const defs = svg(plot, 'defs', {});
  for (const name of series) {
    const key = SERIES[name];
    const color = `var(--${key})`;
    const valueAt = index => amounts.get(index)?.[key + 'Cents'] ?? 0;
    const coords = [...indices].map(index => `${x(index)},${y(valueAt(index))}`).join(' ');
    const fill = svg(defs, 'linearGradient', { id: key + '-fill', x1: 0, y1: 0, x2: 0, y2: 1 });
    svg(fill, 'stop', { offset: 0, 'stop-color': color, 'stop-opacity': 0.13 });
    svg(fill, 'stop', { offset: 1, 'stop-color': color, 'stop-opacity': 0 });
    if (span) svg(plot, 'polygon', { points: `${left},${bottom} ${coords} ${right},${bottom}`, fill: `url(#${key}-fill)` });
    svg(plot, 'polyline', { points: coords, stroke: color, fill: 'none', 'stroke-width': 2.5 });
    if (span < (right - left) / 14) {
      for (const index of amounts.keys()) {
        svg(plot, 'circle', { cx: x(index), cy: y(valueAt(index)), r: 3.5, stroke: color, fill: 'white', 'stroke-width': 2 });
      }
    }
  }

  const tooltip = label(trend, '', 'tooltip');
  const marker = svg(plot, 'line', { y1: top, y2: bottom, class: 'marker' });
  let active = first;
  /** 移动指针或用方向键查看选定日期的精确值。 */
  function show(index) {
    active = Math.min(last, Math.max(first, index));
    marker.setAttribute('x1', x(active));
    marker.setAttribute('x2', x(active));
    marker.style.visibility = 'visible';
    tooltip.hidden = false;
    tooltip.textContent = periodLabel(active, daily);
    for (const name of series) {
      label(tooltip, name + '  ' + money(amounts.get(active)?.[SERIES[name] + 'Cents'] ?? 0), SERIES[name]);
    }
    tooltip.style.left = Math.max(0, Math.min(width - tooltip.offsetWidth, x(active) - tooltip.offsetWidth / 2)) + 'px';
  }
  /** 指针离开时收起浮层。 */
  function hide() {
    marker.style.visibility = 'hidden';
    tooltip.hidden = true;
  }
  hide();
  plot.setAttribute('tabindex', '0');
  plot.onpointerdown = plot.onpointermove = event => {
    const offset = event.clientX - plot.getBoundingClientRect().left - left;
    show(first + Math.round(offset * span / (right - left)));
  };
  plot.onpointerleave = hide;
  plot.onfocus = () => show(active);
  plot.onblur = hide;
  plot.onkeydown = event => {
    if (event.key === 'ArrowRight') show(active + 1);
    if (event.key === 'ArrowLeft') show(active - 1);
    if (event.key === 'Escape') hide();
  };
}

let resizeObserver;
/** 更新图例和趋势，在图表宽度改变时按实际像素重绘。 */
export function renderTrend(rows, granularity, direction) {
  const series = direction ? [direction] : [DIRECTION.EXPENSE, DIRECTION.INCOME];
  const legend = document.getElementById('legend');
  legend.replaceChildren();
  for (const name of series) label(legend, name, SERIES[name]);
  label(legend, displayCurrency === CURRENCY.USD ? '单位：美元' : '单位：人民币元');
  resizeObserver?.disconnect();
  resizeObserver = new ResizeObserver(() => drawTrend(rows, series, granularity === PERIOD.DAY));
  resizeObserver.observe(trend);
}
