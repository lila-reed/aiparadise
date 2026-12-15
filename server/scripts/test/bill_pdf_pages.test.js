const assert = require('node:assert/strict');
const { test } = require('node:test');

test('report PDF embeds each JPEG on a full A4 page with valid offsets', async () => {
  const { pdfPages } = await import('../../resources/scripts/browser/apps/bill/pdf_pages.js');
  const previous = globalThis.DOMMatrix;
  if (!previous) globalThis.DOMMatrix = class DOMMatrix {};
  let pdfjs;
  try { pdfjs = await import('../../resources/scripts/vendor/pdfjs/pdf.js'); }
  finally { if (!previous) delete globalThis.DOMMatrix; }
  const { getDocument } = pdfjs;
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../../resources/scripts/vendor/pdfjs/pdf_worker.js', `file://${__filename.replaceAll('\\', '/')}`).href;
  const jpeg = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAH/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAEFAv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQMBAT8B/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oADAMBAAIAAwAAABCf/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPxB//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPxB//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxB//9k=', 'base64'));
  const blob = pdfPages([jpeg, jpeg], 1, 1);
  assert.equal(blob.type, 'application/pdf');
  const task = getDocument({ data: new Uint8Array(await blob.arrayBuffer()), verbosity: 0 });
  try {
    const pdf = await task.promise;
    assert.equal(pdf.numPages, 2);
    for (let index = 1; index <= 2; index++) {
      const page = await pdf.getPage(index);
      assert.deepEqual(page.view, [0, 0, 595.28, 841.89]);
      page.cleanup();
    }
  } finally { await task.destroy(); }
});

test('report PDF rejects empty pages and non-JPEG images', async () => {
  const { pdfPages } = await import('../../resources/scripts/browser/apps/bill/pdf_pages.js');
  assert.throws(() => pdfPages([], 10, 10));
  assert.throws(() => pdfPages([new Uint8Array([1, 2, 3, 4])], 10, 10));
});

test('报告完整列出分类，按交易额严格过滤并跨页保留前 100 名', async () => {
  const labels = [];
  const context = {
    scale() {}, fillRect() {}, measureText() { return { width: 80 }; },
    fillText(value) { labels.push(value); },
  };
  const canvas = {
    getContext: () => context,
    toBlob: done => done(new Blob([Uint8Array.of(255, 216, 255, 217)])),
  };
  const previous = globalThis.document;
  globalThis.document = { addEventListener() {}, getElementById: () => null, createElement: () => canvas };
  try {
    const { renderReport } = await import('../../resources/scripts/browser/apps/bill/bill_report.js');
    const filters = { categories: [], counterparties: [] };
    const groups = Array.from({ length: 110 }, (_, i) => ({
      key: '对象' + i, count: 1, byCategory: [], incomeCents: i, expenseCents: 0, totalCents: i,
      lastTime: '2026-01-01',
    }));
    const categories = groups.map((row, i) => ({ key: '分类' + i, incomeCents: row.totalCents }));
    const report = { groups, categories, charts: filters, parties: filters, ranking: '收入',
      currency: 'USD', totals: {}, trend: [], minimum: 8 };
    await renderReport(report);
    assert.deepEqual(labels.filter(s => /^分类\d/.test(s)), categories.slice(1).reverse().map(row => row.key));
    assert.deepEqual(labels.filter(s => /^对象\d/.test(s)), groups.slice(-100).reverse().map(row => row.key));
    assert.ok(labels.some(s => s.includes('100 / 101')));
    labels.length = 0;
    await renderReport({ ...report, minimum: 109 });
    assert.equal(labels.some(s => /^对象\d/.test(s)), false);

    // 不计收支及内部转账能单独超过门槛，日期精度只影响输出文案。
    const { prepareBill, summarizeBill } = await import('../../resources/scripts/common/apps/bill/bill_summary.js');
    const rows = [
      ['甲', '内部转账', 500, '2026-01-01'],
      ['甲', '不计收支', 300, '2026-01-02'],
      ['乙', '不计收支', 700, '2026-01-01 00:00:00'],
      ['丙', '收入', 600, '2026-01-02'],
    ].map(([counterparty, direction, amountCents, time]) => ({ counterparty, direction, amountCents, time, category: '测试' }));
    const { totals, byCounterparty } = summarizeBill(prepareBill(rows));
    labels.length = 0;
    await renderReport({ ...report, currency: 'CNY', minimum: 600, totals, groups: byCounterparty, categories: [] });
    assert.deepEqual(labels.filter(s => ['甲', '乙', '丙'].includes(s)), ['甲', '乙']);
    assert.ok(labels.some(s => /内部转账 .*5\.00 +不计收支 .*3\.00/.test(s)));
    assert.ok(labels.includes('最近交易  2026-01-02 时间不详'));
    assert.ok(labels.includes('最近交易  2026-01-01 00:00:00'));
  } finally {
    if (previous) globalThis.document = previous;
    else delete globalThis.document;
  }
});
