const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseBocStatement } = require('../../resources/scripts/common/apps/bill/boc_statement.js');

/** 构造 PDF.js 文字项。 */
function item(str, x, y) {
  return { str, transform: [1, 0, 0, 1, x, y] };
}

/** 构造示例账单标题。 */
function title() {
  return item('中国银行信用卡账单(2026年08月)', 30, 820);
}

/** 构造六列表头。 */
function headers(y = 500) {
  return [item('交易日', 52, y), item('Transaction Date', 32, y - 10), item('银行记账日', 138, y), item('卡号后四位', 231, y),
    item('交易描述', 328, y), item('存入', 430, y), item('支出', 523, y)];
}

/** 按标准坐标生成一行明细。 */
function transaction({ y, date, posting = date, card = '1234', description, deposit, expense }) {
  return [item(date, 53, y), item(posting, 147, y), item(card, 242, y), item(description, 299, y),
    ...(deposit ? [item(deposit, 425, y)] : []), ...(expense ? [item(expense, 521, y)] : [])];
}

/** 构造分币种汇总。 */
function summary(currency, y, expense = '0.00', deposit = '0.00') {
  const name = currency === 'CNY' ? '人民币账户交易明细' : '美元账户交易明细';
  return [item(name, 35, y + 100), item('本期支出金额', 162, y), item('本期存入金额', 274, y),
    item(expense, 175, y - 55), item(deposit, 287, y - 55)];
}

test('解析单币种消费、BOCNET还款和商户标记，输出标准账单字段', () => {
  const page = [title(), ...summary('CNY', 690, '12.30', '100.00'), ...headers(550),
    ...transaction({ y: 500, date: '07/31', posting: '08/01', description: '拼多多-小店CHN', expense: '12.30' }),
    ...transaction({ y: 470, date: '08/02', description: 'BOCNET', deposit: '100.00' })];
  const rows = parseBocStatement([page]);
  assert.deepEqual(rows.map(row => [row.time, row.postingDate, row.category, row.counterparty, row.direction, row.amountCents]), [
    ['2026-07-31', '2026-08-01', '信用卡消费', '拼多多-小店', '支出', 1230],
    ['2026-08-02', '2026-08-02', '信用卡还款', 'BOCNET', '内部转账', 10000],
  ]);
  assert.equal(rows[0].description, '拼多多-小店CHN');
  assert.equal(rows[0].currency, 'CNY');
  assert.equal(rows[0].accountLast4, '1234');
  assert.equal(rows[0].paymentMethod, '中国银行信用卡(1234)');
  assert.deepEqual([rows[0].status, rows[0].orderId, rows[0].merchantOrderId, rows[0].note], ['已记账', '', '', '']);
});

test('双币种同页归属正确，并识别美元退款、年费和普通入账', () => {
  const page = [title(), ...summary('CNY', 740, '20.00', '0.00'), ...headers(610),
    item('美元账户交易明细', 35, 400),
    ...transaction({ y: 560, date: '08/03', description: '年费', expense: '20.00' }),
    ...transaction({ y: 350, date: '08/04', description: 'TOKENREPLY PLUSGBR', deposit: '7.50' }),
    ...transaction({ y: 320, date: '08/05', description: '消费退款', deposit: '3.00' })];
  const rows = parseBocStatement([page]);
  assert.deepEqual(rows.map(row => [row.currency, row.category, row.direction, row.counterparty]), [
    ['CNY', '年费', '支出', '年费'],
    ['USD', '信用卡入账', '收入', 'TOKENREPLY PLUS'],
    ['USD', '信用卡退款', '收入', '消费退款'],
  ]);
});

test('续页继承页底币种标题，处理折行描述和跨年日期', () => {
  const first = [title(), ...headers(700), item('人民币账户交易明细', 35, 650),
    ...transaction({ y: 600, date: '12/31', posting: '01/02', description: 'BOCNET', deposit: '50.00' }),
    item('美元账户交易明细', 35, 40)];
  const second = [...headers(700), item('02/03', 53, 600), item('02/04', 147, 600), item('5678', 242, 600),
    item('跨行上半段', 299, 610), item('跨行下半段', 299, 597), item('2.00', 521, 600)];
  const rows = parseBocStatement([first, second]);
  assert.deepEqual(rows.map(row => [row.time, row.postingDate, row.currency, row.pageNumber]), [
    ['2025-12-31', '2026-01-02', 'CNY', 1], ['2026-02-03', '2026-02-04', 'USD', 2],
  ]);
  assert.equal(rows[1].description, '跨行上半段跨行下半段');
});

test('续页汇总按继承币种校验全账单合计', () => {
  const first = [title(), item('人民币账户交易明细', 35, 750), ...headers(680),
    ...transaction({ y: 620, date: '08/01', description: '购物', expense: '5.00' })];
  const second = [...headers(700), item('本期支出金额', 162, 620), item('本期存入金额', 274, 620),
    item('5.00', 175, 565), item('0.00', 287, 565)];
  assert.equal(parseBocStatement([first, second]).length, 1);
  second.at(-2).str = '6.00';
  assert.throws(() => parseBocStatement([first, second]), /合计不匹配/);
});

test('拒绝缺标题、日期损坏、金额重复或汇总不符的账单', () => {
  const base = [title(), ...summary('CNY', 690), ...headers(550),
    ...transaction({ y: 500, date: '02/30', description: '购物', expense: '1.00' })];
  assert.throws(() => parseBocStatement([base]), /无效交易日期/);
  assert.throws(() => parseBocStatement([[...headers(), ...transaction({ y: 450, date: '08/01', description: '购物', expense: '1.00' })]]), /标题/);
  const duplicate = [title(), item('人民币账户交易明细', 18, 610), ...headers(), ...transaction({ y: 450, date: '08/01', description: '购物', expense: '1.00', deposit: '1.00' })];
  assert.throws(() => parseBocStatement([duplicate]), /只能有一项/);
});

test('美元单币种跨页不切换账户，丢失记账日和未知币种会报错', () => {
  const first = [title(), ...summary('USD', 690, '1,100.00'), ...headers(550),
    ...transaction({ y: 460, date: '07/24', description: '示例店 A', expense: '100.00' })];
  const second = transaction({ y: 710, date: '08/02', description: '示例店 B', expense: '1,000.00' });
  const rows = parseBocStatement([first, second]);
  assert.deepEqual(rows.map(row => [row.currency, row.amountCents]), [['USD', 10000], ['USD', 100000]]);
  assert.throws(() => parseBocStatement([first, [item('欧元账户交易明细', 18, 750), ...second]]), /币种/);
  second[1].str = '08/32';
  assert.throws(() => parseBocStatement([first, second]), /日期/);
});
