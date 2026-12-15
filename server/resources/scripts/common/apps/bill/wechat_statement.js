import { DIRECTION, UNCATEGORIZED } from './bill_sources.js';
import { normalizeTime, parseAmountCents } from './alipay_csv.js';
import { reportIssue, reportRowIssue } from './bill_issues.js';

const PLACEHOLDER = '/';
const WECHAT_DIRECTIONS = [DIRECTION.INCOME, DIRECTION.EXPENSE, PLACEHOLDER];

/** 微信流水表必须包含的列名。 */
const REQUIRED_COLUMNS = Object.freeze([
  '交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)', '支付方式', '当前状态', '交易单号', '商户单号', '备注',
]);
/** 一天包含的秒数。 */
const SECONDS_PER_DAY = 86400;
/** Excel 1900 日期系统相对于 Unix epoch 的天数偏移。 */
const EXCEL_1900_EPOCH_DAYS = 25569;
/** Excel 1904 日期系统相对于 Unix epoch 的天数偏移。 */
const EXCEL_1904_EPOCH_DAYS = 24107;

/** 统一转换表格单元格文本，并清除微信流水用斜杠表示的占位值。 */
function getCellText(row, columns, name) {
  const index = columns.get(name);
  if (index === undefined || index >= row.length || row[index] === null || row[index] === undefined) return '';
  const value = String(row[index]).trim();
  return value === PLACEHOLDER ? '' : value;
}

/** 将 Excel 日期序号或账单时间文本规范为 YYYY-MM-DD HH:mm:ss。 */
function normalizeWeChatTime(value, line, date1904) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`数据错误：第 ${line} 行，交易时间 Excel 日期序号无效`);
    }
    const epochDays = date1904 ? EXCEL_1904_EPOCH_DAYS : EXCEL_1900_EPOCH_DAYS;
    const seconds = Math.round((value - epochDays) * SECONDS_PER_DAY);
    const date = new Date(seconds * 1000);
    if (!Number.isFinite(date.getTime())) {
      throw new Error(`数据错误：第 ${line} 行，交易时间 Excel 日期序号超出范围`);
    }
    return date.toISOString().slice(0, 19).replace('T', ' ');
  }
  if (typeof value !== 'string' || value.trim() === '' || value.trim() === PLACEHOLDER) {
    throw new Error(`数据错误：第 ${line} 行，交易时间缺失或格式无效`);
  }
  return normalizeTime(value.trim(), line);
}

/** 将数值或人民币符号金额转换为精确的分。 */
function normalizeWeChatAmount(value, line) {
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new Error(`数据错误：第 ${line} 行，金额格式无效`);
  }
  const amount = String(value).trim().replace(/[¥￥\s]/g, '');
  if (!amount || amount === PLACEHOLDER) throw new Error(`数据错误：第 ${line} 行，金额缺失`);
  return parseAmountCents(amount, line);
}

/**
 * 解析 SheetJS 以 header:1、raw:true、defval:'' 读取的微信支付流水表。
 * @param {unknown[][]} rows 工作表二维数组。
 * @param {{date1904?: boolean, onIssue?: Function}} [options] 日期系统和诊断回调。
 * @returns {object[]} 按表格顺序排列、字段与支付宝流水解析结果一致的交易记录。
 */
export function parseWeChatStatement(rows, options = {}) {
  const { date1904 = false } = options;
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('无效文件：微信流水工作表为空');
  if (typeof date1904 !== 'boolean') throw new Error('无效参数：date1904 必须是布尔值');

  let headerIndex = -1;
  let columns;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (!Array.isArray(row)) continue;
    const candidate = new Map();
    row.forEach((cell, columnIndex) => {
      const name = cell === null || cell === undefined ? '' : String(cell).trim();
      if (name && !candidate.has(name)) candidate.set(name, columnIndex);
    });
    if (REQUIRED_COLUMNS.every(name => candidate.has(name))) {
      headerIndex = index;
      columns = candidate;
      break;
    }
  }
  if (headerIndex < 0) throw new Error('无效文件：未找到包含微信流水必需列的表头');

  const result = [];
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index];
    if (!Array.isArray(row) || row.every(cell => cell === null || cell === undefined || String(cell).trim() === '')) continue;
    const line = index + 1;
    const timeCell = row[columns.get('交易时间')];
    const rawDirection = row[columns.get('收/支')];
    const directionCell = rawDirection === null || rawDirection === undefined ? '' : String(rawDirection).trim();
    const amountCell = row[columns.get('金额(元)')];
    try {
      if (timeCell === undefined || timeCell === null || directionCell === '' || amountCell === undefined || amountCell === null || String(amountCell).trim() === '') throw new Error('缺少必需的交易时间、收/支或金额');
      if (!WECHAT_DIRECTIONS.includes(directionCell)) throw new Error('收/支值无效');
      const time = normalizeWeChatTime(timeCell, line, date1904);
      const amountCents = normalizeWeChatAmount(amountCell, line);
      const category = getCellText(row, columns, '交易类型');
      if (!category) reportIssue(options, `第 ${line} 行`, new Error('交易类型为空，已归入“未分类”'), row, true);
      result.push({
        time,
        category: category || UNCATEGORIZED,
        counterparty: getCellText(row, columns, '交易对方'),
        description: getCellText(row, columns, '商品'),
        direction: directionCell === PLACEHOLDER ? DIRECTION.NEUTRAL : directionCell,
        amountCents,
        paymentMethod: getCellText(row, columns, '支付方式'),
        status: getCellText(row, columns, '当前状态'),
        orderId: getCellText(row, columns, '交易单号'),
        merchantOrderId: getCellText(row, columns, '商户单号'),
        note: getCellText(row, columns, '备注'),
      });
    } catch (error) {
      reportRowIssue(options, line, error, row);
    }
  }
  if (result.length === 0) throw new Error(`无效文件：第 ${headerIndex + 1} 行表头后没有交易记录`);
  return result;
}
