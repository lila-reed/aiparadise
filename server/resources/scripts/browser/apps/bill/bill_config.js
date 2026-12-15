import { BILL_SOURCE } from '../../../common/apps/bill/bill_sources.js';

/** 导入与下载共用的文件扩展名。 */
export const FORMAT = Object.freeze({ CSV: 'csv', XLSX: 'xlsx', PDF: 'pdf', JSON: 'json' });

/** 文件选择器的 MIME 类型。 */
export const MIME = Object.freeze({
  [FORMAT.CSV]: 'text/csv',
  [FORMAT.XLSX]: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  [FORMAT.PDF]: 'application/pdf',
  [FORMAT.JSON]: 'application/json',
});

/** 本地日期格式 YYYY-MM-DD，供报告日期和文件名共用。 */
export const DATE_LOCALE = 'sv-SE';

/**
 * @typedef {object} BillImport
 * @property {string} id 页面入口标识，保留现有按钮和 data-guide 值。
 * @property {string} title 账单名称。
 * @property {string} image 引导文件中的平台标识。
 * @property {number} pages 引导总页数，文件序号从 1 开始。
 * @property {string} [kind] 解析器的来源标签。未配置时仅开放引导。
 * @property {string} [inputId] 已支持来源的文件选择器 ID。
 * @property {string} [format] 已支持来源的文件格式。
 */

/** @type {BillImport[]} 按弹窗展示顺序排列。 */
export const BILL_IMPORTS = [
  { id: 'alipay', title: '支付宝账单', image: 'alipay', pages: 6,
    kind: BILL_SOURCE.ALIPAY, inputId: 'file', format: FORMAT.CSV },
  { id: 'wechat', title: '微信账单', image: 'wechat', pages: 8,
    kind: BILL_SOURCE.WECHAT, inputId: 'wechat-file', format: FORMAT.XLSX },
  { id: 'meituan', title: '美团钱包账单', image: 'meituan', pages: 7,
    kind: BILL_SOURCE.MEITUAN, inputId: 'meituan-file', format: FORMAT.CSV },
  { id: 'bank', title: '招商银行账单', image: 'cmb', pages: 4,
    kind: BILL_SOURCE.CMB, inputId: 'bank-file', format: FORMAT.PDF },
  { id: 'boc-credit', title: '中国银行信用卡账单', image: 'boc', pages: 5,
    kind: BILL_SOURCE.BOC, inputId: 'boc-file', format: FORMAT.PDF },
  { id: 'ccb', title: '中国建设银行账单', image: 'ccb', pages: 8 },
];

/** 引导资源使用同一目录和文件名规则，按数值生成有序地址。 */
export function guideImages({ image, pages }) {
  return Array.from({ length: pages }, (_, index) => `/image/bill/tutorial_${image}_${index + 1}.png`);
}
