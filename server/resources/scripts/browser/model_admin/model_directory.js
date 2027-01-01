import { copyDisplayedText } from './clipboard.js';

const PAGE_SIZE = 25;
const get = id => document.getElementById('model-directory-' + id);

/** 保留服务商顺序，只为当前页创建节点。关闭时释放列表和连接引用。 */
export function showModelDirectory(title, models, target) {
  const dialog = document.getElementById('model-directory');
  const filter = get('filter');
  const rows = get('rows');
  const message = get('message');
  const previous = get('prev');
  const next = get('next');
  let matches = models;
  get('source').textContent = title;
  filter.value = '';

  function modelRow(model) {
    const row = document.createElement('li');
    const id = document.createElement('code');
    id.textContent = model;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'user-action-button';
    copy.textContent = '复制';
    copy.onclick = () => copyDisplayedText(id, message, '已复制模型名');
    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'user-action-button';
    select.textContent = '填入';
    select.onclick = () => {
      dialog.close();
      target.value = model;
      target.focus();
      target.select();
    };
    row.append(id, copy, select);
    return row;
  }

  function render(page) {
    const pages = Math.ceil(matches.length / PAGE_SIZE);
    const start = page * PAGE_SIZE;
    message.textContent = '';
    get('count').textContent = !models.length ? '此连接未返回可用模型' : matches === models
      ? '共 ' + models.length + ' 个模型' : '匹配 ' + matches.length + ' / ' + models.length + ' 个模型';
    rows.replaceChildren(...matches.slice(start, start + PAGE_SIZE).map(modelRow));
    rows.scrollTop = 0;
    get('pager').hidden = pages <= 1;
    get('page').textContent = '第 ' + (page + 1) + ' / ' + pages + ' 页';
    previous.disabled = page === 0;
    next.disabled = page + 1 >= pages;
    previous.onclick = () => render(page - 1);
    next.onclick = () => render(page + 1);
  }

  filter.oninput = () => {
    const query = filter.value.trim().toLowerCase();
    matches = query ? models.filter(id => id.toLowerCase().includes(query)) : models;
    render(0);
  };
  get('close').onclick = () => dialog.close();
  dialog.onclose = () => {
    rows.replaceChildren();
    filter.oninput = previous.onclick = next.onclick = get('close').onclick = dialog.onclose = null;
  };
  render(0);
  dialog.showModal();
}
