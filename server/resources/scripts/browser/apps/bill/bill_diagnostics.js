const PAGE_SIZE = 20;

/** 在本地按需显示原始行内容，所有账单字段都只作为文本插入。 */
function issueCard({ file, location, reason, raw, kept, failed }) {
  const card = document.createElement('article');
  const heading = document.createElement('h3');
  heading.textContent = file;
  const status = document.createElement('small');
  const action = failed ? '文件未导入' : kept ? '已保留，需核对' : '已跳过';
  status.textContent = [action, location].filter(Boolean).join(' · ');
  const message = document.createElement('p');
  message.textContent = reason;
  card.append(heading, status, message);
  if (raw) {
    const details = document.createElement('details');
    const label = document.createElement('summary');
    label.textContent = '查看原始字段';
    const content = document.createElement('pre');
    content.textContent = raw;
    details.append(label, content);
    card.append(details);
  }
  return card;
}

/** 完全失败的文件立即弹窗。部分成功的异常保留到清除账单，追加导入不会覆盖。 */
export function createImportDiagnostics() {
  const get = id => document.getElementById(id);
  const warning = get('import-warning');
  const dialog = get('issue-dialog');
  const list = get('issue-list');
  const previous = get('issue-prev');
  const next = get('issue-next');
  const issues = [];
  let records = [];
  let page = 0;
  let partialFiles = 0;
  let keptCount = 0;

  /** 限制一次生成的元素数量，整列损坏时也能逐页查看。 */
  function render(index) {
    page = index;
    const pages = Math.ceil(records.length / PAGE_SIZE);
    const start = page * PAGE_SIZE;
    list.replaceChildren(...records.slice(start, start + PAGE_SIZE).map(issueCard));
    list.scrollTop = 0;
    previous.disabled = page === 0;
    next.disabled = page + 1 === pages;
    get('issue-pager').hidden = pages <= 1;
    get('issue-page').textContent = `${page + 1} / ${pages}`;
  }

  /** 重用同一对话框，每次从首条异常开始。 */
  function show(title, note, entries) {
    get('issue-title').textContent = title;
    get('issue-note').textContent = note;
    records = entries;
    render(0);
    if (!dialog.open) dialog.showModal();
  }

  /** 按实际导入文件记录，JSON 里的来源及行号由解析器提供。 */
  function record(partial, failures) {
    for (const { file, problems } of partial) {
      partialFiles++;
      for (const issue of problems) {
        if (issue.kept) keptCount++;
        issues.push({ file, ...issue });
      }
    }
    warning.hidden = !issues.length;
    get('issue-summary').textContent = `${partialFiles} 个文件存在异常，跳过 ${issues.length - keptCount} 处，保留待核对 ${keptCount} 处。`;
    if (failures.length) {
      const entries = [];
      for (const { file, reason, problems } of failures) {
        entries.push({ file, reason, failed: true });
        for (const issue of problems) entries.push({ file, ...issue, failed: true });
      }
      show('账单解析失败', `以下 ${failures.length} 个文件未导入。其他有效数据已保留，请检查账单类型、文件格式和内容。`, entries);
    }
  }

  /** 清空内存中的原始行以及对话框中的文本。 */
  function clear() {
    issues.length = 0;
    partialFiles = keptCount = 0;
    warning.hidden = true;
    dialog.close();
    records = [];
    list.replaceChildren();
  }

  previous.onclick = () => render(page - 1);
  next.onclick = () => render(page + 1);
  get('show-issues').onclick = () => show('账单解析详情',
    '已跳过的记录不参与统计。请核对保留项，原始字段可能包含个人信息，仅在本页显示。', issues);
  get('close-issues').onclick = () => dialog.close();
  dialog.onclose = () => {
    if (dialog.open) return;
    records = [];
    list.replaceChildren();
  };
  return { record, clear };
}
