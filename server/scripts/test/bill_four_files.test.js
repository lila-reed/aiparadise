const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { parseAlipayCsv } = require('../../resources/scripts/common/apps/bill/alipay_csv.js');
const { parseMeituanCsv } = require('../../resources/scripts/common/apps/bill/meituan_csv.js');
const { BILL_SOURCE, mergeBills } = require('../../resources/scripts/common/apps/bill/bill_merge.js');
const { prepareBill, summarizeBill } = require('../../resources/scripts/common/apps/bill/bill_summary.js');
const { parseWeChatXlsx } = require('../../resources/scripts/browser/apps/bill/wechat_xlsx.js');
const { makeBillFixtureFiles, writeBillFixtureFiles } = require('./bill_fixture_files.js');

test('四种虚构文件均为可导入字节，覆盖美团订单、渠道、银行卡与退款', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bill-four-files-'));
  try {
    const paths = writeBillFixtureFiles(directory);
    assert.equal(paths.length, 4);
    const files = new Map(paths.map(filePath => [path.basename(filePath), fs.readFileSync(filePath)]));
    const meituanBytes = files.get('虚构美团账单.csv');
    const alipayBytes = files.get('虚构支付宝账单.csv');
    const wechatBytes = files.get('虚构微信账单.xlsx');
    const cmbBytes = files.get('虚构招商银行流水.pdf');
    assert.equal(meituanBytes.toString('utf8').startsWith('交易创建时间,交易成功时间,交易类型,'), true);
    assert.equal(wechatBytes.subarray(0, 4).toString('hex'), '504b0304');
    assert.equal(cmbBytes.subarray(0, 8).toString('ascii'), '%PDF-1.7');

    const meituan = parseMeituanCsv(meituanBytes);
    const alipay = parseAlipayCsv(alipayBytes);
    const wechat = parseWeChatXlsx(wechatBytes);
    let cmb;
    const globals = ['DOMMatrix', 'ImageData', 'Path2D'].map(name => [name, globalThis[name]]);
    if (!globalThis.DOMMatrix) globalThis.DOMMatrix = class DOMMatrix {};
    try {
      const { parseCmbPdf } = await import('../../resources/scripts/browser/apps/bill/cmb_pdf.js');
      cmb = await parseCmbPdf(cmbBytes);
    } finally {
      for (const [name, value] of globals) {
        if (value === undefined) delete globalThis[name];
        else globalThis[name] = value;
      }
    }

    assert.equal(meituan.length, 5);
    assert.equal(meituan[0].time, '2026-05-02 12:00:03');
    assert.equal(meituan[0].amountCents, 1880);
    assert.equal(meituan[0].paymentMethod, '支付宝支付');
    assert.deepEqual(meituan.slice(1, 2).map(row => [row.transactionType, row.description, row.paymentMethod]), [
      ['还款', '美团月付还款', '美团余额+微信支付'],
    ]);
    assert.deepEqual(meituan.slice(3).map(row => [row.transactionType, row.merchantOrderId, row.amountCents]), [
      ['支付', 'mtcoffee-001', 5000], ['退款', 'mtcoffee-refund-001', 500],
    ]);
    assert.equal(alipay[0].time, meituan[0].time);
    assert.equal(wechat[0].time, meituan[1].time);
    assert.equal(cmb[0].time, '2026-05-02');
    assert.equal(cmb[1].accountLast4, '0031');
    assert.equal(cmb[1].time, '2026-05-02');
    assert.equal(cmb[2].time, '2026-05-03');

    const merged = mergeBills([
      { name: '美团.csv', kind: BILL_SOURCE.MEITUAN, rows: meituan },
      { name: '支付宝.csv', kind: BILL_SOURCE.ALIPAY, rows: alipay },
      { name: '微信.xlsx', kind: BILL_SOURCE.WECHAT, rows: wechat },
      { name: '招行.pdf', kind: BILL_SOURCE.CMB, rows: cmb },
    ]);
    const channelPurchase = merged.rows.find(row => row.orderId === meituan[0].orderId);
    assert.ok(channelPurchase);
    assert.equal(channelPurchase.category, '美团支出 · 美团');
    assert.equal(channelPurchase.amountCents, 1880);
    assert.deepEqual(channelPurchase.origins.map(origin => origin.kind), [BILL_SOURCE.MEITUAN, BILL_SOURCE.ALIPAY, BILL_SOURCE.CMB]);

    const monthlyRepayment = merged.rows.find(row => row.transactionType === '还款');
    assert.equal(monthlyRepayment.direction, '内部转账');
    assert.equal(monthlyRepayment.description.includes('美团月付'), true);
    assert.equal(monthlyRepayment.category, '美团还款 · 美团');
    assert.equal(monthlyRepayment.amountCents, 3000);
    assert.deepEqual(monthlyRepayment.origins.map(origin => origin.kind), [BILL_SOURCE.MEITUAN, BILL_SOURCE.WECHAT, BILL_SOURCE.CMB]);
    const huabeiRepayment = merged.rows.find(row => row.orderId === 'ali-order-002');
    assert.equal(huabeiRepayment.direction, '内部转账');

    const cardPurchase = merged.rows.find(row => row.orderId === meituan[2].orderId);
    assert.ok(cardPurchase);
    assert.equal(cardPurchase.amountCents, 3200);
    assert.equal(cardPurchase.origins[0].kind, BILL_SOURCE.MEITUAN);
    assert.equal(cardPurchase.origins.some(origin => origin.kind === BILL_SOURCE.CMB && origin.row.accountLast4 === '0031'), true);

    const prepared = prepareBill(merged.rows);
    const refundedPurchase = prepared.find(row => row.orderId === meituan[3].orderId);
    const refundRow = prepared.find(row => row.transactionType === '退款');
    assert.equal(refundedPurchase.refundCents, 500);
    assert.equal(refundedPurchase.netCents, 4500);
    assert.equal(refundRow.unmatchedRefund, false);
    const { totals } = summarizeBill(prepared);
    assert.equal(totals.expenseCents, 9580);
    assert.equal(totals.internalCents, 4500);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('四份样本的生成器返回独立、非空的文件字节', () => {
  const files = makeBillFixtureFiles();
  assert.deepEqual(files.map(file => file.kind), ['meituan', 'alipay', 'wechat', 'cmb']);
  for (const file of files) assert.ok(file.bytes.length > 100);
});
