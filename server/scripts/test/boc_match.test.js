const { test } = require('node:test');
const assert = require('node:assert/strict');
const { BILL_SOURCE, mergeBills } = require('../../resources/scripts/common/apps/bill/bill_merge.js');
const { prepareBill, summarizeByCurrency } = require('../../resources/scripts/common/apps/bill/bill_summary.js');

const DATE = '2026-08-10';
const CARD = '中国银行信用卡(0031)';

/** 一条虚构的信用卡消费，次日入账。 */
function boc(changes = {}) {
  const row = {
    time: DATE, postingDate: '2026-08-11', accountLast4: '0031', paymentMethod: CARD,
    category: '信用卡消费', description: '示例商户', direction: '支出', currency: 'CNY',
    amountCents: 7000, status: '已记账', ...changes,
  };
  return { name: '月结单.pdf', kind: BILL_SOURCE.BOC, rows: [row] };
}

/** 一条虚构的平台支付。 */
function wallet(kind, changes = {}) {
  const row = {
    time: DATE + ' 12:13:14', direction: '支出', amountCents: 7000, paymentMethod: CARD,
    description: '示例商品', category: '餐饮', status: '支付成功', orderId: 'test01', ...changes,
  };
  return { name: kind, kind, rows: [row] };
}

test('中行按交易日匹配三种钱包，保留重复导入来源，防止同尾号借记卡和不同币种误合并', () => {
  for (const kind of [BILL_SOURCE.ALIPAY, BILL_SOURCE.WECHAT, BILL_SOURCE.MEITUAN]) {
    const pay = wallet(kind);
    const card = boc();
    const result = mergeBills([card, pay, card]);
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].category, '餐饮 · ' + kind);
    assert.equal(result.rows[0].origins.length, 3);
    for (const change of [
      { time: '2026-08-11' }, { amountCents: 6999 }, { accountLast4: '0131' },
      { accountLast4: '' }, { currency: 'USD' }, { direction: '收入' },
    ]) assert.equal(mergeBills([pay, boc(change)]).rows.length, 2);
    for (const paymentMethod of ['招商银行信用卡(0031)', '中国银行储蓄卡(0031)', '中国银行信用卡']) {
      assert.equal(mergeBills([wallet(kind, { paymentMethod }), card]).rows.length, 2);
    }
    assert.equal(mergeBills([pay, { ...card, rows: [...card.rows, ...card.rows] }]).rows.length, 3);
  }
});

test('明确的外币原额合并为人民币实付，撤掉渠道后恢复美元，不按汇率猜测', () => {
  const card = boc({ currency: 'USD', amountCents: 1000 });
  for (const kind of [BILL_SOURCE.ALIPAY, BILL_SOURCE.WECHAT]) {
    for (const description of ['示例商品 USD 10.00', '订单 10 美元', '原价 $10']) {
      const pay = wallet(kind, { description });
      const { rows } = mergeBills([pay, card]);
      assert.equal(rows.length, 1);
      assert.deepEqual(rows[0].origins.map(x => x.row.amountCents), [7000, 1000]);
      const report = summarizeByCurrency(prepareBill(rows));
      assert.equal(report.CNY.totals.expenseCents, 7000);
      assert.equal(report.USD, undefined);
    }
    for (const description of ['商品', 'USD 110.00', 'USD 10.01', 'USD 10.00 和 USD 11.00']) {
      assert.equal(mergeBills([wallet(kind, { description }), card]).rows.length, 2);
    }
  }
  const settled = boc({ currency: 'USD', amountCents: 1000, description: '人民币 70.00' });
  const walletPayment = wallet(BILL_SOURCE.WECHAT);
  assert.equal(mergeBills([walletPayment, settled]).rows.length, 1);
  walletPayment.rows[0].note = 'USD 9.00';
  assert.equal(mergeBills([walletPayment, settled]).rows.length, 2);
  assert.equal(summarizeByCurrency(prepareBill(mergeBills([card]).rows)).USD.totals.expenseCents, 1000);
});

test('支付宝向中行还款可同时匹配招行资金来源，扣款卡和目标卡分别核对', () => {
  const paymentMethod = '招商银行储蓄卡(2345)';
  const pay = wallet(BILL_SOURCE.ALIPAY, { description: '信用卡还款', counterparty: '中国银行',
    status: '还款成功', direction: '不计收支', paymentMethod });
  const deposit = boc({ direction: '内部转账', description: 'BOCNET', category: '信用卡还款' });
  const debit = { kind: BILL_SOURCE.CMB, name: '资金来源', rows: [{
    time: DATE, direction: '支出', paymentMethod, amountCents: 7000, accountLast4: '2345', category: '快捷支付',
  }] };
  for (const files of [[pay, deposit, debit], [deposit, debit, pay]]) {
    const { rows } = mergeBills(files);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].direction, '内部转账');
    assert.equal(rows[0].origins.length, 3);
    assert.equal(summarizeByCurrency(prepareBill(rows)).CNY.totals.balanceCents, 0);
  }
  const usd = boc({ direction: '内部转账', currency: 'USD', amountCents: 1000 });
  assert.equal(mergeBills([pay, usd]).rows.length, 2);
  pay.rows[0].description = '中国银行信用卡(0031)还款 USD 10.00';
  assert.equal(mergeBills([pay, usd]).rows.length, 1);
  pay.rows[0].description = '中国银行信用卡(0099)还款';
  assert.equal(mergeBills([pay, deposit]).rows.length, 2);
});

test('美团余额加微信与中行信用卡扣款保留三方来源，按美团原额只计一次', () => {
  const mt = wallet(BILL_SOURCE.MEITUAN, { category: '美团支出', paymentMethod: '美团余额+微信支付', amountCents: 7200 });
  const { rows } = mergeBills([boc(), mt, wallet(BILL_SOURCE.WECHAT)]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amountCents, 7200);
  assert.equal(rows[0].origins.length, 3);
});
