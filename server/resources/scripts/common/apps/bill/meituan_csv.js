/** 美团账单 CSV 解析器，支持浏览器和 Node.js 标准 API。 */

import { CSV_DIRECTIONS, MEITUAN_TRANSACTION } from './bill_sources.js';
import { decodeInput, readCsvRecords, normalizeTime, parseAmountCents } from './alipay_csv.js';
import { reportIssue, reportRowIssue } from './bill_issues.js';

/** 美团账单表头中用于识别文件的字段。 */
const REQUIRED_COLUMNS = Object.freeze([
  '交易创建时间', '交易成功时间', '交易类型', '订单标题', '收/支', '支付方式',
  '订单金额', '实付金额', '交易单号', '商家单号', '备注',
]);

/**
 * @typedef {object} MeituanTransaction
 * @property {string} time 交易成功时间，格式为 YYYY-MM-DD HH:mm:ss。
 * @property {string} createdTime 交易创建时间，格式为 YYYY-MM-DD HH:mm:ss。
 * @property {string} category 账单分类。
 * @property {string} counterparty 从订单标题提取的交易对方。
 * @property {string} description 原始订单标题。
 * @property {string} direction 原始收/支类型。
 * @property {number} amountCents 实付金额，单位为分。
 * @property {string} paymentMethod 支付方式。
 * @property {string} status 原始交易类型。
 * @property {string} orderId 交易单号。
 * @property {string} merchantOrderId 商家单号。
 * @property {string} note 原始备注；值为 / 时清空。
 * @property {string} transactionType 原始交易类型。
 */

/** 按表头定位美团账单，跳过文件开头的说明行。 */
function findHeaderStart(text) {
  let line = 0;
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    line += 1;
    const candidate = match[0];
    if (!candidate || !REQUIRED_COLUMNS.every(name => candidate.includes(name))) continue;
    try {
      const fields = readCsvRecords(candidate, line)[0]?.fields;
      if (!fields) continue;
      const columns = new Map(fields.map((name, index) => [name.trim(), index]));
      if (!REQUIRED_COLUMNS.every(name => columns.has(name))) continue;
      return { offset: match.index + candidate.length, line, columns, width: fields.length };
    } catch {
      // 说明行可能含引号；只有完整且有效的 CSV 表头才算匹配。
    }
  }
  return null;
}

/** 按表头读取一列；列不存在或记录缺列时返回空串。 */
function getColumn(fields, columns, name) {
  const index = columns.get(name);
  return index === undefined || index >= fields.length ? '' : fields[index].trim();
}

/** 从订单标题提取对方名称，清除订单辅助信息和订单编号。 */
function extractCounterparty(title) {
  if (title.includes('美团月付')) return '美团月付';
  return title
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/订单编号\s*[:：#-]?\s*\d*/g, '')
    .replace(/订单详情/g, '')
    .replace(/\d{6,}/g, '')
    .replace(/[\s\-‐‑‒–—_｜|·•:：,，;；/\\]+/g, ' ')
    .trim();
}

/**
 * 判断输入是否包含美团账单表头，供文件拖放时选择解析器。
 * @param {string|Uint8Array|ArrayBuffer} input 文件字节或已解码文本。
 */
export function isMeituanCsv(input) {
  try {
    const text = decodeInput(input);
    return text.trim() !== '' && findHeaderStart(text) !== null;
  } catch {
    return false;
  }
}

/**
 * 解析美团交易明细 CSV。
 * @param {string|Uint8Array|ArrayBuffer} input 文件字节或已解码文本。
 * @param {{onIssue?: Function}} [options] 可选的诊断回调。
 * @returns {MeituanTransaction[]} 按文件顺序排列的交易明细。
 */
export function parseMeituanCsv(input, options = {}) {
  const text = decodeInput(input);
  if (text.trim() === '') throw new Error('无效文件：CSV 内容为空');
  const headerStart = findHeaderStart(text);
  if (!headerStart) throw new Error('无效文件：未找到美团账单表头');
  const records = readCsvRecords(text.slice(headerStart.offset), headerStart.line + 1, options);
  const result = [];

  for (const record of records) {
    const fields = record.fields;
    if (fields.every(value => value.trim() === '')) continue;
    if (fields.slice(headerStart.width).some(value => value.trim())) {
      reportRowIssue(options, record.line, new Error('列数超过表头，请检查逗号和引号'), fields);
      continue;
    }
    const createdTimeValue = getColumn(fields, headerStart.columns, '交易创建时间');
    const timeValue = getColumn(fields, headerStart.columns, '交易成功时间');
    const transactionType = getColumn(fields, headerStart.columns, '交易类型');
    const description = getColumn(fields, headerStart.columns, '订单标题');
    const direction = getColumn(fields, headerStart.columns, '收/支');
    const amountValue = getColumn(fields, headerStart.columns, '实付金额').replace(/^[¥￥]\s*/, '');
    try {
      if (!createdTimeValue || !timeValue || !transactionType || !description || !direction || !amountValue) throw new Error('缺少必需的交易时间、类型、标题、收/支或实付金额');
      if (!Object.values(MEITUAN_TRANSACTION).includes(transactionType)) throw new Error('交易类型无效');
      if (!CSV_DIRECTIONS.includes(direction)) throw new Error('收/支值无效');
      const isRepayment = transactionType === MEITUAN_TRANSACTION.REPAYMENT;
      const time = normalizeTime(timeValue, record.line);
      const createdTime = normalizeTime(createdTimeValue, record.line);
      const amountCents = parseAmountCents(amountValue, record.line);
      const counterparty = extractCounterparty(description);
      if (!counterparty) reportIssue(options, `第 ${record.line} 行`, new Error('无法从订单标题中识别交易对象，保留为空对象'), fields, true);
      const note = getColumn(fields, headerStart.columns, '备注');
      result.push({
        time,
        createdTime,
        category: isRepayment ? '美团还款' : '美团支出',
        counterparty,
        description,
        direction,
        amountCents,
        paymentMethod: getColumn(fields, headerStart.columns, '支付方式'),
        status: transactionType,
        orderId: getColumn(fields, headerStart.columns, '交易单号'),
        merchantOrderId: getColumn(fields, headerStart.columns, '商家单号'),
        note: note === '/' ? '' : note,
        transactionType,
      });
    } catch (error) {
      reportRowIssue(options, record.line, error, fields);
    }
  }
  if (result.length === 0) throw new Error(`无效文件：第 ${headerStart.line} 行表头后没有交易记录`);
  return result;
}
