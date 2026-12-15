const { test } = require('node:test');
const assert = require('node:assert/strict');
const { exportBillJson, parseBillJson } = require('../../resources/scripts/common/apps/bill/bill_archive.js');
const { BILL_SOURCE, mergeBills } = require('../../resources/scripts/common/apps/bill/bill_merge.js');
const { prepareBill } = require('../../resources/scripts/common/apps/bill/bill_summary.js');

/** 虚构带长订单号、换行和特殊字符的支付记录。 */
function payment(changes = {}) {
  return {
    time: '2026-04-05 10:11:12', direction: '支出', amountCents: 5000, category: '餐饮',
    counterparty: '茶楼', description: '套餐 "A"\r\n🍵', paymentMethod: '余额', status: '交易成功',
    orderId: '0000012345678901234567890', merchantOrderId: '000000123456', note: '甲，乙\t丙', ...changes,
  };
}

/** 同名来源的选择状态应分别保留。 */
function source(rows, checked = true) {
  return { name: '虚构.csv', kind: BILL_SOURCE.ALIPAY, checked, rows };
}

test('一条记录一行，保留重复次数、勾选状态、特殊字符和长单号，重复导出内容稳定', () => {
  const row = payment();
  const input = [source([row], false), source([row, row])];
  const text = exportBillJson(input);
  const json = JSON.parse(text);
  assert.equal(text.split('\n').filter(line => line.startsWith('[')).length, 3);
  assert.deepEqual(json.sources[1].rows, [[1, 1], [1, 1]]);
  assert.equal(json.totalsByCurrency.CNY.expenseCents, 10000);
  const bytes = new TextEncoder().encode('\uFEFF' + text);
  for (const file of [text, bytes, bytes.buffer]) {
    const restored = parseBillJson(file);
    assert.deepEqual(restored, input);
    assert.notEqual(restored[0].rows[0], restored[1].rows[0]);
    assert.equal(exportBillJson(restored), text);
  }
  const unchecked = [source([row], false)];
  assert.deepEqual(parseBillJson(exportBillJson(unchecked)), unchecked);
  assert.deepEqual(JSON.parse(exportBillJson(unchecked)).totalsByCurrency, {});
});

test('记录摘要说明最新版本、退款抵扣及归属，导入时忽略篡改的计算值', () => {
  const original = payment();
  const newer = payment({ amountCents: 4500, note: '更新金额' });
  const refund = payment({ time: '2026-05-02 10:11:12', orderId: 'refund', amountCents: 500,
    direction: '不计收支', status: '退款成功' });
  const input = [source([original]), source([newer, refund])];
  const json = JSON.parse(exportBillJson(input));
  assert.deepEqual(json.sources[0].rows[0].at(-1), { mergedInto: [2, 1] });
  const patch = json.sources[1].rows[0].at(-1);
  assert.deepEqual(patch, { netCents: 4000, refundCents: 500 });
  assert.equal(json.totalsByCurrency.CNY.expenseCents, 4000);
  json.totalsByCurrency.CNY.expenseCents = 1;
  patch.netCents = 1;
  const restored = parseBillJson(JSON.stringify(json));
  assert.deepEqual(restored, input);
  assert.equal(prepareBill(mergeBills(restored).rows)[0].netCents, 4000);
});

test('招行遮掩尾号、负余额、空字段、重复文件及不同页码均能还原', () => {
  const row = payment({
    time: '2026-04-05', orderId: '', merchantOrderId: '', note: '', currency: 'CNY',
    accountLast4: '0001', counterpartyLast4: '**21', balanceCents: -900, pageNumber: 2,
  });
  const bank = { name: '银行.pdf', kind: BILL_SOURCE.CMB, checked: true, rows: [row] };
  const input = [bank, { ...bank, rows: [{ ...row, pageNumber: 4 }] }, bank];
  const restored = parseBillJson(exportBillJson(input));
  assert.deepEqual(restored, input);
  const { rows } = mergeBills(restored);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].origins.map(origin => origin.row.pageNumber), [2, 4, 2]);
});

test('拒绝不支持的版本、损坏的行、非法列名和错误引用，整份文件不部分导入', () => {
  const text = exportBillJson([source([payment()]), source([payment()])]);
  assert.throws(() => parseBillJson('{'));
  assert.throws(() => parseBillJson(new Uint8Array([255])));
  assert.throws(() => exportBillJson([]));
  assert.throws(() => exportBillJson([source([payment({ netCents: 0 })])]));
  for (const change of [
    json => { json.version++; },
    json => { json.sources[0].columns[0] = '__proto__'; },
    json => { json.sources[0].columns[1] = 'time'; },
    json => { json.sources[0].rows[0][0] = '2026-02-29'; },
    json => { json.sources[0].rows[0][2] = Number.MAX_SAFE_INTEGER + 1; },
    json => { json.sources[1].checked = 1; },
    json => { json.sources[1].kind = BILL_SOURCE.WECHAT; },
    json => { json.sources[1].rows[0] = [2, 1]; },
    json => { json.sources[1].rows[0] = [1, 2]; },
    json => { json.sources[1].rows[0] = [1, -1]; },
    json => { json.sources[1].rows[0] = []; },
  ]) {
    const damaged = JSON.parse(text);
    change(damaged);
    assert.throws(() => parseBillJson(JSON.stringify(damaged)), /总账单/);
  }
});
