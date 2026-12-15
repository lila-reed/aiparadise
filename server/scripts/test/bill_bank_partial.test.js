const assert = require('node:assert/strict');
const { test } = require('node:test');
const { parseCmbStatement } = require('../../resources/scripts/common/apps/bill/cmb_statement.js');
const { parseBocStatement } = require('../../resources/scripts/common/apps/bill/boc_statement.js');

function item(str, x, y) { return { str, transform: [1, 0, 0, 1, x, y] }; }

function cmbRow(time, y, amount = '1.00') {
  return [item(time, 36, y), item('CNY', 99, y), item(amount, 156, y), item('10.00', 235, y),
    item('测试交易', 308, y), item('测试商户 6222000012345678', 418, y)];
}

function bocRow(date, y, amount = '1.00') {
  return [item(date, 53, y), item(date, 147, y), item('1234', 242, y), item('测试消费', 299, y), item(amount, 521, y)];
}

test('招商银行 PDF 保留有效行，报告并跳过日期或金额损坏行，严格模式仍报错', () => {
  const page = [item('记账日期', 36, 587), item('货币', 99, 587), item('交易金额', 156, 587),
    item('联机余额', 235, 587), item('交易摘要', 308, 587), item('对手信息', 418, 587),
    item('招商银行交易流水', 36, 740), cmbRow('2026-03-01', 540), cmbRow('2026-03-02', 513, '损坏')].flat();
  const issues = [];
  const rows = parseCmbStatement([page], { onIssue: issue => issues.push(issue) });
  assert.equal(rows.length, 1);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kept, false);
  assert.match(issues[0].location, /第 1 页/);
  assert.equal(issues[0].raw.includes('12345678'), false);
  assert.throws(() => parseCmbStatement([page]), /金额格式无效/);
});

test('中国银行信用卡 PDF 保留有效行并报告损坏行，汇总核对差异可作为保留警告', () => {
  const page = [item('中国银行信用卡账单(2026年08月)', 30, 820),
    item('人民币账户交易明细', 35, 790), item('交易日', 52, 700), item('Transaction Date', 32, 690),
    item('银行记账日', 138, 700), item('卡号后四位', 231, 700), item('交易描述', 328, 700),
    item('存入', 430, 700), item('支出', 523, 700), ...bocRow('08/01', 650), ...bocRow('08/02', 620, '坏金额'),
    item('本期支出金额', 162, 740), item('0.00', 175, 685)];
  const issues = [];
  const rows = parseBocStatement([page], { onIssue: issue => issues.push(issue) });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].accountLast4, '1234');
  assert.equal(issues.length, 2);
  assert.equal(issues[0].kept, false);
  assert.equal(issues[1].kept, true);
  assert.throws(() => parseBocStatement([page]), /金额格式无效/);
});

test('中行连续坏行的双日期缺失仍需报告，后续正常美元交易可导入', () => {
  const page = [item('中国银行信用卡账单(2026年08月)', 30, 820),
    item('人民币账户交易明细', 35, 790), item('交易描述', 328, 700),
    ...bocRow('08/01', 650), ...bocRow('日期损坏', 620), ...bocRow('08/03', 590, '缺失'),
    item('美元账户交易明细', 35, 550), ...bocRow('08/04', 500, '2.55')];
  const issues = [];
  const rows = parseBocStatement([page], { onIssue: issue => issues.push(issue) });
  assert.deepEqual(rows.map(row => [row.currency, row.amountCents]), [['CNY', 100], ['USD', 255]]);
  assert.deepEqual(issues.map(issue => issue.location), ['第 1 页第 2 笔', '第 1 页第 3 笔']);
  assert.ok(issues.every(issue => !issue.kept && !issue.raw.includes('1234')));
});

test('招行日期和币种同时损坏、相邻行金额损坏，保留其余有效交易并排除页脚', () => {
  const broken = cmbRow('无日期', 540);
  broken[1].str = '无币种';
  const page = [item('招商银行交易流水', 36, 740),
    item('记账日期', 36, 587), item('货币', 99, 587), item('交易金额', 156, 587),
    item('联机余额', 235, 587), item('交易摘要', 308, 587), item('对手信息', 418, 587),
    ...broken, ...cmbRow('2026-03-02', 513, '金额损坏'), ...cmbRow('2026-03-03', 486),
    item('第 1 页', 36, 20)];
  const issues = [];
  const rows = parseCmbStatement([page], { onIssue: issue => issues.push(issue) });
  assert.deepEqual(rows.map(row => row.time), ['2026-03-03']);
  assert.deepEqual(issues.map(issue => issue.location), ['第 1 页第 1 笔', '第 1 页第 2 笔']);
  assert.ok(issues.every(issue => !issue.kept && !issue.raw.includes('12345678')));
});
