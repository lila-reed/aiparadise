import { CURRENCY, PERIOD } from '../../../common/apps/bill/bill_sources.js';
import { DATE_LOCALE } from './bill_config.js';
import { DIRECTION, sortCounterparties } from '../../../common/apps/bill/bill_summary.js';
import { categoryRanking, formatTradeTime, money, SERIES, trendLayout } from './charts.js';
import { UNKNOWN_PARTY } from './bill_filters.js';
import { pdfPages } from './pdf_pages.js';

const WIDTH = 840;
const HEIGHT = 1188;
const SCALE = 2.5;
const LEFT = 44;
const RIGHT = WIDTH - LEFT;
const END = HEIGHT - 72;
const LIMIT = 100;
const INK = '#372636';
const MUTED = '#705e6a';
const PINK = '#a43963';
const PALE = '#fcf0f5';
const COLORS = { income: '#2265ae', expense: '#bf3564', internal: '#966010', neutral: '#576680', balance: '#734599' };

/** 标出每个区块的独立筛选范围。 */
function scope({ startDate, endDate, categories, counterparties, direction }) {
  return [startDate || '不限起日', '至', endDate || '不限止日', ' · ', direction || '全部收支',
    categories.length ? ' · 已选 ' + categories.length + ' 个分类' : '',
    counterparties.length ? ' · 已选 ' + counterparties.length + ' 个对象' : ''].join(' ');
}

/** 在固定纸张宽度绘制完整时间轴，避免导出受屏幕尺寸影响。 */
function plot(ctx, text, { trend, direction, granularity }) {
  const daily = granularity === PERIOD.DAY;
  const series = direction ? [direction] : [DIRECTION.EXPENSE, DIRECTION.INCOME];
  text('收支走势', LEFT, 324, 21, INK, true);
  text(daily ? '按日' : '按月', 149, 324, 15, MUTED);
  series.forEach((name, i) => text('●  ' + name, RIGHT - 98 * i, 324, 15, COLORS[SERIES[name]], true, 'right'));
  if (!trend.length) return text('当前范围暂无交易', WIDTH / 2, 452, 16, MUTED, false, 'center');
  ctx.save();
  ctx.translate(LEFT + 20, 352);
  const { x, y, left, right, step, indices, amounts, labels, span } =
    trendLayout(trend, series, daily, RIGHT - LEFT - 20, 210, 72);
  for (let tick = 0; tick <= 4; tick++) {
    const value = tick * step;
    ctx.fillStyle = '#ede5ea';
    ctx.fillRect(left, y(value), right - left, 1);
    text(String(value / 100), left - 9, y(value), 14, MUTED, false, 'right', left + 10);
  }
  for (const label of labels) text(label.text, x(label.index), 202, 14, MUTED, false, 'center');
  for (const name of series) {
    const key = SERIES[name];
    ctx.strokeStyle = COLORS[key];
    ctx.lineWidth = span > 120 ? 1.6 : 2.6;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const i of indices) ctx.lineTo(x(i), y(amounts.get(i)?.[key + 'Cents'] ?? 0));
    ctx.stroke();
    if (span < 40) {
      ctx.fillStyle = '#fff';
      for (const [i, row] of amounts) {
        ctx.beginPath();
        ctx.arc(x(i), y(row[key + 'Cents']), 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

/** 重用一张高分辨率画布，逐页编码，避免同时持有所有页面的像素。 */
export async function renderReport(report) {
  const { currency, charts, parties, minimum, totals, ranking, groups, categories } = report;
  const date = new Date().toLocaleDateString(DATE_LOCALE);
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH * SCALE;
  canvas.height = HEIGHT * SCALE;
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.scale(SCALE, SCALE);
  ctx.textBaseline = 'middle';
  const pages = [];
  let cursor;
  const amount = cents => money(cents, currency);

  /** 缩放特别长的金额，防止跨列。 */
  function text(value, x, y, size = 16, color = INK, bold = false, align = 'left', width = RIGHT - LEFT) {
    ctx.font = (bold ? '600 ' : '') + size + 'px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(String(value), x, y, width);
  }

  /** 绘制背景或金额条。 */
  function box(x, y, width, height, color) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, width, height);
  }

  /** 页眉标明币种，页脚标明生成日期及页码。 */
  function startPage() {
    box(0, 0, WIDTH, HEIGHT, '#fff');
    box(LEFT, 40, 6, 27, PINK);
    text('账单分析', LEFT + 17, 53, 26, INK, true);
    text(currency === CURRENCY.USD ? '美元  /  USD' : '人民币元  /  CNY', RIGHT, 54, 16, PINK, true, 'right');
    box(LEFT, END + 8, RIGHT - LEFT, 1, '#e9dbe2');
    text('AI Paradise    /    ' + date, LEFT, END + 32, 14, MUTED);
    text('第 ' + (pages.length + 1) + ' 页', RIGHT, END + 32, 14, MUTED, false, 'right');
    cursor = 105;
  }

  /** 一页绘制完成后再异步压缩。 */
  async function finishPage() {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.94));
    if (!blob) throw new Error('无法生成报告图像');
    pages.push(new Uint8Array(await blob.arrayBuffer()));
  }

  startPage();
  text(scope(charts) + '   ·   共 ' + totals.count + ' 笔', LEFT, 98, 16, MUTED);
  for (const [index, key, title] of [[0, 'income', '总收入'], [1, 'expense', '总支出'], [2, 'balance', '收支结余']]) {
    const x = LEFT + 254 * index;
    box(x, 128, 244, 99, ['#eef5fe', PALE, '#f5f1fc'][index]);
    text(title + (index < 2 ? '   ' + totals[key + 'Count'] + ' 笔' : ''), x + 15, 153, 16, COLORS[key]);
    text(amount(totals[key + 'Cents']), x + 15, 194, 25, COLORS[key], true, 'left', 214);
  }
  text('内部转账  ' + totals.internalCount + ' 笔  ' + amount(totals.internalCents) +
    '      不计收支  ' + totals.neutralCount + ' 笔  ' + amount(totals.neutralCents) +
    '      已抵扣退款  ' + amount(totals.refundCents), LEFT, 260, 16, MUTED);
  plot(ctx, text, report);
  cursor = 612;

  /** 分页时重复标题、统计口径和表头，至少预留一行数据。 */
  async function table(title, note, columns, rows, height, draw) {
    let index = 0;
    do {
      if (cursor + 90 + height > END) {
        await finishPage();
        startPage();
      }
      text(title + (index ? '（续）' : ''), LEFT, cursor, 21, INK, true);
      text(note, LEFT, cursor + 29, 15, MUTED);
      box(LEFT, cursor + 49, RIGHT - LEFT, 36, PALE);
      for (const [label, x, align] of columns) text(label, x, cursor + 67, 15, PINK, true, align);
      cursor += 85;
      if (!rows.length) {
        text('没有符合条件的记录', LEFT + 10, cursor + 28, 16, MUTED);
        cursor += 48;
      }
      while (index < rows.length && cursor + height <= END) {
        if (index % 2) box(LEFT, cursor, RIGHT - LEFT, height, '#fcf9fb');
        text(index + 1, 70, cursor + height / 2, 15, MUTED, false, 'center');
        draw(rows[index++], cursor + height / 2);
        cursor += height;
      }
    } while (index < rows.length);
    cursor += 45;
  }

  const { rows, field, sum, series } = categoryRanking(categories, ranking);
  await table('分类排行  /  ' + ranking + '   ·   ' + rows.length + ' 类', scope(charts),
    [['排名', 70, 'center'], ['分类', 105], ['金额', 684, 'right'], ['占比', 784, 'right']],
    rows, 42, (row, y) => {
      text(row.key, 105, y, 16, INK, false, 'left', 255);
      box(378, y - 5, 132, 10, PALE);
      box(378, y - 5, 132 * row[field] / rows[0][field], 10, COLORS[series]);
      text(amount(row[field]), 684, y, 16, INK, true, 'right', 160);
      text((row[field] / sum * 100).toFixed(1) + '%', 784, y, 15, MUTED, false, 'right');
    });

  /** 长名称拆成两行，为主要分类留出独立空间。 */
  function partyName(name, y) {
    ctx.font = '600 16px "Segoe UI", "Microsoft YaHei", sans-serif';
    const chars = Array.from(name);
    if (ctx.measureText(name).width <= 224) {
      text(name, 105, y - 13, 16, INK, true, 'left', 224);
      return;
    }
    const middle = Math.ceil(chars.length / 2);
    text(chars.slice(0, middle).join(''), 105, y - 21, 15, INK, true, 'left', 224);
    text(chars.slice(middle).join(''), 105, y - 2, 15, INK, true, 'left', 224);
  }

  const eligible = sortCounterparties(groups.filter(group => group.totalCents > minimum));
  const top = eligible.slice(0, LIMIT);
  await table('交易对象汇总   ·   交易额 > ' + amount(minimum) + '   ·   列出 ' + top.length + ' / ' + eligible.length + ' 个',
    scope(parties) + '   ·   交易额含内部转账和不计收支',
    [['排名', 70, 'center'], ['交易对象 / 主要分类', 105], ['笔数', 382, 'right'], ['收入', 510, 'right'],
      ['支出', 643, 'right'], ['交易额', 784, 'right']],
    top, 74, (row, y) => {
      partyName(row.key || UNKNOWN_PARTY, y);
      const preview = row.byCategory.slice(0, 2).map(item => item.key).join('、');
      text(preview + (row.byCategory.length > 2 ? ' 等' : ''), 105, y + 20, 14, MUTED, false, 'left', 263);
      const flows = [];
      if (row.internalCount) flows.push('内部转账 ' + amount(row.internalCents));
      if (row.neutralCount) flows.push('不计收支 ' + amount(row.neutralCents));
      const topY = y - (flows.length ? 21 : 13);
      text(row.count, 382, topY, 15, INK, false, 'right', 46);
      text(amount(row.incomeCents), 510, topY, 16, COLORS.income, false, 'right', 120);
      text(amount(row.expenseCents), 643, topY, 16, COLORS.expense, false, 'right', 125);
      text(amount(row.totalCents), 784, topY, 16, INK, true, 'right', 133);
      if (flows.length) text(flows.join('    '), 784, y, 14, MUTED, false, 'right', 390);
      text('最近交易  ' + formatTradeTime(row.lastTime), 784, y + (flows.length ? 21 : 14), 14, MUTED, false, 'right', 390);
    });
  await finishPage();
  return pdfPages(pages, canvas.width, canvas.height);
}
