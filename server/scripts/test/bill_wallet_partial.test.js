const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseAlipayCsv } = require('../../resources/scripts/common/apps/bill/alipay_csv.js');
const { parseMeituanCsv } = require('../../resources/scripts/common/apps/bill/meituan_csv.js');
const { parseWeChatStatement } = require('../../resources/scripts/common/apps/bill/wechat_statement.js');

const alipayHeader = '交易时间,交易分类,交易对方,对方账号,商品说明,收/支,金额,收/付款方式,交易状态,交易订单号,商家订单号,备注,';
const meituanHeader = '交易创建时间,交易成功时间,交易类型,订单标题,收/支,支付方式,订单金额,实付金额,交易单号,商家单号,备注';
const wechatHeader = ['交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)', '支付方式', '当前状态', '交易单号', '商户单号', '备注'];
const alipayRow = (date, category = '消费', direction = '支出', amount = '1.00') => `${date},${category},商户,账号,商品,${direction},${amount},余额,交易成功,ord,mer,`;
const meituanRow = (date, type = '支付', direction = '支出', amount = '¥1.00') => [date, date, type, '商户订单编号123456789', direction, '余额', amount, amount, 'ord', 'mer', '/'].join(',');
const wechatRow = (date, category = '消费', direction = '支出', amount = 1) => [date, category, '商户', '商品', direction, amount, '零钱', '支付成功', 'order', 'merchant', ''];

function collect() {
  const issues = [];
  return { issues, onIssue: issue => issues.push(issue) };
}

test('支付宝部分坏行跳过、空分类告警保留，严格模式继续抛出', () => {
  const csv = [alipayHeader, alipayRow('2026-01-01 10:00:00'), alipayRow('not-a-date'), alipayRow('2026-01-03 10:00:00', '')].join('\n');
  const opts = collect();
  const result = parseAlipayCsv(csv, opts);
  assert.equal(result.length, 2);
  assert.equal(result[1].category, '未分类');
  assert.deepEqual(opts.issues.map(issue => issue.kept), [false, true]);
  assert.throws(() => parseAlipayCsv(csv), /第 3 行/);
});

test('美团部分坏行跳过，并保留标题无法归类的交易同时告警', () => {
  const csv = [meituanHeader, meituanRow('2026-01-01 10:00:00'), meituanRow('bad-date'), meituanRow('2026-01-03 10:00:00', '支付', '支出', '1.00').replace('商户订单编号123456789', '123456789')].join('\n');
  const opts = collect();
  const result = parseMeituanCsv(csv, opts);
  assert.equal(result.length, 2);
  assert.deepEqual(opts.issues.map(issue => issue.kept), [false, true]);
  assert.equal(result[1].counterparty, '');
  assert.throws(() => parseMeituanCsv(csv), /第 3 行/);
});

test('微信工作表保留好行，跳过错误日期并标记未分类流水', () => {
  const rows = [wechatHeader, wechatRow('2026-02-01 10:00:00'), wechatRow('bad-date'), wechatRow('2026-02-03 10:00:00', '')];
  const opts = collect();
  const result = parseWeChatStatement(rows, opts);
  assert.equal(result.length, 2);
  assert.equal(result[1].category, '未分类');
  assert.deepEqual(opts.issues.map(issue => issue.kept), [false, true]);
  assert.throws(() => parseWeChatStatement(rows), /第 3 行/);
});
