const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mergeBills, BILL_SOURCE } = require('../../resources/scripts/common/apps/bill/bill_merge.js');
const { prepareBill, summarizeBill } = require('../../resources/scripts/common/apps/bill/bill_summary.js');

/** 构造完全虚构的账单行。 */
function row(overrides = {}) {
  return {
    time: '2026-04-05 10:11:12',
    category: '餐饮',
    counterparty: '虚构商户甲',
    description: '虚构商品',
    direction: '支出',
    amountCents: 1234,
    paymentMethod: '余额',
    status: '交易成功',
    orderId: 'fake-order-001',
    merchantOrderId: 'fake-merchant-001',
    note: '',
    ...overrides,
  };
}

/** 构造日期精度不同、金额一致的两个来源。 */
function statements() {
  const purchase = row({ paymentMethod: '招商银行储蓄卡(0031)&红包' });
  const debit = row({
    time: purchase.time.slice(0, 10), currency: 'CNY', accountLast4: '0031', category: '快捷支付',
    merchantOrderId: '', orderId: '', pageNumber: 2, paymentMethod: '招商银行（尾号0031）',
  });
  return [
    { name: '支付.csv', kind: BILL_SOURCE.ALIPAY, rows: [purchase] },
    { name: '银行.pdf', kind: BILL_SOURCE.CMB, rows: [debit] },
  ];
}

test('日期精度不同的唯一匹配优先支付宝分类，跨页重复银行记录仍可追溯', () => {
  const [alipay, bank] = statements();
  const copy = { ...bank, rows: [{ ...bank.rows[0], pageNumber: 1 }] };
  for (const sources of [[bank, alipay, copy], [alipay, bank, copy]]) {
    const { rows, duplicateCount } = mergeBills(sources);
    assert.equal(duplicateCount, 2);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].category, '餐饮 · 支付宝');
    assert.equal(rows[0].time, alipay.rows[0].time);
    assert.deepEqual(rows[0].origins.map(origin => origin.row), [alipay.rows[0], bank.rows[0], copy.rows[0]]);
  }
  assert.equal(mergeBills([bank]).rows[0].category, '快捷支付 · 招商银行');
  assert.equal(alipay.rows[0].category, '餐饮');
});

test('支付宝不计收支时按银行方向汇总，原始来源及单独选择支付宝时的标记不变', () => {
  for (const direction of ['收入', '支出']) {
    const [alipay, bank] = statements();
    alipay.rows[0].direction = '不计收支';
    bank.rows[0].direction = direction;
    for (const sources of [[alipay, bank], [bank, alipay]]) {
      const { rows, duplicateCount } = mergeBills(sources);
      assert.equal(duplicateCount, 1);
      assert.equal(rows[0].direction, direction);
      assert.equal(rows[0].category, '餐饮 · 支付宝');
      assert.deepEqual(rows[0].origins.map(origin => origin.row.direction), ['不计收支', direction]);
      const { totals } = summarizeBill(prepareBill(rows));
      assert.equal(totals.neutralCents, 0);
      assert.equal(totals.balanceCents, direction === '收入' ? 1234 : -1234);
    }
    assert.equal(mergeBills([alipay]).rows[0].direction, '不计收支');
  }
});

test('中性交易可匹配两个方向时保留歧义，同日同额的明确收入和支出仍各自匹配', () => {
  const [alipay, bank] = statements();
  bank.rows.push({ ...bank.rows[0], direction: '收入' });
  alipay.rows[0].direction = '不计收支';
  assert.equal(mergeBills([alipay, bank]).rows.length, 3);
  alipay.rows[0].direction = '支出';
  alipay.rows.push({ ...alipay.rows[0], direction: '收入', orderId: 'income' });
  assert.deepEqual(mergeBills([alipay, bank]).rows.map(row => row.direction), ['支出', '收入']);
  alipay.rows[0].direction = '不计收支';
  bank.rows.shift();
  assert.equal(mergeBills([alipay, bank]).rows.length, 3);
});

test('双方有时分秒时严格匹配，无尾号、日期或金额等条件不同时保留两笔', () => {
  const [alipay, bank] = statements();
  const exact = alipay.rows[0].time;
  for (const change of [
    { time: '2026-04-05 10:11:13' }, { time: '2026-04-06' }, { direction: '收入' },
    { amountCents: 1235 }, { accountLast4: '' }, { accountLast4: '0032' }, { currency: 'USD' },
  ]) {
    assert.equal(mergeBills([alipay, { ...bank, rows: [{ ...bank.rows[0], ...change }] }]).rows.length, 2);
  }
  bank.rows[0].time = exact;
  assert.equal(mergeBills([alipay, bank]).rows.length, 1);
  alipay.rows[0].paymentMethod = '其他银行储蓄卡(0031)';
  assert.equal(mergeBills([alipay, bank]).rows.length, 2);
});

test('同日同额有多个候选时不猜测，跨平台同名分类分别汇总和筛选', () => {
  const [alipay, bank] = statements();
  bank.rows[0].category = '餐饮';
  alipay.rows.push({ ...alipay.rows[0], orderId: '另一单', time: '2026-04-05 13:00:00' });
  const { rows } = mergeBills([alipay, bank]);
  assert.equal(rows.length, 3);
  const prepared = prepareBill(rows);
  assert.deepEqual(summarizeBill(prepared).byCategory.map(group => group.key), ['餐饮 · 支付宝', '餐饮 · 招商银行']);
  assert.equal(summarizeBill(prepared, { categories: ['餐饮 · 招商银行'] }).totals.count, 1);
  alipay.rows.pop();
  bank.rows.push({ ...bank.rows[0], balanceCents: 456 });
  assert.equal(mergeBills([bank, alipay]).rows.length, 3);
});

test('跨文件相同流水按每个文件最大出现次数合并，且后导入字段优先', () => {
  const firstCopies = [row(), row({ note: '文件内重复' }), row({ note: '文件内重复' })];
  const newer = row({ status: '退款处理中', note: '更新状态' });
  const result = mergeBills([
    { name: '旧账单.csv', rows: firstCopies },
    { name: '新账单.csv', rows: [newer, row({ status: '退款处理中', note: '更新状态' })] },
  ]);

  assert.equal(result.rows.length, 3);
  assert.equal(result.duplicateCount, 2);
  assert.deepEqual(result.rows, [newer, row({ status: '退款处理中', note: '更新状态' }), firstCopies[2]]);
});

test('较新来源重复次数较少时保留旧槽位的原金额', () => {
  const first = row({ orderId: 'fake-order-amount', amountCents: 1000 });
  const second = row({ orderId: 'fake-order-amount', amountCents: 2400, note: '同文件重复' });
  const updated = row({ orderId: 'fake-order-amount', amountCents: 500, status: '退款处理中' });
  const result = mergeBills([
    { name: '早期.csv', rows: [first, second] },
    { name: '后期.csv', rows: [updated] },
  ]);

  assert.deepEqual(result, { rows: [updated, second], duplicateCount: 1 });
});

test('重复流水交错出现时保留首次出现时的行序', () => {
  const firstA = row({ orderId: 'fake-order-interleave-a', note: '旧 A1' });
  const onlyB = row({ orderId: 'fake-order-interleave-b', note: '旧 B' });
  const secondA = row({ orderId: 'fake-order-interleave-a', note: '旧 A2' });
  const newA = row({ orderId: 'fake-order-interleave-a', note: '新 A' });
  const newB = row({ orderId: 'fake-order-interleave-b', note: '新 B' });
  const result = mergeBills([
    { name: '旧.csv', rows: [firstA, onlyB, secondA] },
    { name: '新.csv', rows: [newA, newB] },
  ]);

  assert.deepEqual(result, { rows: [newA, newB, secondA], duplicateCount: 2 });
});

test('同一文件中的重复行全部保留，取消选择的来源不影响结果', () => {
  const duplicate = row({ orderId: 'fake-order-002' });
  const result = mergeBills([{ name: '仅选中的文件.csv', rows: [duplicate, duplicate] }]);

  assert.deepEqual(result, { rows: [duplicate, duplicate], duplicateCount: 0 });
  assert.deepEqual(mergeBills([]), { rows: [], duplicateCount: 0 });
});

test('同名文件仍按来源分别计数，不依赖文件名识别重复', () => {
  const oldRow = row({ orderId: 'fake-order-003', status: '交易成功' });
  const newRow = row({ orderId: 'fake-order-003', status: '交易关闭' });
  const result = mergeBills([
    { name: '导出.csv', rows: [oldRow] },
    { name: '导出.csv', rows: [newRow] },
  ]);

  assert.deepEqual(result, { rows: [newRow], duplicateCount: 1 });
});

test('订单号和收支方向共同识别，退款不会与原交易合并', () => {
  const purchase = row({ orderId: 'fake-order-004', direction: '支出', status: '交易成功' });
  const refund = row({ orderId: 'fake-order-004', direction: '不计收支', status: '退款成功', amountCents: 500 });
  const result = mergeBills([
    { name: 'A.csv', rows: [purchase] },
    { name: 'B.csv', rows: [row({ ...purchase, status: '交易关闭' }), refund] },
  ]);

  assert.equal(result.rows.length, 2);
  assert.equal(result.duplicateCount, 1);
  assert.equal(result.rows[0].status, '交易关闭');
  assert.equal(result.rows[1].status, '退款成功');
});

test('无订单号或占位订单号时按全部规范化明细匹配，而不只看商家订单号', () => {
  const noId = row({ orderId: '', merchantOrderId: 'shared-merchant-id', description: '相同明细' });
  const whitespaceId = row({ orderId: ' / ', merchantOrderId: 'shared-merchant-id', description: '相同明细' });
  const differentDetail = row({ orderId: '暂无', merchantOrderId: 'shared-merchant-id', description: '不同明细' });
  const result = mergeBills([
    { name: '第一份.csv', rows: [noId, differentDetail] },
    { name: '第二份.csv', rows: [whitespaceId, row({ ...differentDetail, note: '另一个备注' })] },
  ]);

  assert.equal(result.rows.length, 3);
  assert.equal(result.duplicateCount, 1);
  assert.equal(result.rows[0], whitespaceId);
});

test('字符串首尾空白和 Unicode NFC 差异规范化后匹配，原始行不被改动', () => {
  const original = row({ orderId: '', counterparty: ' 虚构商户 e\u0301 ' });
  const newer = row({ orderId: '', counterparty: '虚构商户 é' });
  const before = structuredClone(original);
  const result = mergeBills([
    { name: '一.csv', rows: [original] },
    { name: '二.csv', rows: [newer] },
  ]);

  assert.deepEqual(result, { rows: [newer], duplicateCount: 1 });
  assert.deepEqual(original, before);
});

test('重叠账单先去重再关联跨文件退款，切换文件范围可恢复完整原单', () => {
  const purchase = row({ amountCents: 5000 });
  const overlap = row({ orderId: '002', merchantOrderId: 'B', amountCents: 1500 });
  const refund = row({
    time: '2026-05-01 12:00:00', orderId: '003', status: '退款成功',
    category: '退款', direction: '不计收支', amountCents: 2000,
  });
  const april = { name: '四月.csv', rows: [purchase, overlap] };
  const may = { name: '五月.csv', rows: [overlap, refund] };
  const merged = mergeBills([april, may, may]);
  assert.equal(merged.duplicateCount, 3);
  const report = summarizeBill(prepareBill(merged.rows));
  assert.equal(report.totals.count, 3);
  assert.equal(report.totals.expenseCents, 4500);
  assert.equal(report.byCounterparty[0].totalCents, 6500);
  assert.equal(report.byCounterparty[0].lastTime, refund.time);
  assert.equal(summarizeBill(prepareBill(mergeBills([april]).rows)).totals.expenseCents, 6500);
  const mayOnly = prepareBill(mergeBills([may]).rows);
  assert.equal(mayOnly[1].unmatchedRefund, true);
  assert.equal(summarizeBill(mayOnly).totals.expenseCents, 1500);
});

/** 构造同一张示例银行卡支付的微信流水。 */
function wechat(overrides = {}) {
  const payment = row({ category: '商户消费', paymentMethod: '招行储蓄卡（0031）', ...overrides });
  return { name: '微信.xlsx', kind: BILL_SOURCE.WECHAT, rows: [payment] };
}

test('三方分类及来源顺序固定，去掉高优先级文件后恢复原平台分类', () => {
  const [a, b] = statements();
  const w = wechat();
  for (const sources of [[a, w, b], [w, b, a], [b, a, w], [w, a, b], [a, b, w], [b, w, a]]) {
    const result = mergeBills(sources);
    assert.equal(result.duplicateCount, 2);
    assert.equal(result.rows[0].category, '餐饮 · 支付宝');
    assert.deepEqual(result.rows[0].origins.map(origin => origin.kind), ['支付宝', '微信', '招商银行']);
  }
  const pair = mergeBills([b, w, w]);
  assert.equal(pair.rows.length, 1);
  assert.equal(pair.rows[0].category, '商户消费 · 微信');
  assert.equal(pair.rows[0].direction, '支出');
  assert.equal(pair.rows[0].origins.length, 3);
  assert.equal(mergeBills([w, a]).rows[0].category, '餐饮 · 支付宝');
  assert.equal(mergeBills([b]).rows[0].category, '快捷支付 · 招商银行');
});

test('两种钱包同日同卡同额但不同秒时，日精度银行流水不能任选其中之一', () => {
  const [a, b] = statements();
  const w = wechat({ time: '2026-04-05 12:00:03' });
  assert.equal(mergeBills([w, a, b]).rows.length, 3);
  b.rows[0].time = w.rows[0].time;
  const result = mergeBills([b, w, a]);
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows.find(r => r.origins.length === 2).category, '商户消费 · 微信');
  w.rows[0].paymentMethod = '北京银行储蓄卡(0031)';
  assert.equal(mergeBills([b, w, a]).rows.length, 3);
});

test('本人零钱提现按实际到账匹配，计入内部转账，原始金额和来源不变', () => {
  const [, bank] = statements();
  const wallet = wechat({ category: '零钱提现', direction: '不计收支', note: '服务费¥0.05', status: '提现已到账' });
  bank.rows[0].direction = '收入';
  bank.rows[0].amountCents = 1229;
  const { rows } = mergeBills([bank, wallet]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].direction, '内部转账');
  assert.equal(rows[0].category, '零钱提现 · 微信');
  assert.equal(rows[0].transferFeeCents, 5);
  assert.deepEqual(rows[0].origins.map(o => o.row.amountCents), [1234, 1229]);
  const { totals } = summarizeBill(prepareBill(rows));
  assert.equal(totals.internalCents, 1234);
  assert.equal(totals.balanceCents, 0);
  assert.equal(mergeBills([wallet]).rows[0].direction, '不计收支');
  assert.equal(mergeBills([bank]).rows[0].direction, '收入');
  wallet.rows[0].note = '无明确手续费';
  assert.equal(mergeBills([bank, wallet]).rows.length, 2);
  bank.rows[0].amountCents = 1234;
  assert.equal(mergeBills([bank, wallet]).rows[0].direction, '内部转账');
  bank.rows[0].direction = '支出';
  assert.equal(mergeBills([bank, wallet]).rows.length, 2);
});

test('银行卡向本人微信、支付宝充值支持两侧方向相反，失败或卡号不明时不认定', () => {
  const [a, b] = statements();
  Object.assign(a.rows[0], { category: '账户存取', description: '充值-余额充值', direction: '收入' });
  const w = wechat({ category: '零钱充值', direction: '不计收支' });
  for (const wallet of [a, w]) {
    const { rows } = mergeBills([b, wallet]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].direction, '内部转账');
    for (const change of [
      { paymentMethod: '招商银行储蓄卡(0032)' }, { paymentMethod: '余额', counterparty: '招商银行(0031)' },
      { paymentMethod: '招商银行(0031)&招行(0045)' }, { status: '充值失败' },
    ]) {
      const invalid = { ...wallet, rows: [{ ...wallet.rows[0], ...change }] };
      assert.equal(mergeBills([b, invalid]).rows.length, 2);
    }
  }
});

test('余额宝转出到银行卡属于内部转账，普通转账、商户充值、信用卡还款不属于内部转账', () => {
  const [a, b] = statements();
  Object.assign(a.rows[0], { category: '投资理财', description: '余额宝-转出到银行卡', direction: '不计收支' });
  b.rows[0].direction = '收入';
  assert.equal(mergeBills([a, b]).rows[0].direction, '内部转账');
  b.rows[0].direction = '支出';
  for (const change of [
    { category: '信用借还', description: '信用卡还款' },
    { category: '充值缴费', description: '游戏余额充值' },
  ]) {
    Object.assign(a.rows[0], change);
    assert.equal(mergeBills([a, b]).rows[0].direction, '支出');
  }
  const transfer = wechat({ category: '转账' });
  assert.equal(mergeBills([b, transfer]).rows[0].direction, '支出');
  transfer.rows[0].direction = '收入';
  assert.equal(mergeBills([b, transfer]).rows.length, 2);
});

/** 美团原单。明细里保留实付额，支付渠道可能只承担其中一部分。 */
function meituan(overrides = {}) {
  const payment = row({
    category: '美团还款', transactionType: '还款', description: '【美团月付】自动还款',
    counterparty: '美团月付', status: '还款', amountCents: 2000, orderId: 'mt-1',
    paymentMethod: '美团余额+招商银行储蓄卡(0031)', createdTime: '2026-04-05 10:10:00', ...overrides,
  });
  return { name: '美团.csv', kind: BILL_SOURCE.MEITUAN, rows: [payment] };
}

test('混合银行卡还款限同日同卡、银行对方为美团、支出较小且互为唯一', () => {
  const [, bank] = statements();
  const debit = { ...bank.rows[0], counterparty: '（特约）美团' };
  bank.rows = [debit];
  for (const paymentMethod of ['美团余额+招商银行储蓄卡(0031)', '招商银行储蓄卡(0031)+美团余额']) {
    const order = meituan({ paymentMethod });
    const [merged] = mergeBills([bank, order]).rows;
    assert.equal(merged.direction, '内部转账');
    assert.equal(merged.amountCents, 2000);
    assert.deepEqual(merged.origins.map(o => o.row.amountCents), [2000, 1234]);
    assert.equal(mergeBills([order]).rows[0].direction, '内部转账');
    for (const change of [
      { time: '2026-04-06' }, { accountLast4: '0032' }, { accountLast4: '' },
      { counterparty: '美团以外的商户' }, { direction: '收入' }, { amountCents: 2000 },
      { amountCents: 2001 }, { amountCents: 0 },
    ]) {
      assert.equal(mergeBills([order, { ...bank, rows: [{ ...debit, ...change }] }]).rows.length, 2);
    }
    const timed = { ...bank, rows: [{ ...debit, time: '2026-04-05 10:12:30', counterparty: '美团' }] };
    assert.equal(mergeBills([timed, order]).rows.length, 1);
    const multiple = { ...bank, rows: [debit, { ...debit, amountCents: 800 }] };
    assert.equal(mergeBills([order, multiple]).rows.length, 3);
    assert.equal(mergeBills([meituan({ transactionType: '支付', paymentMethod }), bank]).rows.length, 2);
  }
  const plain = meituan({ paymentMethod: '招商银行储蓄卡(0031)' });
  assert.equal(mergeBills([plain, bank]).rows.length, 2);
});

test('微信和支付宝的混付及全额支付均可再关联合适的银行卡，按美团金额计一次', () => {
  const [alipay, bank] = statements();
  for (const wallet of [alipay, wechat({ paymentMethod: '招商银行储蓄卡(0031)' })]) {
    const channel = wallet.kind + '支付';
    for (const paymentMethod of [channel, '美团余额+' + channel, channel + '+美团余额']) {
      const amountCents = paymentMethod === channel ? 1234 : 2000;
      const mt = meituan({ paymentMethod, amountCents });
      for (const sources of [[wallet, bank, mt], [mt, bank, wallet], [bank, mt, wallet]]) {
        const result = mergeBills(sources);
        assert.equal(result.rows.length, 1);
        assert.equal(result.rows[0].amountCents, amountCents);
        assert.equal(result.rows[0].category, '美团还款 · 美团');
        assert.deepEqual(result.rows[0].origins.map(o => o.kind), ['美团', wallet.kind, '招商银行']);
        const { totals } = summarizeBill(prepareBill(result.rows));
        assert.equal(totals.internalCents, amountCents);
        assert.equal(totals.expenseCents, 0);
      }
      assert.equal(mergeBills([wallet, meituan({ paymentMethod, amountCents: 1000 })]).rows.length, 2);
      const wrongAmount = paymentMethod === channel ? 2000 : 1234;
      assert.equal(mergeBills([wallet, meituan({ paymentMethod, amountCents: wrongAmount })]).rows.length, 2);
    }
  }
});

test('渠道时间仅接受同秒或带美团标识且成功前五秒内的唯一交易', () => {
  const mt = meituan({ paymentMethod: '微信支付', amountCents: 1234 });
  const early = { time: '2026-04-05 10:11:08', counterparty: '美团' };
  assert.equal(mergeBills([mt, wechat(early)]).rows.length, 1);
  for (const change of [
    { counterparty: '其他' }, { time: '2026-04-05 10:11:06' }, { time: '2026-04-05 10:11:13' },
    { time: '2026-04-06 10:11:12' }, { direction: '收入' }, { status: '支付失败' },
  ]) {
    assert.equal(mergeBills([mt, wechat({ ...early, ...change })]).rows.length, 2);
  }
  const two = wechat(early);
  two.rows.push({ ...two.rows[0], orderId: 'wx-2' });
  assert.equal(mergeBills([two, mt]).rows.length, 3);
  assert.equal(mergeBills([mt, statements()[0]]).rows.length, 2);
});

test('花呗成功还款无论是否匹配银行都归为内部转账，失败和普通花呗消费不转类', () => {
  const [a, b] = statements();
  const item = a.rows[0];
  Object.assign(item, { description: '花呗自动还款', category: '信用借还', direction: '不计收支', status: '还款成功' });
  for (const files of [[a], [a, b]]) {
    const { rows } = mergeBills(files);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].direction, '内部转账');
    assert.equal(rows[0].origins[0].row.direction, '不计收支');
  }
  const income = { ...b, rows: [{ ...b.rows[0], direction: '收入' }] };
  assert.equal(mergeBills([a, income]).rows.length, 2);
  item.status = '还款失败';
  assert.equal(mergeBills([a, b]).rows.length, 2);
  assert.equal(mergeBills([a]).rows[0].direction, '不计收支');
  Object.assign(item, { description: '餐饮', status: '交易成功', direction: '支出', paymentMethod: '花呗' });
  assert.equal(mergeBills([a]).rows[0].direction, '支出');
});

test('跨文件多次美团退款按商家单号前缀抵扣，超额、歧义和跨平台不能误抵', () => {
  const purchase = meituan({ transactionType: '支付', category: '美团支出', description: '商户',
    paymentMethod: '美团月付', merchantOrderId: '12345678-PAY', amountCents: 2000 });
  const refund = meituan({ transactionType: '退款', category: '美团支出', direction: '收入',
    time: '2026-05-01 12:30:00', counterparty: '退款方', merchantOrderId: '12345678-A', amountCents: 450 });
  refund.rows.push({ ...refund.rows[0], orderId: 'mt-3', merchantOrderId: '12345678-B', amountCents: 200 });
  const prepared = prepareBill(mergeBills([purchase, refund, refund]).rows);
  assert.equal(prepared.length, 3);
  const report = summarizeBill(prepared, { endDate: '2026-04-30' });
  assert.equal(report.totals.expenseCents, 1350);
  assert.equal(report.totals.refundCents, 650);
  assert.equal(summarizeBill(prepared).totals.incomeCents, 0);
  assert.equal(prepared[1].origins[0].row.direction, '收入');
  for (const other of [
    { ...purchase, rows: [...purchase.rows, ...purchase.rows] },
    { ...purchase, rows: [{ ...purchase.rows[0], amountCents: 600 }] },
    { ...purchase, rows: [{ ...purchase.rows[0], merchantOrderId: '123456789-PAY' }] },
    wechat({ merchantOrderId: '12345678-A', counterparty: '退款方' }),
  ]) {
    const entries = prepareBill(mergeBills([other, refund]).rows);
    assert.equal(entries.filter(r => r.unmatchedRefund).length, 2);
    assert.equal(entries[0].refundCents, 0);
  }
});
