import { button, element, node, notify } from './ra2_ui.js';
import { RA2_LIMITS } from '../../../common/games/ra2/ra2_rules.js';

/** 两个赛场各自按发起者筛选。筛选发生在服务端分页之前。 */
export function historyTools(request, reload, current, refresh, removed) {
  const holder = element('history-filter');
  const filter = node('select');
  filter.setAttribute('aria-label', '按比赛分类筛选');
  const all = '*';
  const choices = node('datalist');
  choices.id = 'archive-categories';
  holder.append(filter, choices);
  filter.onchange = () => reload();

  function categories(list = []) {
    const selected = filter.value || (filter.options.length ? '' : all);
    filter.replaceChildren(new Option('全部分类', all), new Option('未分类', ''),
      ...list.map(name => new Option(name, ':' + name)));
    filter.value = selected;
    if (filter.selectedIndex < 0) filter.value = all;
    choices.replaceChildren(...list.map(name => new Option(name)));
  }
  categories();

  const dialog = node('dialog', 'archive-dialog');
  dialog.setAttribute('aria-label', '整理比赛');
  const form = node('form', 'dialog-body');
  const title = node('input'), category = node('input');
  title.maxLength = RA2_LIMITS.title;
  category.maxLength = RA2_LIMITS.category;
  category.setAttribute('list', choices.id);
  category.placeholder = '留空归入未分类';
  const actions = node('div', 'links');
  const save = node('button', 'primary', '保存');
  const remove = button('删除记录', () => {}, 'link bad');
  const feedback = node('p', 'bad');
  feedback.setAttribute('role', 'alert');
  actions.append(remove, button('取消', () => dialog.close()), save);
  form.append(node('h2', '', '整理比赛'));
  for (const [text, input] of [['比赛名称', title], ['分类', category]]) {
    const label = node('label', '', text);
    label.append(input);
    form.append(label);
  }
  form.append(feedback, actions);
  dialog.append(form);
  document.body.append(dialog);

  function edit(entry) {
    const id = entry.id;
    title.value = entry.title || '';
    title.placeholder = '留空显示参赛者名称';
    category.value = entry.category || '';
    remove.disabled = Boolean(entry.live);
    feedback.textContent = entry.live ? '请先中止比赛再删除。' : '';
    dialog.showModal();
    async function apply(operation, payload) {
      save.disabled = remove.disabled = true;
      try {
        await request('/' + id + '/' + operation, payload);
        dialog.close();
        if (operation === 'organize' || filter.value === ':' + entry.category) filter.value = all;
        if (current()?.id === id) {
          if (operation === 'delete') removed();
          else await refresh(id);
        }
        await reload();
      } catch (error) { feedback.textContent = error.message; }
      finally { save.disabled = false; remove.disabled = Boolean(entry.live); }
    }
    form.onsubmit = event => {
      event.preventDefault();
      void apply('organize', { title: title.value.trim(), category: category.value.trim() });
    };
    remove.onclick = () => {
      const name = entry.title || (Array.isArray(entry.names) ? entry.names.join('、') : entry.names);
      if (confirm('永久删除「' + name + '」的全部交卷、编程记录、训练和正式录像（含重赛）？此操作无法撤销。')) {
        void apply('delete', { id });
      }
    };
  }

  const stop = element('stop');
  stop.onclick = async () => {
    const match = current();
    if (!match?.live || !confirm('中止本场比赛及全部参赛 Agent？排队、训练和正式对局将停止，已完成的记录与录像保留。')) return;
    stop.disabled = true;
    try {
      await request('/' + match.id + '/stop', {});
      if (current()?.id === match.id) await refresh(match.id);
      await reload();
    } catch (error) { notify(error.message); }
    finally { stop.disabled = false; }
  };

  return {
    query: () => filter.value === all ? '' : '&category=' + encodeURIComponent(filter.value.slice(1)),
    categories,
    reset() { filter.value = all; categories(); dialog.close(); holder.hidden = true; },
    decorate(row, entry) {
      holder.hidden = false;
      const item = row.firstElementChild;
      if (entry.title) {
        item.querySelector('strong').textContent = entry.title;
        item.append(node('span', 'minor', Array.isArray(entry.names) ? entry.names.join('、') : entry.names));
      }
      if (entry.category) item.prepend(node('span', 'archive-tag', entry.category));
      const manage = button('整理', () => edit(entry), 'link arrange');
      manage.setAttribute('aria-label', '整理比赛 ' + (entry.title || entry.names));
      row.append(manage);
    },
  };
}
