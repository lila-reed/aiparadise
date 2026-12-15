const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { BILL_IMPORTS, MIME, guideImages } = require('../../resources/scripts/browser/apps/bill/bill_config.js');
const { BILL_SOURCE } = require('../../resources/scripts/common/apps/bill/bill_sources.js');

test('账单指引覆盖所有解析入口和建行，资源编号从 1 连续到配置页数', () => {
  const directory = '/image/bill/';
  const files = readdirSync(join(__dirname, '../../resources', directory))
    .filter(name => name.startsWith('tutorial_') && name.endsWith('.png'));
  const urls = BILL_IMPORTS.flatMap(guideImages);
  assert.deepEqual(urls.sort(), files.map(name => directory + name).sort());
  assert.equal(new Set(BILL_IMPORTS.map(item => item.id)).size, BILL_IMPORTS.length);
  assert.deepEqual(BILL_IMPORTS.map(item => item.image).sort(), ['alipay', 'boc', 'ccb', 'cmb', 'meituan', 'wechat']);
  for (const source of BILL_IMPORTS) {
    assert.ok(source.pages > 0);
    guideImages(source).forEach((url, index) => {
      assert.equal(url, directory + 'tutorial_' + source.image + '_' + (index + 1) + '.png');
    });
  }
});

test('导入入口与解析器来源一一对应，建行只开放指引', () => {
  const enabled = BILL_IMPORTS.filter(source => source.kind);
  assert.deepEqual(enabled.map(source => source.kind).sort(), Object.values(BILL_SOURCE).sort());
  assert.ok(enabled.every(source => source.inputId && MIME[source.format]));
  assert.equal(new Set(enabled.map(source => source.inputId)).size, enabled.length);
  assert.equal(BILL_IMPORTS.find(source => source.image === 'ccb').kind, undefined);
});
