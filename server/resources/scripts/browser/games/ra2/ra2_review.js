import { RA2_COUNTRIES } from '../../../common/games/ra2/ra2_protocol.js';
import { button, clock, node, table } from './ra2_ui.js';
import { createField } from './ra2_field.js';

const EVENT_NAMES = {
  'production:placed': '建成', 'production:delivered': '生产', 'unit:destroyed': '损失',
  'unit:deployed': '部署', 'player:defeated': '出局', 'building:captured': '占领', 'building:sold': '出售',
  'building:infiltrated': '渗透', 'ability:launched': '发动技能', 'ability:impact': '技能生效',
  'bridge:collapsed': '桥梁坍塌', rejected: '指令被拒',
};
const EVENTS_PER_PAGE = 60;
const REJECTION_NAMES = {
  EXIT_BLOCKED: '出厂受阻', NO_WEAPON: '无适用武器', INVALID_TARGET: '目标无效', INVALID_ACTOR: '行动单位无效',
};

function playerLabel(names, index) { return (index + 1) + 'P ' + names[index]; }

/** 选手和事件分类独立筛选，点击事件帧可跳到不早于该帧的第一次采样。 */
function filter(title, entries, change) {
  const select = node('select');
  select.setAttribute('aria-label', title);
  select.add(new Option(title, ''));
  for (const [value, name] of entries) select.add(new Option(name, value));
  select.onchange = change;
  return select;
}

/** 按席位归并相同拒单，直接定位一类问题，不需要逐页翻过重复指令。 */
function rejectionList(events, names, orders, select) {
  const groups = names.map(() => new Map());
  let count = 0;
  for (const event of events) {
    const reasons = groups[event.player - 1];
    if (!reasons || event.kind !== 'rejected' || !event.reason) continue;
    reasons.set(event.reason, (reasons.get(event.reason) ?? 0) + 1);
    count++;
  }
  const list = node('details', 'rejection-list');
  list.hidden = !count;
  list.append(node('summary', '', '被拒指令 ' + count + ' 条 · 按原因筛选'));
  groups.forEach((reasons, i) => {
    if (!reasons.size) return;
    const row = node('div', 'links');
    row.append(node('strong', '', playerLabel(names, i)));
    for (const [reason, total] of [...reasons].sort((a, b) => b[1] - a[1])) {
      const label = REJECTION_NAMES[reason] ?? reason;
      const item = button(label + ' × ' + total, () => select(i + 1, reason));
      item.title = reason;
      row.append(item);
    }
    list.append(row);
    for (const group of orders.filter(g => g.player === i + 1 && (g.actor || g.target))) {
      const units = [group.actor || '未知单位', group.target].filter(Boolean).join(' → ');
      list.append(node('p', 'minor', units + ' · ' + (REJECTION_NAMES[group.reason] ?? group.reason)
        + ' × ' + group.count + ' · 首次 ' + group.firstTick + ' 帧'));
    }
  });
  return list;
}

/** 只读服务器核对过的战报投影，复盘不运行选手代码也不请求引擎。 */
export function renderRa2Review(host, names, { summary, samples, events, commandCount, board, rejectedOrders = [] }) {
  const slider = node('input', 'frame');
  slider.type = 'range';
  slider.min = '0';
  slider.max = String(samples.length - 1);
  slider.value = slider.max;
  slider.setAttribute('aria-label', '选择录像采样帧');
  const label = node('strong');
  const controls = node('div', 'row frame-controls');
  const back = button('上一采样帧', () => step(-1));
  const forward = button('下一采样帧', () => step(1));
  controls.append(back, label, forward);
  const field = createField(board, names, summary.roster);
  const stats = node('div', 'scroll');
  const troops = node('div');
  const timeline = node('ol', 'timeline');
  const range = node('span', 'minor');
  const page = node('div', 'row');
  let offset = 0, visible = events;
  const tools = node('div', 'row event-tools');
  const seat = filter('全部选手', names.map((_, i) => [i + 1, playerLabel(names, i)]), applyFilters);
  const kinds = new Set(events.map(e => e.kind));
  const kind = filter('全部事件', [...kinds].map(key => [key, EVENT_NAMES[key] || key]), applyFilters);
  const reasons = new Set(events.filter(e => e.kind === 'rejected' && e.reason).map(e => e.reason));
  const reason = filter('全部拒单原因', [...reasons].map(key => [key, REJECTION_NAMES[key] ?? key]), applyFilters);
  reason.hidden = true;
  const rejected = rejectionList(events, names, rejectedOrders, (player, code) => {
    seat.value = String(player);
    kind.value = 'rejected';
    reason.value = code;
    applyFilters();
  });
  tools.append(node('h3', '', '关键事件'), seat, kind, reason);
  function applyFilters() {
    reason.hidden = kind.value !== 'rejected';
    if (reason.hidden) reason.value = '';
    visible = events.filter(e => (!seat.value || e.player === Number(seat.value)) && (!kind.value || e.kind === kind.value)
      && (!reason.value || e.reason === reason.value));
    drawEvents(0);
  }
  function step(delta) {
    slider.value = String(Number(slider.value) + delta);
    drawFrame(true);
  }
  const prev = button('上一页', () => drawEvents(Math.max(0, offset - EVENTS_PER_PAGE)));
  const next = button('下一页', () => drawEvents(offset + EVENTS_PER_PAGE));
  page.append(prev, range, next);
  function drawEvents(start) {
    offset = start;
    const end = Math.min(offset + EVENTS_PER_PAGE, visible.length);
    range.textContent = visible.length ? (offset + 1) + '–' + end + ' / ' + visible.length : '没有匹配的事件';
    prev.disabled = !offset;
    next.disabled = end >= visible.length;
    timeline.replaceChildren(...visible.slice(offset, end).map(event => {
      const line = node('li');
      const text = [playerLabel(names, event.player - 1), EVENT_NAMES[event.kind] || event.kind, event.unit,
        event.reason, event.sequence === undefined ? '' : '指令 #' + event.sequence,
        event.x === undefined ? '' : '(' + event.x + ', ' + event.y + ')'].filter(Boolean).join(' · ');
      const jump = button(event.tick + ' 帧', () => {
        const index = samples.findIndex(sample => sample.tick >= event.tick);
        slider.value = String(index < 0 ? samples.length - 1 : index);
        drawFrame(false);
        controls.scrollIntoView({ block: 'start' });
      });
      line.append(jump, node('span', '', text));
      return line;
    }));
    timeline.scrollTop = 0;
  }
  function drawFrame(sync) {
    const sample = samples[Number(slider.value)];
    back.disabled = slider.value === slider.min;
    forward.disabled = slider.value === slider.max;
    field?.draw(sample);
    label.textContent = '第 ' + sample.tick + ' / ' + summary.tick + ' 帧 · 游戏时间 ' + clock(sample.tick / summary.tickRate);
    slider.setAttribute('aria-valuetext', label.textContent);
    const output = sample.players.map(() => ({ structures: 0, units: 0 }));
    for (const event of events) {
      if (event.tick >= sample.tick) continue;
      const row = output[event.player - 1];
      if (!row) continue;
      if (event.kind === 'production:placed') row.structures++;
      if (event.kind === 'production:delivered') row.units++;
    }
    stats.replaceChildren(table(['选手', '国家', '资金', '累计收入', '供电 / 需求', '击杀', '建造', '生产'],
      sample.players.map((p, i) => [playerLabel(names, i), RA2_COUNTRIES[summary.roster[i].country] ?? summary.roster[i].country,
        p.credits, p.income, p.supply + ' / ' + p.demand, p.kills,
        output[i].structures, output[i].units])));
    troops.replaceChildren(...sample.players.map((p, i) => {
      const units = Object.entries(p.units).map(([id, count]) => id + ' ×' + count).join('  ');
      return node('p', 'minor', playerLabel(names, i) + ' · ' + (units || '无在场单位'));
    }));
    if (sync) {
      const i = visible.findIndex(event => event.tick >= sample.tick);
      drawEvents(Math.max(0, Math.min(visible.length - EVENTS_PER_PAGE, i < 0 ? visible.length : i - 2)));
    }
  }
  slider.oninput = () => drawFrame(true);
  host.replaceChildren(node('p', 'minor', '种子 ' + summary.seed + ' · ' + commandCount + ' 条输入 · 拖动进度条或选择事件，查看对应的采样帧。'),
    controls, slider, ...(field ? [field.host] : []), stats, troops, node('div', 'division'), rejected, tools, timeline, page);
  drawFrame(true);
}
