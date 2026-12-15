/** 中国银行信用卡 PDF.js 账单文字项解析器。 */

import { parseAmountCents } from './alipay_csv.js';
import { BANK_TITLE, CURRENCY, DIRECTION, POSTED_STATUS } from './bill_sources.js';
import { reportIssue } from './bill_issues.js';

const TRADE_X = 53;
const POSTING_X = 147;
const CARD_X = 242;
const DESCRIPTION_MIN_X = 290;
const DESCRIPTION_MAX_X = 400;
const DEPOSIT_MIN_X = 400;
const DEPOSIT_MAX_X = 480;
const EXPENSE_MIN_X = 490;
const EXPENSE_MAX_X = 570;
const X_TOLERANCE = 10;
const DATE_RE = /^(\d{1,2})\/(\d{1,2})$/;
const ROW_TOLERANCE = 3;
const SUMMARY_OFFSET = 55;
const SUMMARY_TOLERANCE = 8;
const CURRENCY_HEADINGS = [
  { currency: CURRENCY.CNY, pattern: /人民币账户交易明细|RMB\s*Transaction\s*Detailed\s*List/i },
  { currency: CURRENCY.USD, pattern: /美元账户交易明细|USD\s*Transaction\s*Detailed\s*List/i },
];
const TABLE_HEADER = /交易描述|Transaction Date/i;

/** 读取 PDF.js 文本项，丢弃没有有效坐标的内容。 */
function prepareItems(page) {
  if (!Array.isArray(page)) throw new Error('无效的中国银行信用卡账单页数据');
  return page.filter(item => item && typeof item.str === 'string' && Array.isArray(item.transform))
    .map(item => ({ text: item.str.trim(), x: Number(item.transform[4]), y: Number(item.transform[5]) }))
    .filter(item => item.text && Number.isFinite(item.x) && Number.isFinite(item.y))
    .sort((a, b) => b.y - a.y || a.x - b.x);
}

/** 金额所在列决定方向，只接受非负的金额。 */
function parseMoney(text, pageNumber) {
  const normalized = text.replace(/^(?:[￥¥$]|人民币|美元)?\s*\+?/, '').replace(/(?:美元|元)$/, '');
  try {
    return parseAmountCents(normalized, pageNumber);
  } catch {
    throw new Error('第 ' + pageNumber + ' 页金额格式无效或超出范围');
  }
}

/** 从首页账单标题读取账单年月。 */
function readStatementMonth(allItems) {
  const titleText = allItems.flat().map(item => item.text).join('').replace(/\s+/g, '');
  if (!titleText.includes(BANK_TITLE.BOC)) throw new Error('缺少中国银行信用卡账单标题');
  const match = /账单[（(](\d{4})年(\d{1,2})月[）)]/.exec(titleText);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) throw new Error('中国银行信用卡账单年月格式无效');
  return { year: Number(match[1]), month: Number(match[2]) };
}

/** 交易月份比账单月份晚时属于上年。记账日跨过十二月时进到下一年。 */
function statementDate(text, reference, pageNumber, posting = false) {
  const match = DATE_RE.exec(text);
  if (!match) throw new Error(`第 ${pageNumber} 页存在无效交易日期`);
  const month = Number(match[1]);
  const day = Number(match[2]);
  const delta = posting ? Number(month < reference.month) : -Number(month > reference.month);
  const year = reference.year + delta;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`第 ${pageNumber} 页存在无效交易日期：${text}`);
  }
  return { date: date.toISOString().slice(0, 10), year, month };
}

/** 上下两行描述可能分列交易日基线上方 10 点和下方 3 点。 */
function cleanDescription(items, y) {
  return items.filter(item => item.x >= DESCRIPTION_MIN_X && item.x < DESCRIPTION_MAX_X &&
    item.y <= y + 11 && item.y >= y - 4).map(item => item.text).join('');
}

/** 信用卡存入列包括还款和退款，只有还款作为内部转账。 */
function classify(description, isDeposit) {
  if (!isDeposit) return /年费/.test(description) ? '年费' : '信用卡消费';
  if (/退款|退货|撤销|冲正/.test(description)) return '信用卡退款';
  if (/BOCNET|还款|偿还/i.test(description)) return '信用卡还款';
  return '信用卡入账';
}

/** 存入和支出分列在交易描述右侧。 */
function isAmountColumn(item) {
  return (item.x >= DEPOSIT_MIN_X && item.x <= DEPOSIT_MAX_X) ||
    (item.x >= EXPENSE_MIN_X && item.x <= EXPENSE_MAX_X);
}

/** 从同一基线读取日期、尾号和唯一的金额列，另行拼接折行的商户描述。 */
function parseTransaction(items, line, anchor, statement, currency, pageNumber) {
  const posted = line.find(item => Math.abs(item.x - POSTING_X) <= X_TOLERANCE);
  const tail = line.find(item => Math.abs(item.x - CARD_X) <= X_TOLERANCE);
  const trade = statementDate(anchor.text, statement, pageNumber);
  const posting = statementDate(posted?.text ?? '', trade, pageNumber, true);
  if (posting.date < trade.date || posting.year > statement.year ||
      (posting.year === statement.year && posting.month > statement.month)) {
    throw new Error(`第 ${pageNumber} 页银行记账日与交易日或账单月份不符`);
  }
  const amounts = line.filter(isAmountColumn);
  if (amounts.length !== 1) throw new Error(`第 ${pageNumber} 页每笔交易必须且只能有一项存入或支出金额`);
  const amountCents = parseMoney(amounts[0].text, pageNumber);
  const description = cleanDescription(items, anchor.y);
  if (!description) throw new Error(`第 ${pageNumber} 页交易描述缺失`);
  const isDeposit = amounts[0].x <= DEPOSIT_MAX_X;
  const category = classify(description, isDeposit);
  const direction = category === '信用卡还款' ? DIRECTION.INTERNAL : isDeposit ? DIRECTION.INCOME : DIRECTION.EXPENSE;
  const accountLast4 = /^\d{4}$/.test(tail?.text) ? tail.text : '';
  return {
    time: trade.date, postingDate: posting.date, currency, amountCents, category, direction, pageNumber,
    counterparty: description.replace(/(?:CHN|GBR)$/i, '').trim(), description, accountLast4,
    paymentMethod: accountLast4 ? `中国银行信用卡(${accountLast4})` : '中国银行信用卡',
    status: POSTED_STATUS, orderId: '', merchantOrderId: '', note: '',
  };
}

/** 用日期列和日期外形定位交易，具体日历值在解析时校验。 */
function isTradeDate(item) {
  return Math.abs(item.x - TRADE_X) <= X_TOLERANCE && /\d+\s*\/\s*\d+/.test(item.text);
}

/** 记账日只能辅助定位坏行，不能代替交易日。 */
function isPostingDate(item) {
  return Math.abs(item.x - POSTING_X) <= X_TOLERANCE && DATE_RE.test(item.text);
}

/** 汇总表在明细上方。记录待核金额，待无表头续页全部读完后再核账。 */
function readSummary(items, label, currency, pageNumber) {
  const expense = label.text.includes('支出');
  const value = items.find(item => item.x >= (expense ? 145 : 255) && item.x <= (expense ? 205 : 315) &&
    Math.abs(item.y - (label.y - SUMMARY_OFFSET)) <= SUMMARY_TOLERANCE);
  if (!value) return null;
  return {
    pageNumber, currency, label: expense ? '支出' : '存入', key: expense ? 'expense' : 'deposit',
    expected: parseMoney(value.text, pageNumber),
  };
}

/** 解析中国银行信用卡 PDF.js 每页 textContent.items。 */
export function parseBocStatement(pages, options = {}) {
  if (!Array.isArray(pages) || !pages.length) throw new Error('无效的中国银行信用卡账单：没有页面');
  const pageItems = pages.map(prepareItems);
  const statement = readStatementMonth(pageItems);
  const result = [];
  const totals = { CNY: { expense: 0, deposit: 0 }, USD: { expense: 0, deposit: 0 } };
  const summaryChecks = [];
  let activeCurrency = '';
  let sawTableHeader = false;

  pageItems.forEach((items, pageIndex) => {
    const pageNumber = pageIndex + 1;
    let transactionNumber = 0;
    // 每页按从上到下的阅读顺序处理。币种标题可能单独出现在上一页底部。
    for (const item of items) {
      const header = CURRENCY_HEADINGS.find(entry => entry.pattern.test(item.text));
      if (header) {
        activeCurrency = header.currency;
        continue;
      }
      if (/账户交易明细|Transaction Detailed List/i.test(item.text)) {
        activeCurrency = '';
        reportIssue(options, `第 ${pageNumber} 页`, new Error('不支持的信用卡账户币种，仅支持人民币和美元'), item.text);
        continue;
      }
      if (TABLE_HEADER.test(item.text)) sawTableHeader = true;
      if (activeCurrency && /本期支出金额|本期存入金额/.test(item.text)) {
        try {
          const check = readSummary(items, item, activeCurrency, pageNumber);
          if (check) summaryChecks.push(check);
        } catch (error) {
          if (!options.onIssue) throw error;
          reportIssue(options, `第 ${pageNumber} 页 ${activeCurrency} 汇总`, error, item.text, true);
        }
      }
      const isTrade = isTradeDate(item);
      const diagnose = options.onIssue && sawTableHeader;
      const isPosting = diagnose && isPostingDate(item);
      const isCard = diagnose && Math.abs(item.x - CARD_X) <= X_TOLERANCE && /^\d{4}$/.test(item.text);
      if (!isTrade && !isPosting && !isCard) continue;
      const line = items.filter(candidate => Math.abs(candidate.y - item.y) <= ROW_TOLERANCE);
      if (!isTrade && line.some(isTradeDate)) continue;
      // 两个日期都坏了时，只用卡号列和金额列确认这里有一笔被跳过的交易。
      if (isCard && (line.some(isPostingDate) || !line.some(isAmountColumn))) continue;
      const location = `第 ${pageNumber} 页第 ${++transactionNumber} 笔`;
      let row;
      try {
        if (!activeCurrency) throw new Error('缺少人民币或美元账户标题');
        if (!isTrade) throw new Error('交易日缺失或无效');
        row = parseTransaction(items, line, item, statement, activeCurrency, pageNumber);
      } catch (error) {
        const safeFields = line.filter(candidate => Math.abs(candidate.x - CARD_X) > X_TOLERANCE)
          .map(candidate => candidate.text);
        reportIssue(options, location, error, safeFields);
        continue;
      }
      result.push(row);
      totals[activeCurrency][row.direction === DIRECTION.EXPENSE ? 'expense' : 'deposit'] += row.amountCents;
    }
  });
  if (!sawTableHeader) throw new Error('账单缺少交易明细表头');
  if (!result.length) throw new Error('无效的中国银行信用卡账单：没有交易记录');
  for (const check of summaryChecks) {
    const actual = totals[check.currency][check.key];
    if (actual !== check.expected) {
      const issue = new Error(`第 ${check.pageNumber} 页 ${check.currency} ${check.label}合计不匹配：明细 ${actual} 分，汇总 ${check.expected} 分`);
      if (!options.onIssue) throw issue;
      reportIssue(options, `第 ${check.pageNumber} 页 ${check.currency} ${check.label}汇总`, issue, '', true);
    }
  }
  return result;
}
