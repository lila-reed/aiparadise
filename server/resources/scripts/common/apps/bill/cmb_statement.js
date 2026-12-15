/** 招商银行 PDF 交易流水解析器，不依赖 PDF.js。 */
import { BANK_TITLE, CURRENCY, DIRECTION, POSTED_STATUS } from './bill_sources.js';
import { reportIssue } from './bill_issues.js';

/** 招行六列表格的列名与标准起始横坐标，单位为 PDF 点。 */
const HEADERS = [
  ['记账日期', 36], ['货币', 99], ['交易金额', 156],
  ['联机余额', 235], ['交易摘要', 308], ['对手信息', 418],
];
const COLUMN_TOLERANCE = 8;
const ROW_TOLERANCE = 9;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2})?$/;

/** 校验日期并保留原始日期或日期时间格式。 */
function parseTime(value, pageNumber) {
  const normalized = value.trim().replace('T', ' ');
  if (!DATE_PATTERN.test(value.trim())) throw new Error(`第 ${pageNumber} 页存在无效交易日期：${value}`);
  const [datePart, timePart] = normalized.split(' ');
  const [year, month, day] = datePart.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`第 ${pageNumber} 页存在无效交易日期：${value}`);
  }
  if (timePart) {
    const [hour, minute, second] = timePart.split(':').map(Number);
    if (hour > 23 || minute > 59 || second > 59) throw new Error(`第 ${pageNumber} 页存在无效交易时间：${value}`);
  }
  return normalized;
}

/** 把带可选人民币符号和千分位的金额精确转成分。 */
function parseMoney(value, pageNumber, label) {
  const normalized = value.trim().replace(/[￥¥元]/g, '').replace(/\s/g, '');
  const match = /^([+-]?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) throw new Error(`第 ${pageNumber} 页${label}格式无效：${value}`);
  const cents = Number(match[2].replaceAll(',', '')) * 100 + Number((match[3] || '').padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) throw new Error(`第 ${pageNumber} 页${label}超出安全整数范围`);
  return { cents, sign: match[1] === '-' ? -1 : 1 };
}

/** 规范化 PDF 文本项并按表格列坐标归类。 */
function prepareItems(page) {
  if (!Array.isArray(page)) throw new Error('无效的招商银行流水页数据');
  return page.filter(item => item && typeof item.str === 'string' && Array.isArray(item.transform))
    .map(item => ({ text: item.str.trim(), x: Number(item.transform[4]), y: Number(item.transform[5]) }))
    .filter(item => item.text && Number.isFinite(item.x) && Number.isFinite(item.y));
}

/** 要求每页都含有坐标正确的中文表头。 */
function validateHeader(items, pageNumber) {
  const ys = [];
  const anchors = [];
  for (const [name, x] of HEADERS) {
    const item = items.find(candidate => candidate.text === name && Math.abs(candidate.x - x) <= COLUMN_TOLERANCE);
    if (!item) throw new Error(`第 ${pageNumber} 页不是支持的招商银行交易流水表格`);
    ys.push(item.y);
    anchors.push(item.x);
  }
  if (Math.max(...ys) - Math.min(...ys) > 4) throw new Error(`第 ${pageNumber} 页表头位置无效`);
  return { anchors, headerY: ys.reduce((sum, y) => sum + y, 0) / ys.length };
}

/** 根据列的 x 坐标查找对应字段。 */
function columnFor(x, anchors) {
  for (let index = 0; index < anchors.length - 1; index += 1) {
    if (x < (anchors[index] + anchors[index + 1]) / 2) return index;
  }
  return anchors.length - 1;
}

/** 招行对手账号可能在同一行或另起一行。按名字汇总，尾号只用于区分不同流水。 */
function parseCounterparty(value) {
  const text = value.trim();
  const account = /(?:^|[\s,，:：;；|｜-]+)(?:账号[:：]?\s*)?([\d*](?:[ -]?[\d*]){7,})$/.exec(text)
    ?? /([\d*]{10,})$/.exec(text);
  const name = account ? text.slice(0, account.index) : text;
  return {
    /** 汇总和筛选的交易对象名称，消除 PDF 自动换行引入的中文间空格。 */
    counterparty: name.trim().replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, ''),
    /** 对手账号尾号，不参与本方银行卡匹配。 */
    counterpartyLast4: account ? account[1].replace(/[ -]/g, '').slice(-4) : '',
  };
}

/** 解析招商银行 PDF.js 每页 textContent.items，返回规范化账单记录。 */
export function parseCmbStatement(pages, options = {}) {
  if (!Array.isArray(pages) || pages.length === 0) throw new Error('无效的招商银行流水：没有页面');
  const result = [];
  let accountLast4 = '';

  pages.forEach((page, pageIndex) => {
    const pageNumber = pageIndex + 1;
    let items;
    let header;
    try {
      items = prepareItems(page);
      header = validateHeader(items, pageNumber);
    } catch (error) {
      if (pageIndex === 0 || !options.onIssue) throw error;
      reportIssue(options, `第 ${pageNumber} 页`, error, '', false);
      return;
    }
    const { anchors, headerY } = header;
    if (pageIndex === 0) {
      const text = items.filter(item => item.y > headerY).map(item => item.text).join('').replace(/\s+/g, '');
      if (!text.includes(BANK_TITLE.CMB)) throw new Error('首页缺少招商银行交易流水标题');
      const account = /账号[:：]?[\d*]{6,15}(\d{4})(?!\d)/.exec(text);
      if (account) accountLast4 = account[1];
    }

    const body = items.filter(item => item.y < headerY);
    const dateItems = body.filter(item => Math.abs(item.x - anchors[0]) <= COLUMN_TOLERANCE && /^\d{4}[-/]/.test(item.text));
    const currencies = body.filter(item => Math.abs(item.x - anchors[1]) <= COLUMN_TOLERANCE && /^[A-Z]{3}$/.test(item.text));
    if (!options.onIssue && (!dateItems.length || currencies.length !== dateItems.length)) {
      throw new Error(`第 ${pageNumber} 页存在没有有效日期或币种的记录`);
    }
    // 用币种补定位损坏日期的行。日期和币种均损坏时，检查同一基线的金额与余额，避免把页脚作为交易。
    const orphanCurrencies = currencies.filter(item => !dateItems.some(date => Math.abs(date.y - item.y) <= ROW_TOLERANCE));
    const rowAnchors = [...dateItems, ...orphanCurrencies];
    if (options.onIssue) {
      const balances = body.filter(item => columnFor(item.x, anchors) === 3 && /\d/.test(item.text));
      for (const item of body) {
        if (columnFor(item.x, anchors) !== 2 || !/\d/.test(item.text)) continue;
        if (rowAnchors.some(anchor => Math.abs(item.y - anchor.y) <= ROW_TOLERANCE)) continue;
        if (balances.some(balance => Math.abs(item.y - balance.y) <= ROW_TOLERANCE)) rowAnchors.push(item);
      }
    }
    const rows = rowAnchors.map(item => ({ y: item.y, cells: HEADERS.map(() => []) }))
      .sort((a, b) => b.y - a.y);
    if (!rows.length) {
      reportIssue(options, `第 ${pageNumber} 页`, new Error('没有可识别的交易行'));
      return;
    }

    for (let index = 1; index < rows.length; index += 1) {
      const gap = rows[index - 1].y - rows[index].y;
      if (gap < 18 || gap > 34) {
        const issue = new Error(`第 ${pageNumber} 页交易行间距异常，可能有缺失或损坏的记录`);
        if (!options.onIssue) throw issue;
        reportIssue(options, `第 ${pageNumber} 页第 ${index + 1} 笔附近`, issue, '', true);
      }
    }

    for (const item of body) {
      const row = rows.reduce((nearest, candidate) => Math.abs(candidate.y - item.y) < Math.abs(nearest.y - item.y) ? candidate : nearest, rows[0]);
      if (Math.abs(row.y - item.y) > ROW_TOLERANCE) continue;
      const column = columnFor(item.x, anchors);
      row.cells[column].push(item);
    }

    for (const [index, row] of rows.entries()) {
      const cellText = row.cells.map(cell => cell.sort((a, b) => b.y - a.y || a.x - b.x).map(item => item.text).join(' ').trim());
      const [dateText, currency, amountText, balanceText, description, counterpartyText] = cellText;
      try {
        const time = parseTime(dateText, pageNumber);
        if (currency !== CURRENCY.CNY) throw new Error(`货币必须为 ${CURRENCY.CNY}`);
        if (!amountText || !balanceText || !description) throw new Error('交易行字段缺失');
        const amount = parseMoney(amountText, pageNumber, '交易金额');
        const balance = parseMoney(balanceText, pageNumber, '联机余额');
        const signedAmount = amount.cents * amount.sign;
        const direction = signedAmount > 0 ? DIRECTION.INCOME : signedAmount < 0 ? DIRECTION.EXPENSE : DIRECTION.NEUTRAL;
        result.push({
          time,
          category: description,
          description,
          direction,
          amountCents: amount.cents,
          balanceCents: balance.cents * balance.sign,
          currency,
          ...parseCounterparty(counterpartyText),
          accountLast4,
          paymentMethod: accountLast4 ? `招商银行（尾号${accountLast4}）` : '招商银行',
          status: POSTED_STATUS,
          orderId: '',
          merchantOrderId: '',
          note: '',
          pageNumber,
        });
      } catch (error) {
        const safeFields = [dateText, currency, amountText, balanceText, description, parseCounterparty(counterpartyText).counterparty];
        reportIssue(options, `第 ${pageNumber} 页第 ${index + 1} 笔`, error, safeFields);
      }
    }
  });
  if (result.length === 0) throw new Error('无效的招商银行流水：没有交易记录');
  return result;
}
