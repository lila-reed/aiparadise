const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  DIRECTION, filterBill, prepareBill, sortBillRows, sortCounterparties, summarizeBill,
  summarizeByCurrency, summarizeCounterparties, summarizeOverview,
} = require('../../resources/scripts/common/apps/bill/bill_summary.js');
const { parseAlipayCsv } = require('../../resources/scripts/common/apps/bill/alipay_csv.js');

/** 构造虚构账单行，并提供测试中常用的默认字段。 */
function row(overrides = {}) {
  return {
    time: '2026-01-15 12:00:00',
    category: '餐饮',
    counterparty: '虚构商户甲',
    description: '虚构消费',
    direction: '支出',
    amountCents: 1000,
    paymentMethod: '虚构支付',
    status: '支付成功',
    orderId: '',
    merchantOrderId: '',
    note: '',
    ...overrides,
  };
}

/** 读取汇总数字，便于断言按分类和趋势聚合的结果。 */
function totalsOf(item) {
  return {
    count: item.count,
    incomeCents: item.incomeCents,
    expenseCents: item.expenseCents,
    neutralCents: item.neutralCents,
    balanceCents: item.balanceCents,
  };
}

test('prepareBill 保留原字段并按匹配退款调整原支出', () => {
  const source = [
    row({ merchantOrderId: 'M-1' }),
    row({ time: '2026-02-02 09:00:00', direction: '不计收支', amountCents: 200, status: '退款成功', merchantOrderId: 'M-1', note: '部分退款' }),
    row({ time: '2026-02-03 09:00:00', direction: '不计收支', amountCents: 100, status: '退款成功', merchantOrderId: 'M-1' }),
    row({ direction: '收入', amountCents: 2500, category: '工资' }),
    row({ direction: '支出', amountCents: 700, status: '交易关闭', merchantOrderId: 'M-2' }),
    row({ direction: '支出', amountCents: 800, merchantOrderId: 'M-3', counterparty: '虚构商户乙' }),
    row({ direction: '不计收支', amountCents: 900, status: '退款成功', merchantOrderId: 'M-3', counterparty: '虚构商户甲' }),
  ];
  const prepared = prepareBill(source);

  assert.notEqual(prepared, source);
  assert.deepEqual(prepared[0], { ...source[0], netCents: 700, refundCents: 300, unmatchedRefund: false });
  assert.equal(prepared[1].netCents, 200);
  assert.equal(prepared[1].unmatchedRefund, false);
  assert.equal(prepared[3].netCents, 2500);
  assert.equal(prepared[4].netCents, 0);
  assert.equal(prepared[4].refundCents, 0);
  assert.equal(prepared[6].netCents, 900);
  assert.equal(prepared[6].refundCents, 0);
  assert.equal(prepared[6].unmatchedRefund, true);
  assert.equal(source[0].netCents, undefined);
});

test('prepareBill 不对多笔候选支出产生歧义扣款', () => {
  const prepared = prepareBill([
    row({ merchantOrderId: 'AMB' }),
    row({ merchantOrderId: 'AMB', amountCents: 500 }),
    row({ direction: '不计收支', status: '退款成功', merchantOrderId: 'AMB', amountCents: 300 }),
    row({ merchantOrderId: '', amountCents: 600 }),
    row({ direction: '不计收支', status: '退款成功', merchantOrderId: '', amountCents: 100 }),
  ]);

  assert.deepEqual(prepared.slice(0, 3).map((item) => [item.netCents, item.refundCents]), [[1000, 0], [500, 0], [300, 0]]);
  assert.deepEqual(prepared.slice(3).map((item) => [item.netCents, item.refundCents]), [[600, 0], [100, 0]]);
});

test('summarizeBill 支持含首尾日期及分类、方向筛选，退款归属原交易月份', () => {
  const prepared = prepareBill([
    row({ time: '2026-01-31 23:00:00', merchantOrderId: 'JAN', amountCents: 1000 }),
    row({ time: '2026-02-02 08:00:00', direction: '不计收支', status: '退款成功', merchantOrderId: 'JAN', amountCents: 250 }),
    row({ time: '2026-02-01 00:00:00', direction: '收入', category: '工资', amountCents: 3000 }),
    row({ time: '2026-02-28 23:59:59', direction: '支出', category: '交通', amountCents: 400 }),
    row({ time: '2026-03-01 00:00:00', direction: '收入', category: '工资', amountCents: 900 }),
  ]);
  const february = summarizeBill(prepared, { startDate: '2026-02-01', endDate: '2026-02-28' });

  assert.equal(february.rows.length, 3);
  assert.deepEqual(totalsOf(february.totals), { count: 3, incomeCents: 3000, expenseCents: 400, neutralCents: 250, balanceCents: 2600 });
  assert.deepEqual(february.trend.map((item) => item.key), ['2026-02']);
  assert.deepEqual(february.byCategory.map((item) => item.key).sort(), ['交通', '工资', '餐饮']);

  const january = summarizeBill(prepared, { startDate: '2026-01-31', endDate: '2026-01-31' });
  assert.deepEqual(totalsOf(january.totals), { count: 1, incomeCents: 0, expenseCents: 750, neutralCents: 0, balanceCents: -750 });

  const filtered = summarizeBill(prepared, { startDate: '2026-02-01', endDate: '2026-02-28', category: '交通', direction: '支出', granularity: 'day' });
  assert.equal(filtered.rows.length, 1);
  assert.deepEqual(totalsOf(filtered.totals), { count: 1, incomeCents: 0, expenseCents: 400, neutralCents: 0, balanceCents: -400 });
  assert.equal(filtered.trend[0].key, '2026-02-28');
});

test('summarizeBill 空结果返回零汇总和空聚合数组', () => {
  const empty = summarizeBill(prepareBill([row()]), { startDate: '2026-02-01', endDate: '2026-02-28', category: '不存在' });

  assert.deepEqual(empty.rows, []);
  assert.deepEqual(totalsOf(empty.totals), { count: 0, incomeCents: 0, expenseCents: 0, neutralCents: 0, balanceCents: 0 });
  assert.deepEqual(empty.byCategory, []);
  assert.deepEqual(empty.trend, []);
});

test('内部转账单独汇总，保留收支口径并计入对象交易额', () => {
  const entries = prepareBill([
    row({ direction: DIRECTION.INTERNAL, amountCents: 2500, counterparty: '甲', category: '账户划转' }),
    row({ direction: DIRECTION.INCOME, amountCents: 1000, counterparty: '甲', category: '工资' }),
    row({ direction: DIRECTION.EXPENSE, amountCents: 300, counterparty: '甲', category: '餐饮' }),
  ]);
  const summary = summarizeBill(entries);
  const merchant = summary.byCounterparty.find(group => group.key === '甲');
  const transferOnly = summarizeBill(entries, { direction: DIRECTION.INTERNAL });

  assert.equal(summary.totals.count, 3);
  assert.equal(summary.totals.internalCount, 1);
  assert.equal(summary.totals.internalCents, 2500);
  assert.deepEqual(
    [summary.totals.incomeCents, summary.totals.expenseCents, summary.totals.neutralCents, summary.totals.balanceCents],
    [1000, 300, 0, 700],
  );
  assert.equal(merchant.count, 3);
  assert.equal(merchant.internalCount, 1);
  assert.equal(merchant.internalCents, 2500);
  assert.equal(merchant.totalCents, 3800);
  assert.deepEqual(merchant.byCategory.find(item => item.key === '账户划转'), { key: '账户划转', totalCents: 2500 });
  assert.equal(merchant.lastTime, '2026-01-15 12:00:00');
  assert.equal(transferOnly.rows.length, 1);
  assert.equal(transferOnly.totals.internalCents, 2500);
  assert.equal(transferOnly.totals.balanceCents, 0);
  assert.equal(transferOnly.byCounterparty[0].totalCents, 2500);
});

test('交易对象交易额纳入净支出、收入、中性退款及内部转账，收支结余口径不变', () => {
  const entries = prepareBill([
    row({ counterparty: '综合对象', category: '消费', merchantOrderId: 'PART', amountCents: 1000 }),
    row({ counterparty: '综合对象', category: '退款', direction: DIRECTION.NEUTRAL,
      status: '退款成功', merchantOrderId: 'PART', amountCents: 200 }),
    row({ counterparty: '综合对象', category: '消费', merchantOrderId: 'FULL', amountCents: 300 }),
    row({ counterparty: '综合对象', category: '退款', direction: DIRECTION.NEUTRAL,
      status: '退款成功', merchantOrderId: 'FULL', amountCents: 300 }),
    row({ counterparty: '综合对象', category: '收入', direction: DIRECTION.INCOME, amountCents: 500 }),
    row({ counterparty: '综合对象', category: '划转', direction: DIRECTION.INTERNAL, amountCents: 700 }),
    row({ counterparty: '仅内部', category: '划转', direction: DIRECTION.INTERNAL, amountCents: 900 }),
    row({ counterparty: '仅中性', category: '其他', direction: DIRECTION.NEUTRAL, amountCents: 400 }),
    row({ counterparty: '零金额', category: '关闭', status: '交易关闭', amountCents: 600 }),
  ]);
  const summary = summarizeBill(entries);
  const byKey = new Map(summary.byCounterparty.map(group => [group.key, group]));
  assert.deepEqual([summary.totals.incomeCents, summary.totals.expenseCents, summary.totals.balanceCents], [500, 800, -300]);
  assert.deepEqual([byKey.get('综合对象').incomeCents, byKey.get('综合对象').expenseCents,
    byKey.get('综合对象').neutralCents, byKey.get('综合对象').internalCents,
    byKey.get('综合对象').totalCents], [500, 800, 500, 700, 2500]);
  assert.equal(byKey.get('综合对象').byCategory.find(item => item.key === '退款').totalCents, 500);
  assert.equal(byKey.get('仅内部').totalCents, 900);
  assert.equal(byKey.get('仅中性').totalCents, 400);
  assert.equal(byKey.get('零金额').totalCents, 0);
  assert.deepEqual(sortCounterparties(summary.byCounterparty).map(group => group.key),
    ['综合对象', '仅内部', '仅中性', '零金额']);
});

test('merchantKey 按来源平台隔离相同商户订单号的退款匹配', () => {
  const prepared = prepareBill([
    row({ merchantOrderId: 'SAME', origins: [{ kind: 'alipay' }], amountCents: 1000 }),
    row({ direction: DIRECTION.NEUTRAL, status: '退款成功', merchantOrderId: 'SAME', origins: [{ kind: 'wechat' }], amountCents: 400 }),
  ]);

  assert.equal(prepared[0].refundCents, 0);
  assert.equal(prepared[0].netCents, 1000);
  assert.equal(prepared[1].unmatchedRefund, true);
});

test('filterBill 支持分类和交易对方多选，空对方名称按空字符串筛选', () => {
  const entries = prepareBill([
    row({ category: '餐饮', counterparty: '甲' }),
    row({ category: '交通', counterparty: '乙', amountCents: 200 }),
    row({ category: '交通', counterparty: '', amountCents: 300 }),
    row({ category: '工资', direction: '收入', counterparty: '丙', amountCents: 400 }),
  ]);

  assert.deepEqual(filterBill(entries, { categories: ['餐饮', '交通'], counterparties: ['乙', ''] }), entries.slice(1, 3));
  assert.deepEqual(filterBill(entries, { category: '工资', categories: ['餐饮'] }), [entries[0], entries[3]]);
  assert.equal(filterBill(entries, { categories: [], counterparties: [] }).length, 4);
});

test('summarizeBill 返回按交易对方汇总，退款按抵扣后支出计算且中性流水计入最近时间', () => {
  const entries = prepareBill([
    row({ time: '2026-01-10 09:00:00', merchantOrderId: 'REF-1', amountCents: 1000, counterparty: '甲' }),
    row({ time: '2026-01-12 09:00:00', direction: '不计收支', status: '退款成功', merchantOrderId: 'REF-1', amountCents: 300, counterparty: '甲' }),
    row({ time: '2026-01-15 09:00:00', direction: '收入', amountCents: 500, counterparty: '甲' }),
    row({ time: '2026-01-20 09:00:00', direction: '不计收支', amountCents: 80, counterparty: '' }),
  ]);
  const groups = summarizeBill(entries).byCounterparty;
  const merchant = groups.find(group => group.key === '甲');
  const unnamed = groups.find(group => group.key === '');

  assert.deepEqual(
    [merchant.incomeCents, merchant.expenseCents, merchant.neutralCents, merchant.totalCents, merchant.lastTime],
    [500, 700, 300, 1500, '2026-01-15 09:00:00'],
  );
  assert.deepEqual([unnamed.totalCents, unnamed.lastTime], [80, '2026-01-20 09:00:00']);
});

test('对象内按分类合计降序，跨月退款抵扣原分类，筛选后重新排名', () => {
  const entries = prepareBill([
    row({ category: '交通', amountCents: 900, merchantOrderId: 'A' }),
    row({ category: '餐饮', amountCents: 350 }),
    row({ category: '餐饮', amountCents: 400, direction: '收入' }),
    row({ category: '交通', amountCents: 5000, counterparty: '另一商户' }),
    row({ time: '2026-02-01 12:00:00', category: '退款', direction: '不计收支',
      status: '退款成功', amountCents: 300, merchantOrderId: 'A' }),
    row({ time: '2026-02-02 12:00:00', category: '交通', amountCents: 200 }),
  ]);
  const { byCounterparty } = summarizeBill(entries);
  assert.deepEqual(byCounterparty[0].byCategory, [
    { key: '交通', totalCents: 800 }, { key: '餐饮', totalCents: 750 }, { key: '退款', totalCents: 300 },
  ]);
  const january = summarizeBill(entries, { endDate: '2026-01-31', categories: ['餐饮', '交通'] });
  assert.deepEqual(january.byCounterparty[0].byCategory, [
    { key: '餐饮', totalCents: 750 }, { key: '交通', totalCents: 600 },
  ]);
  assert.equal(january.byCounterparty[0].totalCents, 1350);
});

test('账单明细和交易对方排序返回稳定的新数组', () => {
  const rows = [
    { time: '2026-01-02', amountCents: 100, netCents: 70 },
    { time: '2026-01-01', amountCents: 200, netCents: 70 },
    { time: '2026-01-01', amountCents: 200, netCents: 50 },
  ];
  const groups = [
    { key: '甲', totalCents: 100, incomeCents: 50, expenseCents: 50, lastTime: '2026-01-02' },
    { key: '乙', totalCents: 100, incomeCents: 80, expenseCents: 20, lastTime: '2026-01-03' },
    { key: '丙', totalCents: 50, incomeCents: 40, expenseCents: 10, lastTime: '2026-01-03' },
  ];

  assert.deepEqual(sortBillRows(rows, 'time', 'asc').map(item => item.amountCents), [200, 200, 100]);
  assert.deepEqual(sortBillRows(rows, 'amountCents', 'desc').map(item => item.netCents), [70, 50, 70]);
  assert.deepEqual(sortBillRows(rows, 'netCents', 'asc').map(item => item.netCents), [50, 70, 70]);
  assert.deepEqual(sortCounterparties(groups).map(item => item.key), ['甲', '乙', '丙']);
  assert.deepEqual(sortCounterparties(groups, 'incomeCents', 'asc').map(item => item.key), ['丙', '甲', '乙']);
  assert.deepEqual(sortCounterparties(groups, 'lastTime', 'desc').map(item => item.key), ['乙', '丙', '甲']);
  assert.deepEqual(groups.map(item => item.key), ['甲', '乙', '丙']);
});

test('倒序 CSV 的关闭订单只归零一次，部分退款计入原分类，分类和趋势与总账一致', () => {
  const csv = [
    '交易时间,交易分类,交易对方,收/支,金额,交易状态,商家订单号,',
    '2025-02-03 10:04:00,退款,乙,不计收支,12.30,退款成功,002,',
    '2025-02-03 10:03:00,退款,甲,不计收支,0.20,退款成功,001,',
    '2025-02-03 10:02:00,交通,乙,支出,12.30,交易关闭,002,',
    '2025-01-03 10:01:00,餐饮,甲,支出,1.30,交易成功,001\t,',
    '2025-01-03 10:00:00,工资,丙,收入,2.00,交易成功,003,',
  ].join('\r\n');
  const entries = prepareBill(parseAlipayCsv(csv));
  const { totals, byCategory, trend } = summarizeBill(entries);
  assert.deepEqual(totalsOf(totals), { count: 5, incomeCents: 200, expenseCents: 110, neutralCents: 1250, balanceCents: 90 });
  assert.equal(totals.refundCents, 1250);
  assert.equal(byCategory.find(group => group.key === '餐饮').expenseCents, 110);
  assert.deepEqual(trend.map(group => [group.key, group.expenseCents]), [['2025-01', 110], ['2025-02', 0]]);
  assert.throws(() => summarizeBill(entries, { startDate: '2025-02-03', endDate: '2025-01-03' }), /开始日期/);
});

test('账单按币种筛选和汇总，未标币种视为 CNY', () => {
  const entries = prepareBill([
    row({ amountCents: 1000 }),
    row({ currency: 'CNY', direction: DIRECTION.INCOME, amountCents: 2000 }),
    row({ currency: 'USD', amountCents: 300 }),
  ]);

  assert.deepEqual(filterBill(entries, { currency: 'CNY' }), entries.slice(0, 2));
  assert.deepEqual(filterBill(entries, { currency: 'USD' }), entries.slice(2));
  const summaries = summarizeByCurrency(entries);
  assert.deepEqual(Object.keys(summaries), ['CNY', 'USD']);
  assert.equal(summaries.CNY.totals.count, 2);
  assert.equal(summaries.CNY.totals.balanceCents, 1000);
  assert.equal(summaries.USD.totals.expenseCents, 300);
  assert.deepEqual(Object.keys(summarizeByCurrency(entries, { currency: 'USD' })), ['USD']);
  assert.deepEqual(summarizeByCurrency(entries, { category: 'missing' }), {});
  assert.throws(() => filterBill(entries, { currency: 'EUR' }), RangeError);
});

test('单币种汇总接口拒绝混币，prepareBill 不跨币种关联退款', () => {
  const mixed = prepareBill([
    row({ merchantOrderId: 'SAME', currency: 'USD', amountCents: 1000 }),
    row({ merchantOrderId: 'SAME', currency: 'CNY', direction: DIRECTION.NEUTRAL,
      status: '退款成功', amountCents: 400 }),
    row({ currency: 'USD', direction: DIRECTION.INTERNAL, amountCents: 200 }),
    row({ currency: 'CNY', direction: DIRECTION.INCOME, amountCents: 500 }),
  ]);

  assert.equal(mixed[0].refundCents, 0);
  assert.equal(mixed[1].unmatchedRefund, true);
  assert.throws(() => summarizeBill(mixed), /混合币种/);
  assert.throws(() => summarizeOverview(mixed), /混合币种/);
  assert.throws(() => summarizeCounterparties(mixed), /混合币种/);
  const usdSummary = summarizeByCurrency(mixed).USD;
  assert.equal(usdSummary.totals.internalCents, 200);
  assert.equal(usdSummary.totals.balanceCents, -1000);
  assert.equal(usdSummary.byCounterparty[0].balanceCents, -1000);
});
