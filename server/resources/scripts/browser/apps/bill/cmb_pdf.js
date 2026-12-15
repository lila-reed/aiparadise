import { BANK_TITLE, BILL_SOURCE } from '../../../common/apps/bill/bill_sources.js';
import { parseBocStatement } from '../../../common/apps/bill/boc_statement.js';
import { parseCmbStatement } from '../../../common/apps/bill/cmb_statement.js';
import { getDocument, GlobalWorkerOptions } from '../../../vendor/pdfjs/pdf.js';

// 本地分发 pdfjs-dist 5.4.624 的通用构建和同版本 worker，文件扩展名适配静态服务。
GlobalWorkerOptions.workerSrc = new URL('../../../vendor/pdfjs/pdf_worker.js', import.meta.url).href;

/** 仅读取本机 PDF 文字层，不渲染页面、不加载外部字体或执行文档脚本。 */
async function readPdfPages(buffer) {
  const task = getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    useWorkerFetch: false,
    disableFontFace: true,
    useWasm: false,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    const pages = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const { items } = await page.getTextContent();
      pages.push(items);
      page.cleanup();
    }
    return pages;
  } catch (error) {
    if (error.name === 'PasswordException') throw new Error('请先解除 PDF 的打开密码，再导入流水。');
    if (error.name === 'InvalidPDFException') throw new Error('文件不是有效的 PDF。');
    throw error;
  } finally {
    await task.destroy();
  }
}

/** 保留原有招行接口。 */
export async function parseCmbPdf(buffer, options = {}) {
  return parseCmbStatement(await readPdfPages(buffer), options);
}

/** 解析中国银行信用卡单币或双币月结单。 */
export async function parseBocPdf(buffer, options = {}) {
  return parseBocStatement(await readPdfPages(buffer), options);
}

/** 拖放和按钮共用一次文字提取，不依赖 PDF 文件名。 */
export async function parseBankPdf(buffer, options = {}) {
  const pages = await readPdfPages(buffer);
  const title = pages[0].map(item => item.str).join('').replace(/\s/g, '');
  if (title.includes(BANK_TITLE.BOC)) return { kind: BILL_SOURCE.BOC, rows: parseBocStatement(pages, options) };
  if (title.includes(BANK_TITLE.CMB)) return { kind: BILL_SOURCE.CMB, rows: parseCmbStatement(pages, options) };
  throw new Error('未找到受支持的银行账单标题，请选择含文字层的招行流水或中国银行信用卡账单。');
}
