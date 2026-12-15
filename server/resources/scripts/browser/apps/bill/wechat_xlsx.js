import { read, utils } from '../../../vendor/sheetjs/xlsx.js';
import { parseWeChatStatement } from '../../../common/apps/bill/wechat_statement.js';

/** 微信导出的 XLSX 为 ZIP 容器，拒绝误选的文本、旧版 XLS 或加密文件。 */
const ZIP_HEADER = [0x50, 0x4b, 0x03, 0x04];

/** 读取微信支付导出的首张工作表，保留日期序号、数值金额和文本单号。 */
export function parseWeChatXlsx(input, options = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!ZIP_HEADER.every((value, index) => bytes[index] === value)) {
    throw new Error('请选择解压后的微信支付 XLSX 文件，如有打开密码请先解除。');
  }
  let workbook;
  try {
    workbook = read(bytes, { type: 'array', sheets: 0, cellFormula: false, cellHTML: false, cellText: false });
  } catch {
    throw new Error('无法读取微信支付 XLSX，请检查文件是否完整。');
  }
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error('微信支付 XLSX 缺少工作表。');
  const rows = utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
  return parseWeChatStatement(rows, { ...options, date1904: Boolean(workbook.Workbook?.WBProps?.date1904) });
}
