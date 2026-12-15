/** 账单没有填写交易对象时保留空字符串作为真实筛选键。 */
export const UNKNOWN_PARTY = '未填写交易对象';
const DATE_LENGTH = 10;
const collator = new Intl.Collator('zh-CN', { numeric: true });

/** 由本次合并的全部记录构建候选项，各筛选区分别保存选择。 */
export function filterOptions(entries) {
  const categories = new Map();
  const counterparties = new Map();
  let startDate = entries[0]?.time.slice(0, DATE_LENGTH) ?? '';
  let endDate = startDate;
  for (const row of entries) {
    const date = row.time.slice(0, DATE_LENGTH);
    if (date < startDate) startDate = date;
    if (date > endDate) endDate = date;
    categories.set(row.category, (categories.get(row.category) || 0) + 1);
    counterparties.set(row.counterparty, (counterparties.get(row.counterparty) || 0) + 1);
  }
  /** 常用项在前，笔数相同按名称排序。 */
  const ranked = counts => [...counts].sort(([a, x], [b, y]) => y - x || collator.compare(a, b));
  return { startDate, endDate, categories: ranked(categories), counterparties: ranked(counterparties) };
}

/** 可搜索多选框。选择为空表示不限，搜索只隐藏候选，不改变已有选择。 */
function createPicker(host, title, onChange) {
  host.append(document.getElementById('picker-template').content.cloneNode(true));
  host.setAttribute('name', 'bill-pickers');
  const caption = host.querySelector('summary span');
  const search = host.querySelector('input');
  const list = host.querySelector('.options');
  const add = host.querySelector('[data-action="add"]');
  const clear = host.querySelector('[data-action="clear"]');
  const selected = new Set();
  search.placeholder = '搜索' + title;
  search.setAttribute('aria-label', search.placeholder);

  /** 显示当前选择，保留完整悬浮提示。 */
  function update() {
    const labels = [...selected].map(key => key || UNKNOWN_PARTY);
    caption.textContent = labels.length === 0 ? '全部' + title :
      labels.length === 1 ? labels[0] : `${title} · ${labels.length} 项`;
    caption.title = labels.join('、') || caption.textContent;
    host.querySelector('.selected-count').textContent = labels.length ? `已选 ${labels.length} 项` : '不限' + title;
    clear.disabled = !labels.length;
  }

  /** 以子串匹配候选，支持只勾选本次搜索结果。 */
  function find() {
    const query = search.value.trim().toLowerCase();
    let found = false;
    for (const option of list.children) {
      option.hidden = !option.title.toLowerCase().includes(query);
      if (!option.hidden) found = true;
    }
    host.querySelector('.no-match').hidden = found;
    add.textContent = query ? '全选搜索结果' : '全选';
    add.disabled = !found;
    list.scrollTop = 0;
  }

  /** 重设选中项并同步复选框。 */
  function select(keys) {
    const requested = new Set(keys);
    selected.clear();
    for (const input of list.querySelectorAll('input')) {
      input.checked = requested.has(input.value);
      if (input.checked) selected.add(input.value);
    }
    update();
  }

  /** 文件范围改变时只保留新范围内存在的选项。 */
  function populate(options, reset) {
    const previous = reset ? [] : [...selected];
    const fragment = document.createDocumentFragment();
    for (const [key, count] of options) {
      const option = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = key;
      option.title = key || UNKNOWN_PARTY;
      const badge = document.createElement('small');
      badge.textContent = count + ' 笔';
      option.append(input, document.createTextNode(option.title), badge);
      fragment.append(option);
    }
    list.replaceChildren(fragment);
    select(previous);
    search.value = '';
    find();
  }

  search.oninput = find;
  list.onchange = ({ target }) => {
    if (target.checked) selected.add(target.value);
    else selected.delete(target.value);
    update();
    onChange();
  };
  add.onclick = () => {
    for (const option of list.children) {
      if (option.hidden) continue;
      const input = option.querySelector('input');
      input.checked = true;
      selected.add(input.value);
    }
    update();
    onChange();
  };
  clear.onclick = () => {
    select([]);
    onChange();
  };
  /** 收起后把键盘焦点还给开关。 */
  function close() {
    host.open = false;
    host.querySelector('summary').focus({ preventScroll: true });
  }
  host.querySelector('[data-action="close"]').onclick = close;
  host.onkeydown = event => {
    if (event.key === 'Escape') close();
  };
  host.ontoggle = () => {
    if (host.open) {
      search.value = '';
      find();
      search.focus({ preventScroll: true });
    }
  };
  return { populate, select, selected };
}

/** 点击筛选框外部时关闭浮层。 */
document.addEventListener('click', event => {
  const open = document.querySelector('.filters details[open]');
  if (open && !open.contains(event.target)) open.open = false;
});

/** 建立独立筛选区，包含日期范围、分类、交易对象和收支类型。 */
export function createFilters(id, prefix, onChange) {
  const host = document.getElementById(id);
  const template = document.getElementById('filter-template').content.cloneNode(true);
  host.insertBefore(template, host.querySelector('.text-button'));
  const fields = {};
  for (const field of host.querySelectorAll('[data-field]')) {
    fields[field.dataset.field] = field;
    field.id = prefix + field.dataset.field;
  }
  const { start, end, direction } = fields;
  const categories = createPicker(fields.category, '分类', onChange);
  const counterparties = createPicker(fields.counterparty, '交易对象', onChange);
  let range;

  /** 复制当前条件，避免不同控件共享可变对象。 */
  function read() {
    return {
      startDate: start.value, endDate: end.value, direction: direction.value,
      categories: [...categories.selected], counterparties: [...counterparties.selected],
    };
  }

  /** 重置或显式转到某交易对象的明细。 */
  function apply(values = {}) {
    start.value = values.startDate ?? range.startDate;
    end.value = values.endDate ?? range.endDate;
    direction.value = values.direction ?? '';
    categories.select(values.categories ?? []);
    counterparties.select(values.counterparties ?? []);
    onChange();
  }

  /** 追加文件时扩展默认时间范围，用户自选日期不随文件变化。 */
  function populate(options, reset) {
    if (reset || !range || (start.value === range.startDate && end.value === range.endDate)) {
      start.value = options.startDate;
      end.value = options.endDate;
    }
    range = { startDate: options.startDate, endDate: options.endDate };
    if (reset) direction.value = '';
    categories.populate(options.categories, reset);
    counterparties.populate(options.counterparties, reset);
    onChange();
  }

  fields.reset.onclick = () => apply();
  start.onchange = end.onchange = direction.onchange = onChange;
  return { read, populate, apply };
}
