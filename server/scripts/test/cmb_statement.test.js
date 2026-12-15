const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseCmbStatement } = require('../../resources/scripts/common/apps/bill/cmb_statement.js');
const { mergeBills, BILL_SOURCE } = require('../../resources/scripts/common/apps/bill/bill_merge.js');
const { prepareBill, summarizeBill } = require('../../resources/scripts/common/apps/bill/bill_summary.js');

/** 构造一项带 PDF.js transform 的虚构文本。 */
function item(str, x, y) {
  return { str, transform: [1, 0, 0, 1, x, y] };
}

/** 生成招商银行流水表头和虚构交易行。 */
function makePage({ headerY, rowY, title = false, rows }) {
  const page = [
    item('记账日期', 36, headerY), item('货币', 99, headerY), item('交易金额', 156, headerY),
    item('联机余额', 235, headerY), item('交易摘要', 308, headerY), item('对手信息', 418, headerY),
  ];
  if (title) page.push(item('招商银行交易流水', 36, 740), item('账号：1234567890123456', 36, 720));
  for (const [index, row] of rows.entries()) {
    const y = rowY - index * 26.5;
    page.push(item(row.time, 36, y), item(row.currency || 'CNY', 99, y), item(row.amount, 156, y),
      item(row.balance, 235, y), item(row.description, 308, y), item(row.counterparty, 418, y));
    if (row.counterpartyTail) page.push(item(row.counterpartyTail, 418, y - 6));
  }
  return page;
}

test('解析首页和后续页，保留日期、方向、余额及对手名称但隐藏长账号', () => {
  const pages = [
    makePage({ headerY: 587, rowY: 540, title: true, rows: [
      { time: '2026-03-01', amount: '-1,234.56', balance: '￥8,765.44', description: '快捷支付', counterparty: '咖啡店', counterpartyTail: '6222000012345678' },
      { time: '2026-03-02 09:08:07', amount: '+12.30', balance: '8,777.74', description: '转账收入', counterparty: '张三' },
    ] }),
    makePage({ headerY: 790, rowY: 743, rows: [
      { time: '2026-03-03', amount: '0.00', balance: '-1,000.00', description: '利息', counterparty: '账户结息' },
    ] }),
  ];
  const result = parseCmbStatement(pages);
  assert.deepEqual(result.map(row => [row.time, row.direction, row.amountCents, row.balanceCents, row.counterparty, row.pageNumber]), [
    ['2026-03-01', '支出', 123456, 876544, '咖啡店', 1],
    ['2026-03-02 09:08:07', '收入', 1230, 877774, '张三', 1],
    ['2026-03-03', '不计收支', 0, -100000, '账户结息', 2],
  ]);
  assert.equal(result[0].category, '快捷支付');
  assert.equal(result[0].description, '快捷支付');
  assert.equal(result[0].currency, 'CNY');
  assert.equal(result[0].accountLast4, '3456');
  assert.equal(result[0].paymentMethod, '招商银行（尾号3456）');
  assert.equal(result[0].counterparty.includes('6222000012345678'), false);
  assert.deepEqual([result[0].status, result[0].orderId, result[0].merchantOrderId, result[0].note], ['已记账', '', '', '']);
});

test('同名不同账号按名称汇总，短账号、跨行账号和长账号对应的不同交易均保留', () => {
  const transaction = {
    time: '2026-03-01', amount: '-12.00', balance: '50.00', description: '快捷支付',
  };
  const sources = [
    { counterparty: '示例商户 12345678' },
    { counterparty: '示例商户', counterpartyTail: '123456789' },
    { counterparty: '示例商户 1234567890112233' },
  ].map((party, index) => ({
    name: `示例${index}.pdf`, kind: BILL_SOURCE.CMB,
    rows: parseCmbStatement([makePage({ headerY: 587, rowY: 540, title: true, rows: [{ ...transaction, ...party }] })]),
  }));
  const { rows } = mergeBills(sources);
  assert.equal(rows.length, 3);
  const { byCounterparty } = summarizeBill(prepareBill(rows), { counterparties: ['示例商户'] });
  assert.equal(byCounterparty.length, 1);
  assert.equal(byCounterparty[0].count, 3);
  assert.equal(byCounterparty[0].expenseCents, 3600);
});

test('拒绝错误表头、标题、货币、日期和交易行间距', () => {
  const validPage = makePage({ headerY: 587, rowY: 540, title: true, rows: [
    { time: '2026-03-01', amount: '1.00', balance: '1.00', description: '入账', counterparty: '测试' },
  ] });
  assert.throws(() => parseCmbStatement([validPage.filter(entry => entry.str !== '交易摘要')]), /不是支持的/);
  assert.throws(() => parseCmbStatement([makePage({ headerY: 587, rowY: 540, rows: [
    { time: '2026-03-01', amount: '1.00', balance: '1.00', description: '入账', counterparty: '测试' },
  ] })]), /标题/);
  assert.throws(() => parseCmbStatement([makePage({ headerY: 587, rowY: 540, title: true, rows: [
    { time: '2026-03-01', currency: 'USD', amount: '1.00', balance: '1.00', description: '入账', counterparty: '测试' },
  ] })]), /CNY/);
  assert.throws(() => parseCmbStatement([makePage({ headerY: 587, rowY: 540, title: true, rows: [
    { time: '2026-02-30', amount: '1.00', balance: '1.00', description: '入账', counterparty: '测试' },
  ] })]), /无效交易日期/);
  assert.throws(() => parseCmbStatement([makePage({ headerY: 587, rowY: 540, title: true, rows: [
    { time: '2026-03-01', amount: '1.00', balance: '1.00', description: '入账', counterparty: '测试' },
    { time: '2026-03-02', amount: '1.00', balance: '1.00', description: '入账', counterparty: '测试' },
    { time: '2026-03-03', amount: '1.00', balance: '1.00', description: '入账', counterparty: '测试' },
  ] }).map((entry) => entry.str === '2026-03-02' ? item(entry.str, 36, 487) : entry)]), /间距异常/);
});

test('拒绝存在表格内容但日期损坏的页面', () => {
  const page = makePage({ headerY: 587, rowY: 540, title: true, rows: [
    { time: '2026-03-01', amount: '1.00', balance: '1.00', description: '入账', counterparty: '测试' },
  ] }).map(entry => entry.str === '2026-03-01' ? item('日期损坏', 36, 540) : entry);
  assert.throws(() => parseCmbStatement([page]), /没有有效日期/);
});
