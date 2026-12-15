const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseWeChatStatement } = require('../../resources/scripts/common/apps/bill/wechat_statement.js');

const HEADER = ['交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)', '支付方式', '当前状态', '交易单号', '商户单号', '备注'];

/** 生成一行微信流水样本，未提供的单元格按空值处理。 */
function makeRow(overrides = {}) {
  return [
    overrides.time ?? '2026-05-06 07:08:09', overrides.category ?? '商户消费',
    overrides.counterparty ?? '示例商户', overrides.description ?? '午餐',
    overrides.direction ?? '支出', overrides.amount ?? 12.34,
    overrides.paymentMethod ?? '零钱', overrides.status ?? '支付成功',
    overrides.orderId ?? ' 42000000000000000001 ', overrides.merchantOrderId ?? '商户单号-001',
    overrides.note ?? ' 备注文本 ',
  ];
}

/** 将本地 UTC 时间转换为 Excel 1900 日期序号。 */
function excelSerial(time, date1904 = false) {
  const epochDays = date1904 ? 24107 : 25569;
  return Date.parse(`${time.replace(' ', 'T')}Z`) / 86400000 + epochDays;
}

test('动态定位表头并规范化字段、占位值和长单号', () => {
  const rows = [
    ['微信支付交易明细'], ['导出说明：仅用于测试'], [], HEADER,
    makeRow({ direction: '收入', amount: '￥1,234.56', counterparty: ' / ', description: ' / ', merchantOrderId: ' / ', note: ' / ' }),
    makeRow({ direction: '/', amount: 0, category: '退款', status: '已退款' }),
  ];
  const result = parseWeChatStatement(rows);
  assert.deepEqual(result, [
    {
      time: '2026-05-06 07:08:09', category: '商户消费', counterparty: '', description: '', direction: '收入',
      amountCents: 123456, paymentMethod: '零钱', status: '支付成功', orderId: '42000000000000000001', merchantOrderId: '', note: '',
    },
    {
      time: '2026-05-06 07:08:09', category: '退款', counterparty: '示例商户', description: '午餐', direction: '不计收支',
      amountCents: 0, paymentMethod: '零钱', status: '已退款', orderId: '42000000000000000001', merchantOrderId: '商户单号-001', note: '备注文本',
    },
  ]);
  assert.deepEqual(Object.keys(result[0]), [
    'time', 'category', 'counterparty', 'description', 'direction', 'amountCents', 'paymentMethod', 'status', 'orderId', 'merchantOrderId', 'note',
  ]);
});

test('支持 Excel 1900/1904 日期序号并四舍五入到秒', () => {
  const time = '2024-02-29 23:59:59';
  const nearNextSecond = excelSerial(time) + 0.6 / 86400;
  assert.equal(parseWeChatStatement([HEADER, makeRow({ time: nearNextSecond })])[0].time, '2024-03-01 00:00:00');
  assert.equal(parseWeChatStatement([HEADER, makeRow({ time: excelSerial(time, true) })], { date1904: true })[0].time, time);
  assert.equal(parseWeChatStatement([HEADER, makeRow({ time: time })])[0].time, time);
});

test('拒绝缺少或错误表头、方向、日期和金额', () => {
  assert.throws(() => parseWeChatStatement([['说明'], makeRow()]), /未找到.*表头/);
  assert.throws(() => parseWeChatStatement([HEADER, makeRow({ direction: '其他' })]), /第 2 行.*收\/支值无效/);
  assert.throws(() => parseWeChatStatement([HEADER, makeRow({ time: '2026-02-30 07:08:09' })]), /第 2 行.*时间/);
  assert.throws(() => parseWeChatStatement([HEADER, makeRow({ amount: '¥12.345' })]), /第 2 行.*金额/);
  assert.throws(() => parseWeChatStatement([HEADER]), /表头后没有交易记录/);
});

test('XLSX 文件适配器读取首表并保留长单号，拒绝误选文件', () => {
  const { utils, write } = require('../../resources/scripts/vendor/sheetjs/xlsx.js');
  const { parseWeChatXlsx } = require('../../resources/scripts/browser/apps/bill/wechat_xlsx.js');
  const time = '2026-08-15 00:00:03';
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet([['说明'], HEADER, makeRow({ time: excelSerial(time), amount: 8.01 })]);
  utils.book_append_sheet(book, sheet, '流水');
  const input = write(book, { type: 'array', bookType: 'xlsx' });
  const [transaction] = parseWeChatXlsx(input);
  assert.equal(transaction.time, time);
  assert.equal(transaction.amountCents, 801);
  assert.equal(transaction.orderId, '42000000000000000001');
  assert.throws(() => parseWeChatXlsx(new Uint8Array()), /XLSX/);
});
