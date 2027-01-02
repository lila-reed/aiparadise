const fs = require('node:fs');
const path = require('node:path');

/** 美团 CSV 的列顺序，保持与浏览器导入文件一致。 */
const MEITUAN_HEADER = [
  '交易创建时间', '交易成功时间', '交易类型', '订单标题', '收/支', '支付方式', '订单金额', '实付金额', '交易单号', '商家单号', '备注',
];

/** 微信支付导出表头。 */
const WECHAT_HEADER = [
  '交易时间', '交易类型', '交易对方', '商品', '收/支', '金额(元)', '支付方式', '当前状态', '交易单号', '商户单号', '备注',
];

/** CSV 字段转义。 */
function csvCell(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** 按真实 CSV 字节格式编码虚构记录。 */
function csvBytes(header, rows) {
  return Buffer.from([header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n', 'utf8');
}

/** 构造有文本层、可由 PDF.js 读取的单页 PDF。所有文字均为虚构账单内容。 */
function makeCmbPdf() {
  const labels = [
    ['招商银行交易流水', 36, 740], ['账号：6225880012340031', 36, 720],
    ['记账日期', 36, 587], ['货币', 99, 587], ['交易金额', 156, 587],
    ['联机余额', 235, 587], ['交易摘要', 308, 587], ['对手信息', 418, 587],
    ['2026-05-02', 36, 540], ['CNY', 99, 540], ['-18.80', 156, 540], ['981.20', 235, 540], ['快捷支付', 308, 540], ['示例茶饮店', 418, 540],
    ['2026-05-02', 36, 513.5], ['CNY', 99, 513.5], ['-25.00', 156, 513.5], ['956.20', 235, 513.5], ['快捷支付', 308, 513.5], ['美团月付', 418, 513.5],
    ['2026-05-03', 36, 487], ['CNY', 99, 487], ['-32.00', 156, 487], ['924.20', 235, 487], ['快捷支付', 308, 487], ['虚构杂货铺', 418, 487],
  ];
  const unicodeToCid = new Map();
  let nextCid = 1;
  const cidFor = char => {
    if (!unicodeToCid.has(char)) unicodeToCid.set(char, nextCid++);
    return unicodeToCid.get(char);
  };
  const hex4 = value => value.toString(16).padStart(4, '0').toUpperCase();
  const content = labels.map(([text, x, y]) => {
    const encoded = [...text].map(char => hex4(cidFor(char))).join('');
    return `BT /F1 8 Tf 1 0 0 1 ${x} ${y} Tm <${encoded}> Tj ET`;
  }).join('\n');
  const cmapEntries = [...unicodeToCid.entries()].map(([char, cid]) => `<${hex4(cid)}> <${[...char].map(part => hex4(part.codePointAt(0))).join('')}>`).join('\n');
  const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /FixtureUnicode def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${unicodeToCid.size} beginbfchar\n${cmapEntries}\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /FixtureSans /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 6 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /FixtureSans /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor << /Type /FontDescriptor /FontName /FixtureSans /Flags 4 /FontBBox [0 0 1000 1000] /Ascent 800 /Descent -200 /StemV 80 /ItalicAngle 0 /CapHeight 700 >> /DW 600 /CIDToGIDMap /Identity >>',
    `<< /Length ${Buffer.byteLength(cmap, 'ascii')} >>\nstream\n${cmap}\nendstream`,
    `<< /Length ${Buffer.byteLength(content, 'ascii')} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.7\n%fixture\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii');
}

/** 创建用于账单导入的四个虚构来源文件的字节。 */
function makeBillFixtureFiles() {
  const meituan = csvBytes(MEITUAN_HEADER, [
    ['2026-05-02 12:00:00', '2026-05-02 12:00:03', '支付', '午餐', '支出', '支付宝支付', '¥18.80', '¥18.80', 'mt-order-001', 'mtmeal-001', '虚构消费'],
    ['2026-05-02 21:00:00', '2026-05-02 21:00:00', '还款', '美团月付还款', '支出', '美团余额+微信支付', '¥30.00', '¥30.00', 'mt-order-002', 'mtloan-001', '虚构还款'],
    ['2026-05-03 08:00:00', '2026-05-03 08:00:02', '支付', '早餐', '支出', '招商银行储蓄卡(0031)', '¥32.00', '¥32.00', 'mt-order-003', 'mtmeal-002', '虚构消费'],
    ['2026-05-04 13:00:00', '2026-05-04 13:00:01', '支付', '咖啡', '支出', '美团余额', '¥50.00', '¥50.00', 'mt-order-004', 'mtcoffee-001', '原始虚构订单'],
    ['2026-05-05 09:00:00', '2026-05-05 09:00:01', '退款', '咖啡部分退款', '收入', '美团余额', '¥5.00', '¥5.00', 'mt-refund-001', 'mtcoffee-refund-001', '部分退款'],
  ]);
  const alipay = csvBytes(
    ['交易时间', '交易分类', '交易对方', '对方账号', '商品说明', '收/支', '金额', '收/付款方式', '交易状态', '交易订单号', '商家订单号', '备注'],
    [
      ['2026-05-02 12:00:03', '餐饮', '示例午餐店', 'fake-account', '午餐', '支出', '18.80', '招商银行储蓄卡(0031)', '交易成功', 'ali-order-001', 'mtmeal-001', '虚构三方消费'],
      ['2026-05-02 22:00:00', '信用借还', '蚂蚁花呗', 'fake-account', '花呗还款', '支出', '15.00', '支付宝余额', '交易成功', 'ali-order-002', 'alipay-huabei-001', '虚构内部还款'],
    ],
  );
  const { utils, write } = require('../../../resources/scripts/vendor/sheetjs/xlsx.js');
  const workbook = utils.book_new();
  const wechatRows = [
    WECHAT_HEADER,
    ['2026-05-02 21:00:00', '美团月付还款', '美团', '美团月付还款', '支出', 25, '招商银行储蓄卡(0031)', '支付成功', 'wx-order-001', 'mtloan-001', '虚构渠道扣款'],
  ];
  utils.book_append_sheet(workbook, utils.aoa_to_sheet(wechatRows), '虚构流水');
  const wechat = Buffer.from(write(workbook, { type: 'array', bookType: 'xlsx' }));
  const cmb = makeCmbPdf();
  return [
    { name: '虚构美团账单.csv', kind: 'meituan', bytes: meituan },
    { name: '虚构支付宝账单.csv', kind: 'alipay', bytes: alipay },
    { name: '虚构微信账单.xlsx', kind: 'wechat', bytes: wechat },
    { name: '虚构招商银行流水.pdf', kind: 'cmb', bytes: cmb },
  ];
}

/** 将四份真实文件字节写入指定目录，便于浏览器账单页面直接导入。 */
function writeBillFixtureFiles(directory) {
  if (typeof directory !== 'string' || directory.trim() === '') throw new TypeError('请指定账单样本输出目录');
  fs.mkdirSync(directory, { recursive: true });
  const paths = [];
  for (const file of makeBillFixtureFiles()) {
    const outputPath = path.resolve(directory, file.name);
    fs.writeFileSync(outputPath, file.bytes);
    paths.push(outputPath);
  }
  return paths;
}

if (require.main === module) {
  const outputDirectory = path.resolve(process.argv[2] || path.join(__dirname, '../../../../.bin/bill_four_files'));
  for (const filePath of writeBillFixtureFiles(outputDirectory)) process.stdout.write(`${filePath}\n`);
}

/** PDF.js 在 Node 下需要 DOMMatrix 占位。导入后恢复测试进程原有的全局对象。 */
async function parseFixturePdf(bytes, options) {
  const globals = ['DOMMatrix', 'ImageData', 'Path2D'].map(name => [name, globalThis[name]]);
  globalThis.DOMMatrix ??= class DOMMatrix {};
  try {
    const { parseBankPdf } = await import('../../../resources/scripts/browser/apps/bill/bank_pdf.js');
    return await parseBankPdf(bytes, options);
  } finally {
    for (const [name, value] of globals) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
}

module.exports = { makeBillFixtureFiles, writeBillFixtureFiles, parseFixturePdf };
