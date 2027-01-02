import { exportBillJson, parseBillJson } from '../../../common/apps/bill/bill_archive.js';
import { isMeituanCsv, parseMeituanCsv } from '../../../common/apps/bill/meituan_csv.js';
import { decodeInput, parseAlipayCsv } from '../../../common/apps/bill/alipay_csv.js';
import { BILL_SOURCE, mergeBills } from '../../../common/apps/bill/bill_merge.js';
import { prepareBill } from '../../../common/apps/bill/bill_summary.js';
import { BILL_IMPORTS, DATE_LOCALE, FORMAT, MIME } from './bill_config.js';
import { createImportDiagnostics } from './bill_diagnostics.js';
import { createBillGuide } from './bill_guide.js';

const DOWNLOAD_URL_LIFETIME_MS = 1000;

/** 支付宝与美团共用 CSV 扩展名，拖放时按表头识别。 */
const READERS = new Map([
  [FORMAT.CSV, { kind: BILL_SOURCE.ALIPAY, parse: parseAlipayCsv }],
  [FORMAT.XLSX, { kind: BILL_SOURCE.WECHAT, parse: async (bytes, options) => (await import('./wechat_xlsx.js')).parseWeChatXlsx(bytes, options) }],
]);

const MEITUAN_READER = { kind: BILL_SOURCE.MEITUAN, parse: parseMeituanCsv };

/** 仅在读取 PDF 时加载 PDF.js。 */
async function parseFile(extension, bytes, options) {
  if (extension === FORMAT.PDF) return (await import('./bank_pdf.js')).parseBankPdf(bytes, options);
  const input = extension === FORMAT.CSV ? decodeInput(bytes) : bytes;
  const reader = extension === FORMAT.CSV && isMeituanCsv(input) ? MEITUAN_READER : READERS.get(extension);
  return { kind: reader.kind, rows: await reader.parse(input, options) };
}

const exportButton = document.getElementById('export-json');

/** 本地生成明文 JSON，下载触发后释放临时 URL。 */
function downloadArchive(sources) {
  const blob = new Blob([exportBillJson(sources)], { type: MIME[FORMAT.JSON] + ';charset=utf-8' });
  downloadFile(blob, '总账单-' + new Date().toLocaleDateString(DATE_LOCALE) + '.' + FORMAT.JSON);
}

/** 在本地下载生成的文件。 */
export function downloadFile(blob, name) {
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(blob);
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), DOWNLOAD_URL_LIFETIME_MS);
  }
}

const fileList = document.getElementById('file-list');
const fileHint = document.getElementById('file-name');
const initialHint = fileHint.textContent;
const error = document.getElementById('error');
const overlay = document.getElementById('drop');

/**
 * @typedef {object} BillSource
 * @property {string} name 文件名，同名文件独立勾选。
 * @property {string} kind 账单平台。
 * @property {number} fileIndex 导入序号，不随勾选变化。
 * @property {Array} rows 原始解析行，切换文件范围时重新去重及关联退款。
 * @property {boolean} checked 当前是否纳入合并。
 */

/** 建立页面内存中的账单集合。 */
export function bindBillFiles(onChange) {
  /** @type {BillSource[]} */
  const sources = [];
  const diagnostics = createImportDiagnostics();
  let generation = 0;
  let pending = Promise.resolve();

  /** 每次都以勾选的原始文件为准，取消勾选时不丢失另一份文件里的重叠行。 */
  function combine(reset = false) {
    const selected = sources.filter(source => source.checked);
    const { rows, duplicateCount } = mergeBills(selected);
    const kinds = new Set(selected.map(source => source.kind));
    document.getElementById('source').textContent = kinds.size > 1 ? '多来源' : selected[0]?.kind || '未选择';
    const matched = rows.filter(row => row.origins.some(origin => origin.kind !== row.origins[0].kind)).length;
    document.getElementById('file-count').textContent = `已选 ${selected.length} / ${sources.length}`;
    document.getElementById('all-files').disabled = selected.length === sources.length;
    document.getElementById('workspace').hidden = selected.length === 0;
    document.getElementById('merged').textContent = selected.length
      ? `合并后 ${rows.length} 笔 · 已排除 ${duplicateCount} 笔跨文件重复交易` +
        (kinds.size > 1 ? ` · 其中跨平台合并 ${matched} 笔` : '')
      : '请至少勾选一个文件查看账单。';
    if (!selected.length) return;
    try {
      onChange(prepareBill(rows), reset);
    } catch (reason) {
      document.getElementById('workspace').hidden = true;
      document.getElementById('merged').textContent = '账单合并失败，请调整文件选择。' + reason.message;
    }
  }

  /** 显示独立文件开关，同名时通过序号区分。 */
  function appendSource(source) {
    source.fileIndex = sources.length + 1;
    sources.push(source);
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = source.checked;
    input.onchange = () => {
      source.checked = input.checked;
      combine();
    };
    const name = document.createElement('span');
    name.textContent = `${source.fileIndex}. ${source.kind} · ${source.name}`;
    name.title = source.name;
    const count = document.createElement('small');
    count.textContent = source.rows.length + ' 笔';
    label.append(input, name, count);
    fileList.append(label);
  }

  /** 同一批按选择顺序读取，逐一提示失败文件，保留成功的文件及之前的结果。 */
  async function readFiles(files, current, expected) {
    const accepted = [];
    const failures = [];
    const partial = [];
    for (const file of files) {
      if (current !== generation) return;
      const problems = [];
      const options = { onIssue: issue => problems.push(issue) };
      try {
        const extension = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();
        fileHint.textContent = `正在本地读取 ${file.name}`;
        if (extension === FORMAT.JSON) {
          if (expected && expected !== FORMAT.JSON) throw new Error('请使用“导入总账单”打开 JSON 文件。');
          const restored = parseBillJson(await file.arrayBuffer(), options);
          for (const source of restored) accepted.push(source);
        } else {
          if (expected === FORMAT.JSON) throw new Error('请选择总账单 JSON 文件。');
          if (extension !== FORMAT.PDF && !READERS.has(extension)) throw new Error('请选择 JSON、CSV、XLSX 或 PDF 账单。');
          const { kind, rows } = await parseFile(extension, await file.arrayBuffer(), options);
          if (expected && kind !== expected) throw new Error('请检查文件类型，使用对应的账单入口导入。');
          if (!rows.length) throw new Error('未找到有效交易记录');
          accepted.push({ name: file.name, kind, rows, checked: true });
        }
        if (problems.length) partial.push({ file: file.name, problems });
      } catch (reason) {
        failures.push({ file: file.name, reason: reason.message, problems });
      }
    }
    if (current !== generation) return;
    error.hidden = !failures.length;
    error.textContent = failures.map(({ file, reason }) => `${file} — ${reason}`).join('\n');
    diagnostics.record(partial, failures);
    fileHint.textContent = sources.length || accepted.length ? '可继续拖入文件，勾选的账单用于全部统计和明细' : initialHint;
    if (!accepted.length) return;
    const reset = !sources.length;
    for (const source of accepted) appendSource(source);
    document.getElementById('files').hidden = false;
    combine(reset);
  }

  /** 快照 FileList 后排队，连续拖放也按用户的导入顺序合并。 */
  function enqueue(inputFiles, expected) {
    const files = [...inputFiles];
    if (!files.length) return;
    const current = generation;
    exportButton.disabled = true;
    const task = pending.then(() => readFiles(files, current, expected)).catch(reason => {
      if (current !== generation) return;
      error.hidden = false;
      error.textContent = '读取账单失败，' + reason.message;
    });
    pending = task;
    task.then(() => {
      if (pending === task) exportButton.disabled = !sources.length;
    });
  }

  const dialog = document.getElementById('import-dialog');
  const openGuide = createBillGuide();
  const grid = dialog.querySelector('.import-grid');
  const option = document.getElementById('import-option');
  document.getElementById('import').onclick = () => dialog.showModal();
  document.getElementById('close-import').onclick = () => dialog.close();

  /** 选择器和按钮共用配置，拖入的文件则按扩展名和内容识别。 */
  function bindInput(button, input, kind, format) {
    input.accept = `.${format},${MIME[format]}`;
    button.onclick = () => {
      dialog.close();
      input.click();
    };
    input.onchange = () => {
      enqueue(input.files, kind);
      input.value = '';
    };
  }

  for (const source of BILL_IMPORTS) {
    const item = option.content.firstElementChild.cloneNode(true);
    const button = item.querySelector('button');
    const guide = item.querySelector('[data-guide]');
    button.id = 'import-' + source.id;
    button.prepend(source.title);
    button.disabled = !source.kind;
    button.querySelector('small').textContent = source.format?.toUpperCase() ?? '暂未开放';
    guide.dataset.guide = source.id;
    guide.setAttribute('aria-label', guide.textContent + source.title);
    guide.onclick = () => openGuide(source);
    grid.append(item);
    if (!source.kind) continue;
    const input = document.createElement('input');
    input.type = 'file';
    input.hidden = true;
    input.multiple = true;
    input.id = source.inputId;
    dialog.before(input);
    bindInput(button, input, source.kind, source.format);
  }
  bindInput(document.getElementById('import-json'), document.getElementById('json-file'), FORMAT.JSON, FORMAT.JSON);
  exportButton.onclick = () => {
    try {
      downloadArchive(sources);
    } catch (reason) {
      error.hidden = false;
      error.textContent = '导出总账单失败，' + reason.message;
    }
  };
  document.getElementById('all-files').onclick = () => {
    for (const source of sources) source.checked = true;
    for (const input of fileList.querySelectorAll('input')) input.checked = true;
    combine();
  };
  document.getElementById('clear').onclick = () => {
    generation++;
    sources.length = 0;
    diagnostics.clear();
    exportButton.disabled = true;
    fileList.replaceChildren();
    error.hidden = true;
    error.textContent = '';
    document.getElementById('files').hidden = true;
    document.getElementById('source').textContent = '';
    document.getElementById('workspace').hidden = true;
    fileHint.textContent = initialHint;
    onChange([], true);
  };
  document.ondragover = event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    overlay.hidden = false;
  };
  document.ondragleave = event => {
    if (!event.relatedTarget) overlay.hidden = true;
  };
  document.ondrop = event => {
    event.preventDefault();
    overlay.hidden = true;
    enqueue(event.dataTransfer.files);
  };
}
