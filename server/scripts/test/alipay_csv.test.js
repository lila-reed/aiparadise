const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseAlipayCsv } = require('../../resources/scripts/common/apps/bill/alipay_csv.js');

/** 生成带完整表头的一条虚构支付宝交易明细 CSV。 */
function makeCsvRow({ time = '2025-01-02 03:04:05', category = '餐饮', amount = '12.34', direction = '支出', note = '' } = {}) {
  return `交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注,\n${time},${category},咖啡店,acct,拿铁,${direction},${amount},余额,交易成功,order-1\t,merchant-1\t,${note},`;
}

test('解析前置说明、尾空列、金额分值和订单号尾 tab', () => {
  const result = parseAlipayCsv(`支付宝交易明细（虚构）\n导出说明：包含 "引号" 和逗号,\n${makeCsvRow()}`);
  assert.deepEqual(result, [{
    time: '2025-01-02 03:04:05', category: '餐饮', counterparty: '咖啡店', description: '拿铁',
    direction: '支出', amountCents: 1234, paymentMethod: '余额', status: '交易成功',
    orderId: 'order-1', merchantOrderId: 'merchant-1', note: '',
  }]);
});

test('支持金额(元)、引号转义和跨行文本', () => {
  const csv = '交易时间,交易分类,交易对方,商品说明,收/支,金额(元),交易订单号\n' +
    '2025/2/3 4:05:06,,店铺,"他说""你好""，\n咖啡",收入,0.01,abc\t';
  const [row] = parseAlipayCsv(csv);
  assert.equal(row.category, '未分类');
  assert.equal(row.description, '他说"你好"，\n咖啡');
  assert.equal(row.time, '2025-02-03 04:05:06');
  assert.equal(row.amountCents, 1);
  assert.equal(row.orderId, 'abc');
  assert.equal(row.counterparty, '店铺');
  assert.equal(row.note, '');
});

test('支持全引号表头和规范千分位金额，拒绝错误千分位', () => {
  const csv = '"交易时间","交易分类","收/支","金额(元)"\n2025-01-02 03:04:05,转账,支出,"1,234.56"';
  assert.equal(parseAlipayCsv(csv)[0].amountCents, 123456);
  assert.throws(() => parseAlipayCsv(csv.replace('1,234.56', '12,34.56')), /第 2 行/);
});

test('支持 UTF-8 BOM 和 GB18030 字节输入', () => {
  const utf8 = new TextEncoder().encode(`\uFEFF${makeCsvRow()}`);
  assert.equal(parseAlipayCsv(utf8)[0].amountCents, 1234);
  // 预先编码的虚构 GB18030 样本，避免测试依赖额外编码库。
  const gb18030Hex = 'bdbbd2d7cab1bce42cbdbbd2d7b7d6c0e02ccad52fd6a72cbdf0b6ee28d4aa290a323032352d30312d30322030333a30343a30352cbdbbcda82cd6a7b3f62c322e3530';
  const gb18030 = Uint8Array.from(gb18030Hex.match(/.{2}/g), (byte) => Number.parseInt(byte, 16));
  const [row] = parseAlipayCsv(gb18030);
  assert.equal(row.category, '交通');
  assert.equal(row.amountCents, 250);
});

test('坏数据、日期和 CSV 引号错误均带行号失败', () => {
  assert.throws(() => parseAlipayCsv(makeCsvRow({ time: '2025-02-30 03:04:05' })), /第 2 行/);
  assert.throws(() => parseAlipayCsv(makeCsvRow({ amount: '1.001' })), /第 2 行/);
  assert.throws(() => parseAlipayCsv('交易时间,交易分类,收/支,金额\n"2025-01-02 03:04:05,餐饮,支出,1.00'), /第 2 行/);
});

test('忽略空行，但必需列缺值时报中文行号错误', () => {
  const [row] = parseAlipayCsv(`${makeCsvRow()}\n\n`);
  assert.equal(row.time, '2025-01-02 03:04:05');
  assert.throws(() => parseAlipayCsv('交易时间,交易分类,收/支,金额\n,餐饮,支出,1.00'), /第 2 行/);
});

test('拒绝空文件、无交易的表头及未加引号导致的列错位', () => {
  assert.throws(() => parseAlipayCsv(''), /内容为空/);
  assert.throws(() => parseAlipayCsv('任意文件'), /未找到/);
  const header = '交易时间,交易分类,收/支,金额\r\n';
  assert.throws(() => parseAlipayCsv(header), /没有交易记录/);
  assert.throws(() => parseAlipayCsv(header + '2025-01-02 03:04:05,交通,支出,1,000'), /第 2 行/);
});
