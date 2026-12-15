import { BILL_SOURCE, mergeBills } from './bill_merge.js';
import { reportIssue } from './bill_issues.js';
import { CURRENCY, MEITUAN_TRANSACTION, UNCATEGORIZED } from './bill_sources.js';
import { DIRECTION, prepareBill, summarizeOverview } from './bill_summary.js';

/** 总账单只保存解析后的原始字段。新增来源或字段时需同步升级读写规则。 */
const FORMAT = 'bill';
const VERSION = 1;
const CORE = ['time', 'direction', 'amountCents', 'category', 'counterparty'];
const BASE = [...CORE, 'description', 'paymentMethod', 'status', 'orderId', 'merchantOrderId', 'note'];
const BANK = [...BASE, 'currency', 'accountLast4', 'pageNumber'];
const FIELDS = new Map([
  [BILL_SOURCE.ALIPAY, BASE],
  [BILL_SOURCE.WECHAT, BASE],
  [BILL_SOURCE.MEITUAN, [...BASE, 'createdTime', 'transactionType']],
  [BILL_SOURCE.CMB, [...BANK, 'balanceCents', 'counterpartyLast4']],
  [BILL_SOURCE.BOC, [...BANK, 'postingDate']],
]);
const NUMBERS = new Set(['amountCents', 'balanceCents', 'pageNumber']);
const DIRECTIONS = new Set(Object.values(DIRECTION));
const DATE_PATTERN = /^\d{4}-\d\d-\d\d(?: [0-2]\d:[0-5]\d:[0-5]\d)?$/;
const TAIL_PATTERN = /^(?:\d{4})?$/;

/** 时间沿用源账单本地日历，不做时区换算。 */
function validTime(text) {
  if (!DATE_PATTERN.test(text)) return false;
  const iso = text.length === 10 ? text + 'T00:00:00' : text.replace(' ', 'T');
  const date = new Date(iso + 'Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === iso;
}

/** 字段白名单防止导入预计算金额、来源树或任意对象。 */
function validRow(row, fields) {
  if (!row || Object.keys(row).length !== fields.length) return false;
  for (const field of fields) {
    if (NUMBERS.has(field) ? !Number.isSafeInteger(row[field]) : typeof row[field] !== 'string') return false;
  }
  return validTime(row.time) && DIRECTIONS.has(row.direction) && row.amountCents >= 0 &&
    (row.currency === undefined || row.currency === CURRENCY.CNY || (row.currency === CURRENCY.USD && row.postingDate !== undefined)) &&
    (row.pageNumber === undefined || row.pageNumber > 0) &&
    TAIL_PATTERN.test(row.accountLast4 ?? '') && /^[\d*]{4}$|^$/.test(row.counterpartyLast4 ?? '') &&
    (row.postingDate === undefined || validTime(row.postingDate)) &&
    (row.createdTime === undefined || (validTime(row.createdTime) && Object.values(MEITUAN_TRANSACTION).includes(row.transactionType)));
}

/** 文件序号由 sources 顺序还原，追加多份总账单时由页面重新编号。 */
function fieldsFor(source, number) {
  const fields = FIELDS.get(source?.kind);
  if (!fields || typeof source.name !== 'string' || !source.name ||
      typeof source.checked !== 'boolean' || !Array.isArray(source.rows) || !source.rows.length) {
    throw new Error('总账单第 ' + number + ' 个来源无效');
  }
  return fields;
}

/** 附加稀疏的记账说明，便于直接分析。导入时一律从原始行重算。 */
function describeAccounting(sources, positions) {
  const selected = sources.filter(source => source.checked);
  const entries = prepareBill(mergeBills(selected).rows);
  const changes = new Map();
  for (const entry of entries) {
    // 同平台以最后导入的版本为准，跨平台以合并引擎选定的主平台为准。
    const primary = entry.origins.findLast(origin => origin.kind === entry.origins[0].kind).row;
    for (const { row } of entry.origins) {
      if (row !== primary) changes.set(row, { mergedInto: positions.get(primary) });
    }
    const patch = {};
    if (entry.direction !== primary.direction) patch.direction = entry.direction;
    if (entry.netCents !== primary.amountCents) patch.netCents = entry.netCents;
    if (entry.refundCents) patch.refundCents = entry.refundCents;
    if (entry.unmatchedRefund) patch.unmatchedRefund = true;
    if (Object.keys(patch).length) changes.set(primary, patch);
  }
  const totalsByCurrency = {};
  for (const currency of new Set(entries.map(row => row.currency ?? CURRENCY.CNY))) {
    totalsByCurrency[currency] = summarizeOverview(entries, { currency }).totals;
  }
  return { changes, totalsByCurrency };
}

/** 每个来源共享列名与固定值。重复行仅引用首份原文，仍保留各自的顺序和出现次数。 */
function encodeSource(source, positions, changes, seen) {
  const { kind, name, checked, rows } = source;
  const fields = FIELDS.get(kind);
  const common = {};
  const columns = [];
  for (const key of fields) {
    if (!CORE.includes(key) && rows.every(row => row[key] === rows[0][key])) common[key] = rows[0][key];
    else columns.push(key);
  }
  const header = JSON.stringify({ name, kind, checked, common, columns });
  const lines = rows.map(row => {
    const key = JSON.stringify([kind, ...fields.map(field => row[field])]);
    const ref = seen.get(key);
    if (!ref) seen.set(key, positions.get(row));
    const values = ref ? [...ref] : columns.map(field => row[field]);
    const patch = changes.get(row);
    if (patch) values.push(patch);
    return JSON.stringify(values);
  });
  return header.slice(0, -1) + ',"rows":[\n' + lines.join(',\n') + '\n]}';
}

/**
 * 导出完整文件集合，包括未勾选文件。每个原始交易占一个物理行，文本换行由 JSON 转义。
 * @param {Array} input 各来源的 name、kind、rows、checked（默认 true）。
 * @returns {string} UTF-8 文本的单个 JSON 文档。
 */
export function exportBillJson(input) {
  if (!Array.isArray(input) || !input.length) throw new Error('没有可导出的账单');
  const positions = new Map();
  const sources = input.map((item, index) => {
    const source = { checked: true, ...item, fileIndex: index + 1 };
    const fields = fieldsFor(source, index + 1);
    source.rows = source.rows.map((raw, line) => {
      if (!validRow(raw, fields)) throw new Error('无法无损导出第 ' + (index + 1) + ' 个来源的第 ' + (line + 1) + ' 笔');
      // 相同对象在同一文件中出现多次时，每个位置仍是独立交易。
      const row = { ...raw };
      positions.set(row, [index + 1, line + 1]);
      return row;
    });
    return source;
  });
  const { changes, totalsByCurrency } = describeAccounting(sources, positions);
  const header = JSON.stringify({
    format: FORMAT, version: VERSION,
    guide: '金额为分，默认CNY，按币种分别汇总。rows按columns排列并继承common。两个数字为[文件序号,行号]（从1起），仅复制该行原始值。行末可选对象修正记账值。跳过checked为false的文件和含mergedInto的行。netCents默认amountCents。',
    totalsByCurrency,
  });
  const seen = new Map();
  const blocks = sources.map(source => encodeSource(source, positions, changes, seen));
  return header.slice(0, -1) + ',"sources":[\n' + blocks.join(',\n') + '\n]}\n';
}

/** 验证列名和常量完整覆盖当前版本的原始字段后再还原。 */
function decodeSource(block, previous, options) {
  const number = previous.length + 1;
  const fields = fieldsFor(block, number);
  const { name, kind, checked, columns, common } = block;
  if (!Array.isArray(columns) || !common || typeof common !== 'object' || Array.isArray(common)) {
    throw new Error('总账单第 ' + number + ' 个来源缺少列定义');
  }
  const fixedKeys = Object.keys(common);
  const keys = [...columns, ...fixedKeys];
  if (keys.length !== fields.length || !fields.every(field => keys.includes(field)) ||
      !CORE.every(field => columns.includes(field))) throw new Error('总账单第 ' + number + ' 个来源列定义无效');
  // 坏行先占位。后续来源的引用仍按原文件号和原始行号查找。
  const rows = [];
  for (const [index, values] of block.rows.entries()) {
    const location = `总账单第 ${number} 个来源（${name}）第 ${index + 1} 笔`;
    try {
      if (!Array.isArray(values)) throw new Error('交易行应为数组');
      const last = values.at(-1);
      const size = values.length - (last && typeof last === 'object' && !Array.isArray(last) ? 1 : 0);
      let row;
      if (size === 2) {
        const [file, line] = values;
        if (!Number.isSafeInteger(file) || !Number.isSafeInteger(line)) throw new Error('交易引用必须是整数序号');
        const source = file === number ? { kind, rows } : previous[file - 1];
        if (source?.kind !== kind || !source.rows[line - 1]) throw new Error('引用的交易不存在、已损坏或来源不一致');
        row = { ...source.rows[line - 1] };
      } else {
        if (size !== columns.length) throw new Error('交易字段数量与列定义不符');
        row = { ...common };
        columns.forEach((field, position) => { row[field] = values[position]; });
      }
      if (!validRow(row, fields) || fixedKeys.some(key => row[key] !== common[key])) {
        throw new Error('交易时间、金额、收支方向或来源字段无效');
      }
      if (!row.category.trim() && options.onIssue) {
        reportIssue(options, location, new Error('分类为空，已归入未分类'), values, true);
        row.category = UNCATEGORIZED;
      }
      rows.push(row);
    } catch (error) {
      if (!options.onIssue) throw new Error(location + '，' + error.message);
      reportIssue(options, location, error, values);
      rows.push(null);
    }
  }
  return { name, kind, checked, rows };
}

/** 解析总账单。传入 onIssue 时跳过损坏的来源和记录，并保留原始引用坐标。 */
export function parseBillJson(input, options = {}) {
  let data;
  try {
    const text = typeof input === 'string' ? input : new TextDecoder('utf-8', { fatal: true }).decode(input);
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('总账单 JSON 格式或 UTF-8 编码无效');
  }
  if (data?.format !== FORMAT || data.version !== VERSION || !Array.isArray(data.sources) || !data.sources.length) {
    throw new Error('不是支持的总账单 JSON 或版本不兼容');
  }
  const sources = [];
  for (const block of data.sources) {
    try {
      sources.push(decodeSource(block, sources, options));
    } catch (error) {
      reportIssue(options, '总账单第 ' + (sources.length + 1) + ' 个来源', error, block?.name ?? '');
      sources.push(null);
    }
  }
  const valid = [];
  for (const source of sources) {
    if (!source) continue;
    source.rows = source.rows.filter(Boolean);
    if (source.rows.length) valid.push(source);
  }
  if (!valid.length) throw new Error('总账单中没有可用的交易记录');
  return valid;
}
