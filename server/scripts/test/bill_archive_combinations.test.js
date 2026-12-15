const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseAlipayCsv } = require('../../resources/scripts/common/apps/bill/alipay_csv.js');
const { parseMeituanCsv } = require('../../resources/scripts/common/apps/bill/meituan_csv.js');
const { parseBocStatement } = require('../../resources/scripts/common/apps/bill/boc_statement.js');
const { BILL_SOURCE, mergeBills } = require('../../resources/scripts/common/apps/bill/bill_merge.js');
const { prepareBill, summarizeByCurrency } = require('../../resources/scripts/common/apps/bill/bill_summary.js');
const { parseWeChatXlsx } = require('../../resources/scripts/browser/apps/bill/wechat_xlsx.js');
const { makeBillFixtureFiles } = require('./bill_fixture_files.js');
const { exportBillJson, parseBillJson } = require('../../resources/scripts/common/apps/bill/bill_archive.js');

/** 构造中国银行信用卡解析器使用的 PDF.js 文本项。 */
function bocItem(str, x, y) {
  return { str, transform: [1, 0, 0, 1, x, y] };
}

/** 解析四种虚构文件，并用解析器构造第五种信用卡来源。 */
async function parsedSources() {
  const files = makeBillFixtureFiles();
  const meituanFile = files.find(file => file.kind === 'meituan');
  const alipayFile = files.find(file => file.kind === 'alipay');
  const wechatFile = files.find(file => file.kind === 'wechat');
  const cmbFile = files.find(file => file.kind === 'cmb');
  const previousDomMatrix = globalThis.DOMMatrix;
  if (!previousDomMatrix) globalThis.DOMMatrix = class DOMMatrix {};
  let cmbRows;
  try {
    const { parseCmbPdf } = await import('../../resources/scripts/browser/apps/bill/cmb_pdf.js');
    cmbRows = await parseCmbPdf(cmbFile.bytes);
  } finally {
    if (!previousDomMatrix) delete globalThis.DOMMatrix;
  }

  const bocRows = parseBocStatement([[
    bocItem('中国银行信用卡账单（2026年5月）', 30, 760),
    bocItem('人民币账户交易明细', 30, 730),
    bocItem('交易描述', 300, 700),
    bocItem('05/06', 53, 660), bocItem('05/06', 147, 660), bocItem('4321', 242, 660),
    bocItem('虚构中行消费', 300, 660), bocItem('12.34', 520, 660),
    bocItem('美元账户交易明细', 30, 620),
    bocItem('05/07', 53, 580), bocItem('05/07', 147, 580), bocItem('4321', 242, 580),
    bocItem('虚构美元消费', 300, 580), bocItem('2.50', 520, 580),
  ]]);

  return [
    { name: meituanFile.name, kind: BILL_SOURCE.MEITUAN, checked: true, rows: parseMeituanCsv(meituanFile.bytes) },
    { name: alipayFile.name, kind: BILL_SOURCE.ALIPAY, checked: true, rows: parseAlipayCsv(alipayFile.bytes) },
    { name: wechatFile.name, kind: BILL_SOURCE.WECHAT, checked: true, rows: parseWeChatXlsx(wechatFile.bytes) },
    { name: cmbFile.name, kind: BILL_SOURCE.CMB, checked: true, rows: cmbRows },
    { name: '虚构中国银行信用卡账单.pdf', kind: BILL_SOURCE.BOC, checked: true, rows: bocRows },
  ];
}

/** 按给定位掩码选择输入来源。 */
function subset(sources, mask) {
  return sources.filter((source, index) => mask & (1 << index));
}

/** 确认归档读取结果只含公开来源字段，来源顺序负责后续自动编号。 */
function assertArchiveRoundTrip(sources) {
  const parsed = parseBillJson(exportBillJson(sources));
  assert.deepEqual(parsed, sources.map(({ kind, name, checked, rows }) => ({ kind, name, checked, rows })));
  assert.equal(parsed.some(source => Object.hasOwn(source, 'fileIndex')), false);
  return parsed;
}

test('总账单 JSON 往返覆盖五种来源的所有非空子集', async () => {
  const sources = await parsedSources();
  for (let mask = 1; mask < (1 << sources.length); mask += 1) {
    const part = subset(sources, mask);
    const remainder = subset(sources, ~mask);
    const archive = assertArchiveRoundTrip(part);
    const mixed = [...archive, ...remainder];
    const expected = mergeBills([...part, ...remainder]);
    assert.deepEqual(mergeBills(mixed), expected);
    if (remainder.length) {
      const joined = [...archive, ...assertArchiveRoundTrip(remainder)];
      assert.deepEqual(mergeBills(assertArchiveRoundTrip(joined)), expected);
      assert.equal(exportBillJson(joined), exportBillJson(mixed));
    }
  }
  assert.deepEqual(sources.map(source => source.kind), [
    BILL_SOURCE.MEITUAN, BILL_SOURCE.ALIPAY, BILL_SOURCE.WECHAT, BILL_SOURCE.CMB, BILL_SOURCE.BOC,
  ]);
});

test('JSON 与原始来源混合导入按来源组合顺序编号并保留三方合并来源', async () => {
  const sources = await parsedSources();
  const archived = assertArchiveRoundTrip(sources.slice(0, 2));
  const mixed = [...archived, ...sources.slice(2, 4)];
  const merged = mergeBills(mixed);
  const meal = merged.rows.find(row => row.orderId === sources[0].rows[0].orderId);

  assert.ok(meal);
  assert.equal(meal.amountCents, 1880);
  assert.deepEqual(meal.origins.map(origin => [origin.kind, origin.name, origin.fileIndex]), [
    [BILL_SOURCE.MEITUAN, sources[0].name, 1],
    [BILL_SOURCE.ALIPAY, sources[1].name, 2],
    [BILL_SOURCE.CMB, sources[3].name, 4],
  ]);
  assert.equal(merged.rows.some(row => row.origins?.some(origin => origin.kind === BILL_SOURCE.WECHAT)), true);
});

test('两个 JSON 子集部分重叠后再次导出仍保留原始来源和重复追溯', async () => {
  const sources = await parsedSources();
  const first = { ...sources[0], rows: sources[0].rows.slice(0, 3) };
  const second = {
    ...first,
    name: '虚构美团账单-重叠.csv',
    rows: [first.rows[0], ...sources[0].rows.slice(3)],
  };
  const firstArchive = assertArchiveRoundTrip([first]);
  const secondArchive = assertArchiveRoundTrip([second]);
  const overlap = mergeBills([...firstArchive, ...secondArchive]);
  const repeatedMeal = overlap.rows.find(row => row.orderId === first.rows[0].orderId);

  assert.equal(overlap.duplicateCount, 1);
  assert.equal(overlap.rows.length, first.rows.length + 2);
  assert.deepEqual(repeatedMeal.origins.map(origin => [origin.name, origin.fileIndex]), [
    [first.name, 1], [second.name, 2],
  ]);
  const reimported = assertArchiveRoundTrip(parseBillJson(exportBillJson([...firstArchive, ...secondArchive])));
  assert.deepEqual(reimported.map(source => source.name), [first.name, second.name]);
  assert.deepEqual(mergeBills(reimported), overlap);
});

test('同来源交易拆分到两个文件时重复订单只计一次，跨文件退款仍关联原交易', async () => {
  const sources = await parsedSources();
  const meituan = sources[0];
  const purchase = meituan.rows[3];
  const refund = meituan.rows[4];
  const earlier = { ...meituan, name: '虚构美团账单-前半.csv', rows: [purchase] };
  const later = { ...meituan, name: '虚构美团账单-后半.csv', rows: [purchase, refund] };
  const imported = [
    ...assertArchiveRoundTrip([earlier]),
    ...assertArchiveRoundTrip([later]),
  ];
  const merged = mergeBills(imported);
  const prepared = prepareBill(merged.rows);
  const linkedPurchase = prepared.find(row => row.orderId === purchase.orderId);
  const linkedRefund = prepared.find(row => row.orderId === refund.orderId);

  assert.equal(merged.duplicateCount, 1);
  assert.equal(linkedPurchase.refundCents, refund.amountCents);
  assert.equal(linkedPurchase.netCents, purchase.amountCents - refund.amountCents);
  assert.equal(linkedRefund.unmatchedRefund, false);
  assert.deepEqual(linkedPurchase.origins.map(origin => [origin.name, origin.fileIndex]), [
    [earlier.name, 1], [later.name, 2],
  ]);
});

test('混合币种来源经过 JSON 往返后分别统计且不把币种金额混加', async () => {
  const sources = await parsedSources();
  const boc = assertArchiveRoundTrip([sources[4]])[0];
  const merged = mergeBills([boc]);
  const summaries = summarizeByCurrency(prepareBill(merged.rows));

  assert.deepEqual(Object.keys(summaries).sort(), ['CNY', 'USD']);
  assert.equal(summaries.CNY.totals.expenseCents, 1234);
  assert.equal(summaries.USD.totals.expenseCents, 250);
  assert.equal(summaries.CNY.totals.count, 1);
  assert.equal(summaries.USD.totals.count, 1);
});
