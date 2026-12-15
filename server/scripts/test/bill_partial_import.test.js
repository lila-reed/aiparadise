const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseAlipayCsv } = require('../../resources/scripts/common/apps/bill/alipay_csv.js');
const { parseMeituanCsv } = require('../../resources/scripts/common/apps/bill/meituan_csv.js');
const { exportBillJson, parseBillJson } = require('../../resources/scripts/common/apps/bill/bill_archive.js');
const { parseWeChatXlsx } = require('../../resources/scripts/browser/apps/bill/wechat_xlsx.js');
const { BILL_SOURCE, mergeBills } = require('../../resources/scripts/common/apps/bill/bill_merge.js');
const { prepareBill, summarizeBill } = require('../../resources/scripts/common/apps/bill/bill_summary.js');
const { makeBillFixtureFiles } = require('./bill_fixture_files.js');
const { read, write, utils } = require('../../resources/scripts/vendor/sheetjs/xlsx.js');

const HEADER = '交易时间,交易分类,收/支,金额,商品说明';
const FIRST = '2026-01-01 01:02:03,餐饮,支出,10.00,"茶\r\n点"';
const LAST = '2026-01-01 02:00:00,工资,收入,12.50,奖金';

/** 收集部分导入诊断，不依赖浏览器。 */
function collectIssues() {
  const issues = [];
  return { issues, onIssue: issue => issues.push(issue) };
}

test('损坏引号前后的交易仍可读取，正常跨行字段保留，行号以原文件为准', () => {
  for (const invalid of ['"未闭合', '错误"位置', '"已结束"尾部']) {
    const csv = [HEADER, FIRST, invalid, LAST].join('\r\n');
    const options = collectIssues();
    const rows = parseAlipayCsv(csv, options);
    assert.deepEqual(rows.map(row => row.amountCents), [1000, 1250]);
    assert.equal(rows[0].description, '茶\r\n点');
    assert.equal(options.issues.length, 1);
    assert.equal(options.issues[0].location, '第 4 行');
    assert.equal(options.issues[0].raw, invalid);
    assert.throws(() => parseAlipayCsv(csv), /引号/);
  }
});

test('没有可用行的文件仍然失败，保留可诊断的具体原因', () => {
  const options = collectIssues();
  assert.throws(() => parseAlipayCsv(HEADER + '\n' + LAST.replace('12.50', 'NaN'), options));
  assert.match(options.issues[0].reason, /金额/);
  assert.throws(() => parseMeituanCsv('无表头', options));
  assert.throws(() => parseWeChatXlsx(new Uint8Array(), options));
  assert.throws(() => parseBillJson('{', options));
});

test('跳过 JSON 坏行和坏来源时不重排引用坐标，缺失引用不能指向下一个有效行', () => {
  const rows = parseAlipayCsv([HEADER, FIRST, LAST].join('\n'));
  const source = { name: '样例.csv', kind: BILL_SOURCE.ALIPAY, rows, checked: true };
  const json = JSON.parse(exportBillJson([source, source, source]));
  json.sources[0].rows[0][2] = -10;
  json.sources[1].columns[0] = '__proto__';
  const options = collectIssues();
  const accepted = parseBillJson(JSON.stringify(json), options);
  assert.equal(options.issues.length, 3);
  assert.equal(accepted.length, 2);
  for (const item of accepted) assert.deepEqual(item.rows, [rows[1]]);
  assert.equal(mergeBills(accepted).rows.length, 1);
  assert.deepEqual(parseBillJson(exportBillJson(accepted)), accepted);
  json.sources[0].rows[1][0] = '无效';
  assert.throws(() => parseBillJson(JSON.stringify(json), collectIssues()), /没有可用/);
});

test('自制 CSV、XLSX 和 PDF 文件跳过坏行，追加与去重只处理有效数据', async () => {
  const files = Object.fromEntries(makeBillFixtureFiles().map(file => [file.kind, file.bytes]));
  const options = collectIssues();
  const alipay = parseAlipayCsv(files.alipay.toString().replace('15.00', '15.0x'), options);
  const meituan = parseMeituanCsv(files.meituan.toString().replace('还款,美团月付', '未知,美团月付'), options);
  const book = read(files.wechat, { type: 'buffer' });
  const sheet = book.Sheets[book.SheetNames[0]];
  const [, transaction] = utils.sheet_to_json(sheet, { header: 1 });
  utils.sheet_add_aoa(sheet, [['无效日期', ...transaction.slice(1)]], { origin: -1 });
  const wechat = parseWeChatXlsx(write(book, { type: 'buffer', bookType: 'xlsx' }), options);
  // 替换测试 PDF 第二笔金额的首个字形，保持内容流长度和偏移不变。
  const bytes = Buffer.from(files.cmb.toString('ascii')
    .replace(/(156 513\.5 Tm <)\w{4}/, (_, start) => start + '0001'), 'ascii');
  const previous = globalThis.DOMMatrix;
  if (!previous) globalThis.DOMMatrix = class DOMMatrix {};
  let bank;
  try {
    const { parseBankPdf } = await import('../../resources/scripts/browser/apps/bill/cmb_pdf.js');
    bank = await parseBankPdf(bytes, options);
  } finally {
    if (!previous) delete globalThis.DOMMatrix;
  }
  assert.equal(options.issues.length, 4);
  assert.deepEqual([alipay.length, meituan.length, wechat.length, bank.rows.length], [1, 4, 1, 2]);
  const sources = [{ kind: BILL_SOURCE.ALIPAY, rows: alipay }, { kind: BILL_SOURCE.MEITUAN, rows: meituan },
    { kind: BILL_SOURCE.WECHAT, rows: wechat }, bank];
  const { rows } = mergeBills([...sources, ...sources]);
  const { totals } = summarizeBill(prepareBill(rows));
  assert.equal(totals.expenseCents, 12080);
  assert.equal(totals.internalCents, 0);
});
