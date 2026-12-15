# 账单分析开发指南

入口为[首页](../../server/resources/index.html)的「生活工具 → [账单分析](../../server/resources/html/bill.html)」。页面免登录，在浏览器内存中处理文件。首次打开、清除账单或刷新页面后只显示导入区。当前没有账单上传、入库或 AI 分析接口，AI 按钮仅为预留入口。

## 1. 调用顺序与代码入口

**每次从勾选文件的原始解析结果重新合并，先去重，再关联退款，最后按视图筛选。** 提前按日期或分类截断数据会漏掉跨月退款。把上一次的合并结果当成新输入，会丢失取消勾选后恢复原始记录的能力。

| 阶段 | 实现 | 接口与职责 |
| --- | --- | --- |
| 总账单 JSON | [bill_archive.js](../../server/resources/scripts/common/apps/bill/bill_archive.js) | `exportBillJson(sources)` 返回文本，`parseBillJson(input)` 还原各文件的来源对象数组 |
| 获取指引 | [bill_config.js](../../server/resources/scripts/browser/apps/bill/bill_config.js)、[bill_guide.js](../../server/resources/scripts/browser/apps/bill/bill_guide.js) | 配置导入入口与指引图片，控制翻页弹窗 |
| 导入 | [bill_files.js](../../server/resources/scripts/browser/apps/bill/bill_files.js) | `bindBillFiles(onChange)` 管理独立文件入口、拖放、追加、勾选和清除 |
| 美团钱包 | [meituan_csv.js](../../server/resources/scripts/common/apps/bill/meituan_csv.js) | `isMeituanCsv(input)` 根据表头识别美团文件，`parseMeituanCsv(input)` 返回原始行 |
| 支付宝 | [alipay_csv.js](../../server/resources/scripts/common/apps/bill/alipay_csv.js) | `parseAlipayCsv(input)` 同步返回原始行数组 |
| 微信 XLSX | [wechat_xlsx.js](../../server/resources/scripts/browser/apps/bill/wechat_xlsx.js) | `parseWeChatXlsx(input)` 读取工作簿首表，返回原始行数组 |
| 微信表格 | [wechat_statement.js](../../server/resources/scripts/common/apps/bill/wechat_statement.js) | `parseWeChatStatement(rows, { date1904 = false } = {})` 从二维数组提取交易，不依赖 SheetJS |
| 银行 PDF 识别 | [cmb_pdf.js](../../server/resources/scripts/browser/apps/bill/cmb_pdf.js) | `await parseBankPdf(arrayBuffer)` 根据首页标题返回 `{kind, rows}`，`await parseBocPdf(arrayBuffer)` 直接返回中行信用卡明细 |
| 中行信用卡表格 | [boc_statement.js](../../server/resources/scripts/common/apps/bill/boc_statement.js) | `parseBocStatement(pages)` 读取中行月结单的文字坐标，支持人民币、美元单币或双币 |
| 招行 PDF | [cmb_pdf.js](../../server/resources/scripts/browser/apps/bill/cmb_pdf.js) | `await parseCmbPdf(arrayBuffer)` 提取文字层，返回原始行数组 |
| 招行表格 | [cmb_statement.js](../../server/resources/scripts/common/apps/bill/cmb_statement.js) | `parseCmbStatement(pages)` 按文字坐标还原交易，不依赖 PDF.js |
| 合并 | [bill_merge.js](../../server/resources/scripts/common/apps/bill/bill_merge.js) | `mergeBills(sources)` 返回 `{ rows, duplicateCount }`，导出 `BILL_SOURCE` |
| 计入金额与查询 | [bill_summary.js](../../server/resources/scripts/common/apps/bill/bill_summary.js) | `prepareBill(rows)` 生成明细副本，其他函数负责筛选、分组和排序，导出 `DIRECTION` |
| 页面 | [bill.js](../../server/resources/scripts/browser/apps/bill/bill.js)、[bill_filters.js](../../server/resources/scripts/browser/apps/bill/bill_filters.js)、[charts.js](../../server/resources/scripts/browser/apps/bill/charts.js)、[bill.css](../../server/resources/css/bill.css) | 独立筛选、图表、分页、来源弹框和移动端布局 |

共用逻辑位于 `server/resources/scripts/common/apps/bill/`，使用纯 JavaScript ES 模块。文件读取、SheetJS、PDF.js 和 DOM 操作留在浏览器层。添加新来源时，先把原始数据转成同样的交易行，再检查来源常量、分类键、匹配规则、文件选择器与测试。

### 可运行示例

在仓库根目录用项目 Node 运行下面的 CommonJS 代码。示例用虚构的 PDF 文本项模拟表格，验证支付宝“不计收支”与银行支出的合并。浏览器接入真实 PDF 时直接使用 `await parseCmbPdf(await file.arrayBuffer())`，无需手工构造文字项。

```js
const assert = require('node:assert/strict');
const base = './server/resources/scripts/common/apps/bill/';
const { parseAlipayCsv } = require(base + 'alipay_csv.js');
const { parseCmbStatement } = require(base + 'cmb_statement.js');
const { BILL_SOURCE, mergeBills } = require(base + 'bill_merge.js');
const { prepareBill, summarizeBill } = require(base + 'bill_summary.js');

const csv = [
  '交易时间,交易分类,交易对方,收/支,金额,收/付款方式,交易状态,交易订单号',
  '2026-03-05 10:20:30,信用借还,示例商户,不计收支,12.34,招商银行储蓄卡(0031),还款成功,A01',
].join('\n');

/** 构造 PDF.js 文字项，仅用于演示。 */
function item(str, x, y) {
  return { str, transform: [1, 0, 0, 1, x, y] };
}
const xs = [36, 99, 156, 235, 308, 418];
const page = [
  item('招商银行交易流水', 258, 780), item('账号：0000000000000031', 261, 705),
  ...['记账日期', '货币', '交易金额', '联机余额', '交易摘要', '对手信息']
    .map((s, i) => item(s, xs[i], 587)),
  ...['2026-03-05', 'CNY', '-12.34', '100.00', '快捷支付', '示例商户 12345678']
    .map((s, i) => item(s, xs[i], 540)),
];
const sources = [
  { name: '示例.csv', kind: BILL_SOURCE.ALIPAY, rows: parseAlipayCsv(csv) },
  { name: '示例.pdf', kind: BILL_SOURCE.CMB, rows: parseCmbStatement([page]) },
];
const { rows, duplicateCount } = mergeBills(sources);
const entries = prepareBill(rows);
const report = summarizeBill(entries, {
  startDate: '2026-03-01', endDate: '2026-03-31',
  categories: ['信用借还 · 支付宝'], direction: '支出', granularity: 'day',
});
assert.equal(duplicateCount, 1);
assert.equal(report.totals.expenseCents, 1234);
assert.equal(report.rows[0].origins.length, 2);
assert.equal(summarizeBill(prepareBill(mergeBills([sources[0]]).rows)).totals.neutralCents, 1234);
```

## 2. 文件与原始交易行

在“导入第三方账单”中点击“如何获取”，可用触屏滑动、方向键或按钮翻页。关闭后返回类型选择，再次打开从第一页开始。图片存放在 `server/resources/image/bill/`，按 `tutorial_{image}_{序号}.png` 从 1 连续编号。增减图片时更新 `bill_config.js` 中 `BILL_IMPORTS` 的 `pages`，更改目录和命名规则时修改 `guideImages`。未配置 `kind` 的平台只提供指引，目前为中国建设银行。

页面按选择顺序处理多份文件，拖放时结合扩展名、PDF 首页标题和 CSV 表头识别。某个文件失败时显示文件名和原因，其他成功文件和之前的账单继续保留。首次成功导入后显示分析结果，之后为追加。全部取消勾选时隐藏结果。

文件对象包含 `name`、`kind`、`rows`、`fileIndex` 和页面使用的 `checked`。`fileIndex` 是从 1 开始的导入序号，可区分同名文件。**调用方负责先筛出勾选文件**，`mergeBills` 不读取 `checked`。传入 `BILL_SOURCE.ALIPAY`（支付宝）、`BILL_SOURCE.WECHAT`（微信）、`BILL_SOURCE.MEITUAN`（美团）、`BILL_SOURCE.CMB`（招商银行）或 `BILL_SOURCE.BOC`（中国银行信用卡）。省略 `kind` 是兼容旧调用的单一来源模式，无平台后缀、来源列表和跨平台匹配。

| 原始行字段 | 支付宝 CSV | 微信 XLSX | 招商银行 PDF |
| --- | --- | --- | --- |
| `time` | 交易时间，精确到秒 | 交易时间，精确到秒 | 记账日期，通常为 `YYYY-MM-DD`，有时分秒时保留 |
| `category` | 交易分类 | 交易类型 | 交易摘要原文 |
| `counterparty` | 交易对方，忽略对方账号列 | 交易对方 | 清理对手账号后的名称 |
| `description` | 商品说明 | 商品 | 交易摘要 |
| `direction` | 收/支 | 收/支，`/` 记作“不计收支” | 正数收入、负数支出、零不计收支 |
| `amountCents` | 原始非负金额 | 金额(元)换算为分 | 交易金额绝对值 |
| `paymentMethod`、`status` | 收/付款方式、交易状态 | 支付方式、当前状态 | 招商银行及可用的本人尾号、已记账 |
| `orderId`、`merchantOrderId`、`note` | 交易订单号、商家订单号、备注 | 交易单号、商户单号、备注 | 均为空字符串 |
| `currency`、`balanceCents`、`pageNumber` | 不提供，默认人民币 | 不提供，默认人民币 | CNY、有符号联机余额、从 1 开始的页码 |
| `accountLast4`、`counterpartyLast4` | 从收付款方式提取本方尾号 | 从支付方式提取本方尾号 | 本人账号尾四位、对手账号尾四位，缺失为空字符串 |

钱包的时间格式为 `YYYY-MM-DD HH:mm:ss`，空分类替换为“未分类”。钱包原始行不增加尾号字段，合并时再读取。所有 `*Cents` 金额均为整数分，按十进制文本拆分元和分，超出安全整数范围时报错。日期按账单本地日历比较，不进行时区转换。银行日期缺少时分秒时保留日期精度，补成零点会改变匹配结果。

### 部分导入与诊断

页面调用解析器时通过第二个参数传入 `{ onIssue }`。省略回调时，原有严格接口遇到无效记录仍会抛错。回调接收 `{ location, reason, raw, kept }`，分别表示原文件位置、原因、可供核查的字段，以及是否保留数据。

- 文件无法识别、缺少必要表头或没有一条可用交易时，页面弹出“账单解析失败”。同批的有效文件和已导入的账单继续保留。
- 部分记录有问题时，保留可用交易。点击“查看解析详情”可按文件名、行号、页码或总账单来源定位，展开查看相关字段。金额、日期或收支方向无效时跳过该笔。支付宝和微信缺少分类值时，按“未分类”保留并提示核对。
- 银行流水只根据可靠字段记账。招行的日期和币种均损坏时，用金额与余额两列辅助定位。中行的两个日期均损坏时，用卡号列及金额列辅助定位。这些线索只用于提示漏行，不推测日期或币种。无法从 PDF 中提取的内容可能无法逐笔定位。
- 部分导入的诊断按本次页面会话累计，追加导入不会覆盖。清除账单或刷新页面后清空。跳过的数据与诊断信息不会写入导出的总账单 JSON。

### 2.1 支付宝 CSV

- 接受 `string`、`Uint8Array`（包括 Node Buffer）或 `ArrayBuffer`。字节先严格解码 UTF-8，失败再试 GB18030。支持 BOM。浏览器建议传原始字节，避免提前按错误编码解码。
- 跳过前置说明，按列名找表头。必需列为“交易时间”“交易分类”“收/支”和金额列。金额列支持 `金额`、`金额(元)`、`金额（元）`。其他列可缺省，缺省值为空字符串。
- 支持双引号包裹、连续双引号转义、字段内逗号和换行、尾空列及空行。字段去首尾空白，订单号作为字符串保留前导零。日期允许 `-` 或 `/`，日期与时间间允许空格或 `T`，必须有秒。
- 金额非负，最多两位小数，可有规范千分位。收支类型仅允许“收入”“支出”“不计收支”。页面跳过非法日期或金额、非空超宽列等坏行。CSV 引号损坏时尝试按物理行恢复后续完整记录，再逐笔校验。文件开头的汇总数字不参与计算。

### 2.2 招商银行 PDF

- 浏览器按需加载本地 [PDF.js](../../server/resources/scripts/vendor/pdfjs/)（`pdfjs-dist 5.4.624`）。主模块和 worker 要保持同版本。逐页调用 `getTextContent()`，按页序将 `items` 数组组成 `pages`，最后销毁读取任务。共用层输入是二维文字项数组，每项使用 `str` 和 `transform[4]`、`transform[5]`，不接受 PDF 字节。
- 支持带文字层的招行人民币六列表格。首页表头上方需有“招商银行交易流水”，仅从该区域的“账号”读取本人尾号。每页中文表头按上表中的记账日期、货币、交易金额、联机余额、交易摘要、对手信息定位。标准横坐标为 `36、99、156、235、308、418`，容差 8 点，表头纵坐标差不超过 4 点。
- 日期列定位交易行，币种数量交叉检查。相邻日期行间距为 18–34 点，文字按最近行归并，纵向容差 9 点。列边界取相邻表头横坐标中点，单元格内按从上至下、从左至右拼接。解析校验日期、金额、余额、币种和摘要。余额可用于复核，当前未强制校验每两行余额连续。
- 对手名称去掉末尾分隔的 8 位及以上账号或紧连的 10 位及以上账号，支持数字和星号，清理汉字间因换行产生的空白。仅保留对手尾四位辅助区分流水。**同名不同账号归入同一交易对象，交易笔数仍分别保留。** 对手尾号不能用来匹配本人银行卡。
- 扫描件没有 OCR 路径。密码保护文件应先解除打开密码。招行解析器不处理外币和其他银行的版式。遇到新版式应先核对文字项坐标与列标题，再调整定位和测试。

### 2.3 微信支付 XLSX

- 选择微信支付导出包解压后的 `.xlsx`，不直接导入 ZIP、旧版 XLS 或带打开密码的工作簿。页面首次导入时加载本地 [SheetJS](../../server/resources/scripts/vendor/sheetjs/)（`@e965/xlsx@0.20.3` 的 `xlsx.mjs` 以 `xlsx.js` 提供，附 Apache-2.0 许可）。不请求远程脚本。
- `parseWeChatXlsx(await file.arrayBuffer())` 将首表按 `sheet_to_json(sheet, { header: 1, raw: true, defval: '' })` 读取，连同工作簿的 1904 日期标志传给纯逻辑层。也可直接传入含表头的二维数组调用 `parseWeChatStatement`。
- 按上表微信列对应的 11 个标题定位表头，跳过前置说明、统计和空行。不要写死表头行号。Excel 日期序号按工作簿的 1900 或 1904 日期系统转换到最接近的整秒，文本时间沿用支付宝校验。支持数值金额及带 `¥`、`￥` 的文本金额，文本单号去首尾空白并保留前导零，普通字段中的 `/` 视为空。
- 收支只接受“收入”“支出”和 `/`。按导出方向分别统计原消费和退款，例如支出行显示“已全额退款”且另有退款收入时，各计一次，避免再抵扣支出。缺表头或无有效流水时解析失败。页面跳过金额、日期或收支方向非法的行。核对原文件汇总时只选择该文件，在跨平台归并前比较三组笔数及金额。

### 2.4 美团钱包 CSV

核对时要区分明细笔数和统计金额。已验证的导出格式中，支出笔数包含月付还款，支出金额已排除月付还款，收入金额是退款。页面先逐行统计，再抵扣退款，不从表头支出金额重复扣除还款。

- 支持与支付宝相同的文本和字节输入。按 11 个列名动态识别表头，忽略前置说明及统计。交易创建时间记作 `createdTime`，交易成功时间记作 `time`。交易类型保存在 `transactionType` 和 `status`，支持支付、还款、退款。保留原始收/支、支付方式及订单标题（`description`）。
- 金额取**实付金额**，不使用订单金额。支持人民币符号，按分存储。交易单号为 `orderId`，商家单号为 `merchantOrderId`，清除引号和尾部制表符，保留前导零。备注为 `/` 时置空。
- 订单标题含“美团月付”时交易对象统一为美团月付。否则去除中英文括号内文字、订单编号、订单详情、六位及以上连续数字，整理分隔符和空白后按名称汇总。分类只有“美团支出 · 美团”（含退款）和“美团还款 · 美团”。退款在汇总前转为不计收支，原始方向仍可从交易来源查看。

### 2.5 中国银行信用卡 PDF

- 读取带文字层的“中国银行信用卡账单（年、月）”。根据人民币账户交易明细或美元账户交易明细标题确定 `currency`，在新标题出现前沿用当前币种。允许单独一个账户、标题在上一页末尾和无表头续页。不把未知币种默认当作人民币。
- 按交易日、银行记账日、卡号后四位、交易描述、存入、支出六列定位。以 `MM/DD` 交易日为锚点，结合账单年月补全年份。交易月大于账单月时使用上一年。以交易日 `time` 做统计和匹配，银行记账日单独保存在 `postingDate`。按阅读顺序拼接折行描述，保留 `description` 原文；对象名去除末尾 CHN、GBR。只保留 `accountLast4`，不存完整卡号。
- 支出列归入信用卡消费或年费。存入列中的 BOCNET、明确还款归入内部转账；标明退款、撤销等的归为信用卡退款，其余为信用卡入账，后两类按收入计。读取各币种本期支出、存入合计，所有续页解析完成后分别核对。合计不符时页面保留已通过校验的明细并警告，严格模式下抛错。还款在核对银行存入时计入，在页面收支结余中排除。
- 分、美元分均为整数。无币种的历史明细按 CNY 处理。按勾选文件重新合并后，页面按币种展示独立的汇总、图表、对象和明细。含美元时显示币种按钮，切换时重置三组筛选。

### 2.6 总账单 JSON（版本 1）

页面顶部的“导入第三方账单”打开平台选择弹窗。“导入总账单”可一次追加多份 JSON，也可以把 JSON 和第三方文件一起拖入页面。“导出总账单”生成本地明文文件，包含所有已导入来源，**未勾选文件也会保存**。文件里可能有交易对象、商品说明、订单号和银行卡尾号，分享前请检查内容。

无损范围为五种解析器产生的原始交易字段、名称、平台、来源顺序、交易顺序、重复次数与勾选状态。原始 PDF、表格二进制、页面临时筛选、排序和分页不随文件保存。JSON 不是新的交易平台。导入时按原顺序展开各来源，页面重新分配 `fileIndex`。同名文件仍可分别勾选。重叠来源交给 `mergeBills` 统一处理，所有来源均能追溯。

```js
const { exportBillJson, parseBillJson } = require(base + 'bill_archive.js');
const { summarizeByCurrency } = require(base + 'bill_summary.js');
const saved = exportBillJson(sources);
const restored = parseBillJson(saved);
const combined = [...restored, ...sources];
const selected = combined.filter(source => source.checked !== false);
const reportByCurrency = summarizeByCurrency(prepareBill(mergeBills(selected).rows));
const savedAgain = exportBillJson(combined);
```

上述片段可以追加到第 1 节的示例后运行。输入为字符串、UTF-8 `Uint8Array` 或 `ArrayBuffer`。语法损坏或版本不兼容时整份跳过。页面可跳过无效来源、错误行及其引用，保留有效来源和交易。所有引用按原始位置解析，避免跳过一行后引用错位。不要把已合并的明细传给导出函数。

#### 文件布局与分析口径

- 文件是一个 UTF-8 JSON 对象，每笔交易一行。顶层包含 `format: "bill"`、`version: 1`、格式说明 `guide`、分币种汇总 `totalsByCurrency` 和来源列表 `sources`。汇总按导出时勾选的所有文件重算，未应用某个视图的临时筛选。
- 每个来源用 `name`、`kind`、`checked` 记录来源信息。按 `columns` 对应读取每行数组，补上 `common` 中只写一次的固定值。金额为整数分或美分，无币种字段时按 CNY 处理。单号、尾号保留字符串和前导零。
- 先分离行尾可选的记账说明对象。剩余数组若只有两个数字，表示引用 `[文件序号, 文件内交易序号]`，均从 1 起，复制同平台之前出现的原始字段。引用只压缩完全相同的数据，不能据此删除同一文件内的重复交易。即使被引用的来源未勾选，也能还原原始行。
- 分析时忽略未勾选文件，跳过带 `mergedInto` 的行。该字段指向实际记账行的位置。其余行按可选说明里的 `direction`、`netCents` 修正原始方向和金额，默认分别使用原行的方向和 `amountCents`。`refundCents` 已从支出扣除，不重复抵扣。`unmatchedRefund` 标记未匹配退款。分类按原分类和平台组合，内部转账及不计收支不影响结余。
- 导入只采用原始字段。汇总和行尾记账说明用于阅读、核对，不能作为新账单合并的输入。追加文件、撤销勾选后需重新合并、重新关联退款。新增原始字段时同步更新 `FIELDS` 和校验规则，变更格式时保留旧版本读取能力。

## 3. 去重、跨平台匹配与分类

### 3.1 同平台文件重叠

1. 保持导入顺序，匹配键包含来源平台。有效交易订单号使用 `orderId + direction`，美团额外区分 `transactionType`，不使用商家订单号单独去重。字符串去首尾空白并规范化为 Unicode NFC。空值、`/`、一至三个短横线、“无”“暂无”“无订单号”、`null`、`undefined`、`n/a`、`na` 视为无号，英文占位符忽略大小写。
2. 无有效订单号时，按字段名排序，比对除 `orderId` 和 `pageNumber` 外的全部规范化字段。不同导出区间的页码变化不影响匹配。新增原始字段时要评估它是否会改变去重结果。
3. 只消除跨文件重复。同一键在各文件中按出现序号逐条对应，保留单份文件中的最大出现次数。若 A 含三笔、B 含两笔，则保留三笔，前两笔取后导入的 B 版本，第三笔仍取 A。保留首次出现的位置和所有来源。

### 3.2 跨平台匹配

1. 普通同币交易在同平台去重后，按**本地日期、人民币金额分值、银行名和本人卡号尾四位**分组。钱包从 `paymentMethod` 识别唯一银行卡，“招行”归一为“招商银行”。银行从 `accountLast4` 取本方尾号。除下述中行还款和明确跨币种交易外，缺号、多卡、异币、不同银行或状态含失败、关闭、撤销、取消、处理中时不跨平台匹配。不能使用对手账号，也不能仅凭银行名称判断。
2. 先匹配支付宝与微信，再将保留下来的钱包行一起与银行匹配。普通银行卡交易两边都有时分秒时必须精确到秒，优先处理这批记录。再对至少一方缺少时间的剩余记录按日匹配。每轮要求**双方互为唯一候选**。若同日同卡同额有两笔不同时间的钱包消费和一笔只有日期的银行支出，三笔都保留。
3. 普通交易中，收入与支出相反时不匹配。任意一方为“不计收支”时取另一方的方向，双方都为“不计收支”时保持原值。明确的本人钱包存取按下节处理。
4. **分类优先级为美团 > 支付宝 > 微信 > 银行**，与文件导入先后无关。保留优先平台的时间、交易对象、分类、金额与状态。切换勾选后按剩余来源重新计算。

#### 中行信用卡消费和还款

- [boc_match.js](../../server/resources/scripts/common/apps/bill/boc_match.js) 在银行卡扣款匹配后、美团与代付渠道合并前处理。支付宝、微信、美团刷卡按交易日、中国银行信用卡尾号、方向、人民币金额互为唯一匹配。中行储蓄卡不能替代信用卡。美团余额与中行信用卡混付适用下述还款条件。
- 支付宝的中行信用卡还款按内部转账处理。付款方式里的招行尾号用于匹配资金来源，目标中行尾号用于核对信用卡存入。支付宝仅写明目标银行、未提供目标尾号时，只允许同日人民币同额互为唯一的还款匹配。银行和平台的原始记录均可追溯。
- 美元与人民币金额不能直接比较。跨币种时要求卡号尾四位，并要求平台商品说明、备注、支付方式中明确记录美元金额，或中行交易描述明确记录人民币金额。示例为平台实付 70 元、说明含 USD 10.00、中行支出 10 美元。金额相符且唯一时按平台实付人民币统计一次，原始美元金额在来源中查看。缺少依据、金额冲突或存在多个候选时保留独立流水，不估算汇率。

#### 美团原单与扣款渠道

- 直接使用银行卡的全额支付和还款沿用普通同卡匹配。**美团余额与银行卡混付**（任意先后）只匹配同日同卡、交易类型为“还款”、银行对方为“美团”或“（特约）美团”、银行支出大于零且严格小于美团实付额的流水。相等、超额、对方不符、普通混付消费或多候选时不合并。
- 美团使用微信支付或支付宝支付时，先按渠道流水的银行卡尾号及渠道金额关联银行，再以美团支付方式指定的平台、日期时间、收支和金额匹配渠道。全额支付要求金额相等，余额混付要求渠道金额大于零且小于美团实付额。无银行卡也可合并美团和该渠道。渠道记录若标有美团，允许记账时间早于美团成功时间最多 5 秒，仍须同日且不早于订单创建时间。其他情况按秒相等。
- 合并后保留美团实付额、分类及交易对象，渠道和银行原始金额完整保留在 `origins`。例如美团实付 30 元，其中微信扣款 25 元、微信绑定的银行卡扣款 25 元，三方合并只计 30 元。移除美团文件后恢复微信与银行合并的 25 元。

### 3.3 内部转账

- **美团月付还款、支付宝花呗还款**按内部转账处理，即使未导入银行账单也生效。还款失败不计为成功还款。花呗和月付对应的购物消费仍计支出。下列钱包存取规则另需银行匹配。

- 需钱包有明确的本人存取标识，且与本人银行流水唯一匹配。微信零钱提现、零钱通转出、支付宝余额提现和余额宝转出到银行卡对应银行收入。微信零钱充值、零钱通转入、支付宝账户充值和余额宝转入对应银行支出。以银行卡的预期资金方向核对，允许钱包原始方向与银行相反。普通转账、红包、消费充值和信用卡还款不因使用同一张卡而算作内部转账。
- 通常按原金额匹配。微信“零钱提现”备注明确列出服务费时，以钱包金额减服务费匹配银行到账额，不接受任意金额误差。例如微信提现 100 元，备注“服务费¥0.10”，银行收入 99.90 元，合并为一笔 100 元的内部转账，合并行 `transferFeeCents` 为 10。服务费不另列为支出，两侧原额均可从来源查看。
- 匹配后仅将收支方向设为 `DIRECTION.INTERNAL`（内部转账），仍保留优先平台分类。单独勾选一个平台、无卡号尾四位或存在歧义时，保留各自原始方向。尾号仅用于交易核对，不能独立证明账户归属。

### 3.4 分类与来源追溯

- 平台分类键为 `原分类 · 平台名`，中点两侧各一个空格。例如 `转账 · 支付宝` 和 `转账 · 招商银行` 独立参与多选、排行与对象内分类统计。招行使用原交易摘要，当前没有关键词映射或 AI 分类。跨平台合并后只计入优先平台分类。
- `duplicateCount` 等于勾选文件原始行总数减最终行数，包含同平台重复和跨平台合并。页面另行统计含多个平台来源的合并行数。来源条数大于一也可能只是同平台重复。
- 带来源的合并行有 `origins[]`，每项为 `{ kind, name, fileIndex, row }`。`row` 保留原始分类和原始方向。明细“交易来源”弹框显示文件、平台、可用的招行页码及原始交易字段。分组统计使用合并行，不能再次累加 `origins`。

## 4. 退款和实际计入金额

`prepareBill(rows)` 接收完整合并结果，返回副本。`amountCents` 保持原值，`netCents` 为实际计入所属方向的金额，`refundCents` 记录原支出关联的退款总额，`unmatchedRefund` 标记无法可靠关联的退款。

1. 收入和支出中状态含“关闭”“失败”“已取消”“已撤销”的记录计入金额为零，笔数保留。不计收支流水按原始金额计入中性合计。
2. 美团退款按商家单号第一个短横线之前的完整前缀，关联本平台唯一的“支付”原单，无需标题一致。例 `123456-PAY` 对应 `123456-R1` 和 `123456-R2`。缺号、重复原单或超额退款不抵扣。支付宝仅**合并后仍为不计收支且状态为退款成功**的行参与退款匹配。若已按银行方向转为收入，则按收入统计，避免再次抵扣原支出。
3. 支付宝按主来源平台（`origins[0].kind`）、非空交易对方和有效 `merchantOrderId` 找唯一原支出。空号、全短横线、全斜杠或“无”不能匹配。同一原单可有多笔退款，必须全部不早于原单且合计不超过原始金额。候选重复或校验失败时整组不抵扣，保留提示。
4. 原支出的 `netCents` 减去退款总额，最低为零。退款流水仍留在不计收支中。抵扣归入原支出的日期和分类，跨月筛选仍生效。只勾选退款所在文件时可能失去原单，界面会提示未匹配数。

## 5. 查询、排序和页面状态

下列查询均使用 `prepareBill` 的结果。页面的图表、交易对象汇总、交易明细共享文件范围，分别保存筛选条件。`summarizeBill` 适合需要一套条件的调用方，页面通过拆分接口避免互相重置。

| 接口 | 结果 |
| --- | --- |
| `filterBill(entries, filters = {})` | 筛选后明细数组，保持输入顺序 |
| `summarizeOverview(entries, filters = {})` | `{ rows, totals, byCategory, trend }`，分类和趋势项为 `{ key, ...totals }` |
| `summarizeCounterparties(rows)` | 对已筛选的行按名称分组，页面先用对象区条件调用 `filterBill` |
| `summarizeByCurrency(entries, filters = {})` | 按实际币种返回 `{ CNY: report, USD: report }`，每份报告结构同 `summarizeBill` |
| `summarizeBill(entries, filters = {})` | 概览结果外加 `byCounterparty`，使用同一套条件 |
| `sortBillRows(rows, field, order)` | `time`（默认）、`amountCents` 或 `netCents` |
| `sortCounterparties(groups, field, order)` | `totalCents`（默认）、`incomeCents`、`expenseCents` 或 `lastTime` |

- `filters.currency` 支持 `CNY` 和 `USD`。直接向单币汇总接口传入混币结果会抛出 `RangeError`，需先按币种筛选或使用 `summarizeByCurrency`。退款关联也按币种隔离。
- `startDate` 和 `endDate` 使用 `YYYY-MM-DD`，包含首尾，可单边限定，起始晚于结束会报错。`granularity` 默认为 `month`，也可用 `day`。趋势按时间升序，只返回有明细的时段，空档由图表处理。
- `categories` 和 `counterparties` 都是字符串数组，同维度取并集、跨维度取交集。空数组表示不限。旧参数 `category` 并入分类集合。传合并后的完整分类键。对象空名用 `['']` 匹配，页面显示“未填写交易对象”。`direction` 为 `DIRECTION.INCOME`、`EXPENSE`、`NEUTRAL`、`INTERNAL` 对应的“收入”“支出”“不计收支”“内部转账”，留空不限。
- `totals` 包含 `count`、`incomeCount`、`expenseCount`、`neutralCount`、`internalCount`，以及 `incomeCents`、`expenseCents`、`neutralCents`、`internalCents`、`refundCents`、`balanceCents`。结余为收入减支出，内部转账单独汇总，与不计收支均不影响结余。**汇总的 `balanceCents` 是筛选范围内的收支结余，招行原始行的同名字段是银行联机余额。**
- 对象项包含 `key`、所有合计字段、`lastTime`、`totalCents` 和 `byCategory`。最后时间取所有筛选行的最大时间，包含中性流水和内部转账。交易额为收入、抵扣退款后的支出、内部转账和不计收支流水之和。例如支出 100 元、收到 30 元不计收支的关联退款，支出为 70 元，交易额为 100 元。对象内分类为 `{ key, totalCents }`，按交易额降序，同额按中文分类名排序。分类同样统计四个方向的计入金额，默认简列前三项，展开可查看全部。对象名称下另列内部转账和不计收支的笔数和金额。
- 明细、交易来源、对象最后交易时间及 PDF 对只有日期的交易显示“日期 时间不详”。排序和匹配仍使用原始时间，明确记录的零点保持不变。
- 排序返回稳定的新数组，`order` 支持 `asc` 和 `desc`（默认）。先全量排序再分页，对象每页 8 项，明细每页 15 笔。点击分类柱只改变图表条件。点击对象的“查看明细”才将该区域的日期、分类、方向和指定对象带到明细。
- 候选分类和对象取自全部勾选文件合并后的明细。切换文件时移除不再存在的候选，默认时间范围随数据更新，自选范围保留。账户名、文件名和交易文本使用文本节点呈现。

### PDF 统计报告

导入账单后，在“导出为 PDF”旁设置交易额下限（默认 0，单位跟随当前币种）。点击后浏览器本地下载 A4 报告。概览、走势和完整分类排行沿用图表筛选、时间粒度及排行方向。交易对象汇总沿用独立的对象表筛选，按包含内部转账和不计收支的交易额降序，严格大于下限的对象最多列出 100 个。明细筛选、表格分页和手动排序不影响报告。

[bill_report.js](../../server/resources/scripts/browser/apps/bill/bill_report.js) 逐页绘制统计数据，[pdf_pages.js](../../server/resources/scripts/browser/apps/bill/pdf_pages.js) 将图像封装成 PDF。报告不含交易明细，也无法用于恢复账单，需要重新导入时使用总账单 JSON。

## 6. 回归验证

在仓库根目录的 PowerShell 中运行以下命令。测试使用虚构数据，不依赖用户原件。

```powershell
& .\tools\node-v26.13.1-win-x64\node.exe --test server/scripts/test/bill_bank_partial.test.js server/scripts/test/bill_wallet_partial.test.js server/scripts/test/bill_partial_import.test.js server/scripts/test/bill_guide.test.js server/scripts/test/bill_pdf_pages.test.js server/scripts/test/alipay_csv.test.js server/scripts/test/meituan_csv.test.js server/scripts/test/bill_four_files.test.js server/scripts/test/wechat_statement.test.js server/scripts/test/cmb_statement.test.js server/scripts/test/boc_statement.test.js server/scripts/test/boc_match.test.js server/scripts/test/bill_merge.test.js server/scripts/test/bill_summary.test.js server/scripts/test/bill_archive.test.js server/scripts/test/bill_archive_combinations.test.js
```

| 修改位置 | 优先检查 |
| --- | --- |
| 部分导入 | [bill_partial_import.test.js](../../server/scripts/test/bill_partial_import.test.js)、[bill_bank_partial.test.js](../../server/scripts/test/bill_bank_partial.test.js)、[bill_wallet_partial.test.js](../../server/scripts/test/bill_wallet_partial.test.js) 覆盖连续坏行、引号损坏、空分类、错误引用及有效交易去重 |
| CSV 解码与表头 | [alipay_csv.test.js](../../server/scripts/test/alipay_csv.test.js) 中的编码、引号、跨行、千分位、错误行号 |
| 美团和四种文件联测 | [meituan_csv.test.js](../../server/scripts/test/meituan_csv.test.js) 和 [bill_four_files.test.js](../../server/scripts/test/bill_four_files.test.js) 检查标题提取、三方混付、花呗还款和退款。运行 `node server/scripts/test/bill_fixture_files.js` 可在 `.bin/bill_four_files/` 生成四份虚构文件 |
| 微信工作簿 | [wechat_statement.test.js](../../server/scripts/test/wechat_statement.test.js) 中的 XLSX 文件读取、表头、日期系统、金额、长单号和占位符 |
| PDF 文字定位 | [cmb_statement.test.js](../../server/scripts/test/cmb_statement.test.js) 中的跨页、跨行、金额符号、同名不同账号。另在浏览器验证真实 PDF 和 worker 加载 |
| 中国银行信用卡 | [boc_statement.test.js](../../server/scripts/test/boc_statement.test.js)、[boc_match.test.js](../../server/scripts/test/boc_match.test.js) 覆盖单币、双币、跨年、无表头续页、还款、跨币种确认、三方支付和歧义 |
| 总账单往返与混合导入 | [bill_archive.test.js](../../server/scripts/test/bill_archive.test.js) 和 [bill_archive_combinations.test.js](../../server/scripts/test/bill_archive_combinations.test.js) 覆盖五平台 31 个非空子集、JSON 互合、拆分重叠、重复次数、选择状态、同名文件、参考汇总及损坏文件 |
| 文件合并 | [bill_merge.test.js](../../server/scripts/test/bill_merge.test.js) 中的重叠文件、缺号、日期精度、双向唯一、中性方向继承、三方优先级、内部转账、提现服务费及来源保留 |
| 汇总和筛选 | [bill_summary.test.js](../../server/scripts/test/bill_summary.test.js) 中的退款、关闭交易、多选、分类排行、稳定排序 |

浏览器复测时，使用未登录会话分别导入五种账单，再追加重复文件。检查去重数、三组独立筛选、来源弹框原始标记、取消勾选后恢复原貌和清除后的空白状态。PDF.js 和 SheetJS 会按需加载同源静态脚本，账单内容应留在本地。不要把真实账单、对手名称、卡号或个人文件路径写入仓库测试和文档。
