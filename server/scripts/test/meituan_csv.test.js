const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseMeituanCsv, isMeituanCsv } = require('../../resources/scripts/common/apps/bill/meituan_csv.js');

const HEADER = '交易创建时间,交易成功时间,交易类型,订单标题,收/支,支付方式,订单金额,实付金额,交易单号,商家单号,备注';

/** 生成包含指定字段的美团账单记录。 */
function makeRow({
  created = '2025-03-04 10:11:12',
  time = '2025-03-04 10:12:13',
  type = '支付',
  title = '店名-订单编号123456789',
  direction = '支出',
  method = '美团支付',
  total = '¥15.00',
  paid = '¥12.34',
  order = 'trade-001',
  merchant = 'merchant-001',
  note = '/',
} = {}) {
  return [created, time, type, title, direction, method, total, paid, order, merchant, note]
    .map(value => `"${String(value).replaceAll('"', '""')}"`).join(',');
}

test('按表头解析美团账单说明行、金额、时间、交易类型和原始单号', () => {
  const explanation = Array.from({ length: 19 }, (_, index) => `美团账单导出说明 ${index + 1}`).join('\n');
  const csv = `${explanation}\n${HEADER}\n${makeRow({ order: 'trade-001', merchant: 'merchant-001' })}`;
  assert.equal(isMeituanCsv(csv), true);
  assert.deepEqual(parseMeituanCsv(csv), [{
    time: '2025-03-04 10:12:13',
    createdTime: '2025-03-04 10:11:12',
    category: '美团支出',
    counterparty: '店名',
    description: '店名-订单编号123456789',
    direction: '支出',
    amountCents: 1234,
    paymentMethod: '美团支付',
    status: '支付',
    orderId: 'trade-001',
    merchantOrderId: 'merchant-001',
    note: '',
    transactionType: '支付',
  }]);
});

test('使用动态列位置并按支付、退款和还款分类', () => {
  const headers = ['商家单号', '实付金额', '订单标题', '交易类型', '备注', '收/支', '交易成功时间', '交易单号', '交易创建时间', '支付方式', '订单金额'];
  const row = values => headers.map(name => `"${values[name] ?? ''}"`).join(',');
  const csv = [
    headers.join(','),
    row({ '商家单号': 'merchant-refund', '实付金额': '¥0.01', '订单标题': '店名（分店） 订单详情', '交易类型': '退款', '收/支': '收入', '交易成功时间': '2025-04-05 06:07:08', '交易单号': 'trade-refund', '交易创建时间': '2025-04-05 06:00:00', '支付方式': '原路退回', '订单金额': '¥0.01' }),
    row({ '商家单号': 'merchant-repay', '实付金额': '￥99.90', '订单标题': '美团月付还款', '交易类型': '还款', '收/支': '支出', '交易成功时间': '2025-04-06 06:07:08', '交易单号': 'trade-repay', '交易创建时间': '2025-04-06 06:00:00', '支付方式': '银行卡', '订单金额': '￥99.90' }),
    row({ '商家单号': 'merchant-shop', '实付金额': '¥2.50', '订单标题': '店名(分店)-123456789', '交易类型': '支付', '收/支': '支出', '交易成功时间': '2025-04-07 06:07:08', '交易单号': 'trade-shop', '交易创建时间': '2025-04-07 06:00:00', '支付方式': '美团支付', '订单金额': '¥2.50' }),
  ].join('\n');
  const rows = parseMeituanCsv(csv);
  assert.equal(rows[0].category, '美团支出');
  assert.equal(rows[0].direction, '收入');
  assert.equal(rows[0].counterparty, '店名');
  assert.equal(rows[0].note, '');
  assert.equal(rows[1].category, '美团还款');
  assert.equal(rows[1].counterparty, '美团月付');
  assert.equal(rows[2].counterparty, '店名');
});

test('处理引号字段后的尾随制表符，保留商家单号文本', () => {
  const csv = `${HEADER}\n${makeRow({ order: 'trade-tab', merchant: 'merchant-original' }).replace('"trade-tab"', '"trade-tab"\t').replace('"merchant-original"', '"merchant-original"\t')}`;
  const [row] = parseMeituanCsv(csv);
  assert.equal(row.orderId, 'trade-tab');
  assert.equal(row.merchantOrderId, 'merchant-original');
});

test('仅识别美团表头并拒绝错误时间和金额', () => {
  assert.equal(isMeituanCsv('别的 CSV,交易类型'), false);
  assert.throws(() => parseMeituanCsv(`${HEADER}\n${makeRow({ time: '2025-02-30 10:12:13' })}`), /第 2 行/);
  assert.throws(() => parseMeituanCsv(`${HEADER}\n${makeRow({ paid: '¥12.345' })}`), /第 2 行/);
  assert.throws(() => parseMeituanCsv(`${HEADER}\n${makeRow({ type: '撤销' })}`), /交易类型无效/);
  assert.throws(() => parseMeituanCsv(`${HEADER}\n${makeRow({ direction: '转入' })}`), /收\/支值无效/);
});

test('保留非斜线备注', () => {
  const [row] = parseMeituanCsv(`${HEADER}\n${makeRow({ note: '售后备注' })}`);
  assert.equal(row.note, '售后备注');
});
