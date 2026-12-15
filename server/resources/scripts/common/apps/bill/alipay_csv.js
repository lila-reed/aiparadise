/** 支付宝账单 CSV 解析器：仅依赖浏览器和 Node.js 都提供的标准 API。 */

import { CSV_DIRECTIONS, UNCATEGORIZED } from './bill_sources.js';
import { reportIssue, reportRowIssue } from './bill_issues.js';

/** 支付宝 CSV 的必需字段名。 */
const REQUIRED_COLUMNS = Object.freeze(['交易时间', '交易分类', '收/支']);
/** 支付宝 CSV 的金额字段候选名。 */
const AMOUNT_COLUMN_NAMES = Object.freeze(['金额', '金额(元)', '金额（元）']);

/**
 * @typedef {object} AlipayTransaction
 * @property {string} time 账单本地交易时间，格式为 YYYY-MM-DD HH:mm:ss。
 * @property {string} category 交易分类。
 * @property {string} counterparty 交易对方名称，不包含对方账号列。
 * @property {string} description 商品说明。
 * @property {'收入'|'支出'|'不计收支'} direction 原始收支类型。
 * @property {number} amountCents 原始金额，单位为分。
 * @property {string} paymentMethod 收付款方式。
 * @property {string} status 交易状态。
 * @property {string} orderId 交易订单号，保留前导零。
 * @property {string} merchantOrderId 商家订单号，保留前导零。
 * @property {string} note 备注。
 */

/** 将支持的输入数据转换为文本，优先 UTF-8，UTF-8 无效时尝试 GB18030。 */
export function decodeInput(input) {
  if (typeof input === 'string') {
    return input.charCodeAt(0) === 0xFEFF ? input.slice(1) : input;
  }
  let bytes;
  if (input instanceof Uint8Array) {
    bytes = input;
  } else if (input instanceof ArrayBuffer) {
    bytes = new Uint8Array(input);
  } else {
    throw new Error('无效文件：输入必须是字符串、Uint8Array 或 ArrayBuffer');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030', { fatal: true }).decode(bytes);
    } catch {
      throw new Error('无效文件：文件编码不是有效的 UTF-8 或 GB18030');
    }
  }
}

/** 解析 CSV 字符流，保留每条记录在源文件中的起始行号。 */
export function readCsvRecords(text, startingLine = 1, options = {}) {
  /** 已解析出的 CSV 记录及其起始行号。 */
  const records = [];
  /** 当前 CSV 记录的字段值。 */
  let fields = [];
  /** 当前字段的文本缓冲区。 */
  let field = '';
  /** 当前字段是否位于双引号包围区内。 */
  let inQuotes = false;
  /** 当前字段的引号是否刚刚闭合。 */
  let quoteClosed = false;
  /** 当前记录的源文件起始行号。 */
  let recordLine = startingLine;
  let recordStart = 0;
  /** 当前字符所在的源文件行号。 */
  let line = startingLine;

  /** 完成当前字段和 CSV 记录。 */
  function finishRecord() {
    fields.push(field);
    records.push({ fields, line: recordLine });
    fields = [];
    field = '';
    quoteClosed = false;
  }

  /** 仅在 CSV 语法已损坏时按物理行恢复。正常带引号的换行仍按一条记录处理。 */
  function recover(end, error) {
    if (!options.onIssue) throw error;
    const lines = text.slice(recordStart, end).split(/\r\n?|\n/);
    reportIssue(options, `第 ${recordLine} 行`, error, lines[0]);
    // 未闭合引号可能吞入后续交易，仅恢复可独立解析、且随后通过业务校验的完整行。
    for (let i = 1; i < lines.length; i++) {
      const number = recordLine + i;
      try {
        records.push(...readCsvRecords(lines[i], number));
      } catch (reason) {
        reportIssue(options, `第 ${number} 行`, reason, lines[i]);
      }
    }
    fields = [];
    field = '';
    inQuotes = quoteClosed = false;
  }

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
          quoteClosed = true;
        }
      } else {
        field += char;
        if (char === '\n') line += 1;
        else if (char === '\r' && text[index + 1] !== '\n') line += 1;
      }
      continue;
    }

    if (quoteClosed && char === '\t') continue;
    if ((quoteClosed && ![',', '\r', '\n'].includes(char)) || (char === '"' && field.length)) {
      const reason = quoteClosed ? '引号后出现多余内容' : '引号位置无效';
      while (index < text.length && text[index] !== '\r' && text[index] !== '\n') index++;
      recover(index, new Error(`CSV 格式错误：第 ${recordLine} 行，${reason}`));
      if (text[index] === '\r' && text[index + 1] === '\n') index++;
      recordStart = index + 1;
      recordLine = ++line;
      continue;
    }
    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      fields.push(field);
      field = '';
      quoteClosed = false;
    } else if (char === '\n' || char === '\r') {
      finishRecord();
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      line += 1;
      recordLine = line;
      recordStart = index + 1;
    } else {
      field += char;
    }
  }
  if (inQuotes) recover(text.length, new Error(`CSV 格式错误：第 ${recordLine} 行，双引号未闭合`));
  if (fields.length > 0 || field.length > 0 || quoteClosed) finishRecord();
  return records;
}

/** 在任意说明行之后定位支付宝明细表头，避免说明文本影响 CSV 引号解析。 */
function findHeaderStart(text) {
  let line = 0;
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
    line++;
    const candidate = match[0];
    if (!REQUIRED_COLUMNS.every(name => candidate.includes(name))) continue;
    const fields = readCsvRecords(candidate, line)[0].fields;
    const columns = new Map(fields.map((name, index) => [name.trim(), index]));
    const amountName = AMOUNT_COLUMN_NAMES.find(name => columns.has(name));
    if (amountName && REQUIRED_COLUMNS.every(name => columns.has(name))) {
      return { offset: match.index + candidate.length, line, columns, amountName, width: fields.length };
    }
  }
  throw new Error('无效文件：未找到包含交易时间、交易分类、收/支和金额的表头');
}

/** 从一行记录按表头读取字段；可选列不存在或行内缺列时返回空串。 */
function getColumn(fields, columns, name) {
  const index = columns.get(name);
  return index === undefined || index >= fields.length ? '' : fields[index].trim();
}

/** 校验并规范化日期时间为 YYYY-MM-DD HH:mm:ss。 */
export function normalizeTime(value, line) {
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{1,2}):(\d{1,2})$/.exec(value.trim());
  if (!match) throw new Error(`数据错误：第 ${line} 行，交易时间格式无效`);
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  // 用 UTC 验证日历字段，避免运行环境时区改变原账单的日期。
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day ||
      hour > 23 || minute > 59 || second > 59) {
    throw new Error(`数据错误：第 ${line} 行，交易时间不是有效日期`);
  }
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

/** 将金额文本精确转换为非负分值安全整数。 */
export function parseAmountCents(value, line) {
  const normalized = value.trim();
  const match = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) throw new Error(`数据错误：第 ${line} 行，金额格式无效`);
  const cents = Number(match[1].replaceAll(',', '')) * 100 + Number((match[2] || '').padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) throw new Error(`数据错误：第 ${line} 行，金额超出安全范围`);
  return cents;
}

/**
 * 解析支付宝交易明细 CSV。
 * @param {string|Uint8Array|ArrayBuffer} input 文件字节或已解码文本。
 * @param {{onIssue?: Function}} [options] 可选的诊断回调。
 * @returns {AlipayTransaction[]} 按文件顺序排列的交易明细。
 */
export function parseAlipayCsv(input, options = {}) {
  const text = decodeInput(input);
  if (text.trim() === '') throw new Error('无效文件：CSV 内容为空');
  const headerStart = findHeaderStart(text);
  const records = readCsvRecords(text.slice(headerStart.offset), headerStart.line + 1, options);
  const columns = headerStart.columns;
  const amountColumn = headerStart.amountName;
  /** 已规范化的交易记录。 */
  const result = [];

  for (const record of records) {
    const fields = record.fields;
    if (fields.every((value) => value.trim() === '')) continue;
    if (fields.slice(headerStart.width).some(value => value.trim())) {
      reportRowIssue(options, record.line, new Error('列数超过表头，请检查逗号和引号'), fields);
      continue;
    }
    const timeValue = getColumn(fields, columns, '交易时间');
    const categoryValue = getColumn(fields, columns, '交易分类');
    const directionValue = getColumn(fields, columns, '收/支');
    const amountValue = getColumn(fields, columns, amountColumn);
    try {
      if (!timeValue || columns.get('交易分类') >= fields.length || !directionValue || !amountValue) throw new Error('缺少必需的交易时间、交易分类、收/支或金额');
      if (!CSV_DIRECTIONS.includes(directionValue)) throw new Error('收/支值无效');
      const time = normalizeTime(timeValue, record.line);
      const amountCents = parseAmountCents(amountValue, record.line);
      if (!categoryValue) reportIssue(options, `第 ${record.line} 行`, new Error('交易分类为空，已归入“未分类”'), fields, true);
      /** 按固定结构生成的一条交易记录。 */
      const row = {
        time,
        category: categoryValue || UNCATEGORIZED,
        counterparty: getColumn(fields, columns, '交易对方'),
        description: getColumn(fields, columns, '商品说明'),
        direction: directionValue,
        amountCents,
        paymentMethod: getColumn(fields, columns, '收/付款方式'),
        status: getColumn(fields, columns, '交易状态'),
        orderId: getColumn(fields, columns, '交易订单号'),
        merchantOrderId: getColumn(fields, columns, '商家订单号'),
        note: getColumn(fields, columns, '备注'),
      };
      result.push(row);
    } catch (error) {
      reportRowIssue(options, record.line, error, fields);
    }
  }
  if (result.length === 0) throw new Error(`无效文件：第 ${headerStart.line} 行表头后没有交易记录`);
  return result;
}
