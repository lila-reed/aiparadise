import { button, node } from './ra2_ui.js';

export const SYSTEMS = { league: '联赛', groups: '小组赛', swiss: '瑞士轮赛', single: '单败淘汰赛', double: '双败淘汰赛' };
const ALWAYS = ['ww:mechanics', 'ww:ra2', 'lab:bots'];
const MOD_LABEL = {
  'ww:yr': '尤里的复仇', 'ww:official-maps': '官方地图包', 'ww:expansion-maps': '扩展地图包',
  'ww:community-maps': '社区地图包', 'ap:connector': '比赛 Bot',
};
export const modName = id => MOD_LABEL[id] || id;

/** 地图内容包和基础依赖由服务端添加，只配置对战服务与本机均有的附加项。 */
export function modPicker(inventory, selected, change) {
  const holder = node('div', 'mod-picker');
  holder.append(node('strong', '', '附加 MOD'));
  const options = (inventory ?? []).filter(m => !ALWAYS.includes(m.id) && m.id !== 'ww:yr-mechanics');
  const ids = new Set([...options.map(m => m.id), ...selected]);
  if (!ids.size) holder.append(node('span', 'minor', '未检测到可选扩展'));
  for (const id of ids) {
    const mod = options.find(m => m.id === id);
    const label = node('label', mod ? '' : 'bad');
    const enabled = node('input');
    enabled.type = 'checkbox';
    enabled.checked = selected.includes(id);
    enabled.onchange = () => change(enabled.checked ? [...selected, id] : selected.filter(item => item !== id));
    label.title = id + (mod ? ' · ' + mod.version : ' · 不可用');
    label.append(enabled, document.createTextNode(modName(id)));
    holder.append(label);
  }
  return holder;
}

export function newStage(maps, mods, first) {
  return { name: first ? '积分赛' : '淘汰赛', system: first ? 'league' : 'single', teamSize: 1,
    rounds: 1, groups: 2, advance: 0, melee: false, maps: maps.slice(), mods: mods.slice() };
}

export function stageSize(stages, index, count) {
  const entrants = stages.slice(0, index).reduce((n, s) => s.advance || n, count);
  const s = stages[index];
  const capacity = !s.melee ? 2 * s.teamSize : Math.ceil(entrants / s.teamSize /
    (s.system === 'groups' ? s.groups : 1)) * s.teamSize;
  return { entrants, capacity };
}

const range = (start, end) => Array.from({ length: end - start + 1 }, (_, i) => [start + i, start + i]);

/** 编辑器以用户选定的顺序提交，任何阶段的地图和扩展均为独立快照。 */
export function editStages(host, stages, count, server, chooseMap, render, validate) {
  host.replaceChildren(...stages.map((s, index) => {
    const { entrants, capacity } = stageSize(stages, index, count);
    const card = node('section', 'stage-card');
    const head = node('div', 'row');
    const name = node('input');
    name.value = s.name;
    name.maxLength = 32;
    name.setAttribute('aria-label', '第 ' + (index + 1) + ' 阶段名称');
    name.oninput = () => { s.name = name.value.trim(); validate(); };
    const tools = node('div', 'links');
    for (const [label, action, disabled] of [
      ['上移', () => stages.splice(index - 1, 0, ...stages.splice(index, 1)), !index],
      ['下移', () => stages.splice(index + 1, 0, ...stages.splice(index, 1)), index === stages.length - 1],
      ['移除', () => stages.splice(index, 1), stages.length === 1],
    ]) {
      const item = button(label, () => { action(); render(); });
      item.disabled = disabled;
      tools.append(item);
    }
    head.append(node('strong', 'stage-number', String(index + 1).padStart(2, '0')), name, tools);
    const fields = node('div', 'stage-fields');
    function field(key, title, values) {
      const label = node('label', '', title);
      const select = node('select');
      for (const [id, text] of values) select.add(new Option(text, id));
      select.value = String(s[key]);
      select.onchange = () => {
        s[key] = key === 'system' ? select.value : key === 'melee' ? select.value === 'true' : Number(select.value);
        if (key === 'system') {
          if (['single', 'double'].includes(s.system)) s.rounds = 1;
          if (!['league', 'groups'].includes(s.system)) s.melee = false;
          if (s.system === 'groups') s.groups = Math.max(2, s.groups);
        }
        render();
      };
      label.append(select);
      fields.append(label);
    }
    field('system', '赛制', Object.entries(SYSTEMS));
    field('teamSize', '每队人数', range(1, 4));
    if (['league', 'groups'].includes(s.system)) field('melee', '形式', [[false, '两队对阵'], [true, '同场混战']]);
    if (s.system === 'groups') field('groups', '小组数', range(2, 6));
    if (!['single', 'double'].includes(s.system)) field('rounds', '轮数', range(1, 12));
    if (index < stages.length - 1) field('advance', '晋级人数', [[0, '全部'], ...range(2, 12)]);
    else s.advance = 0;
    const map = node('div', 'stage-map');
    const names = s.maps.map(id => server?.maps.find(m => m.id === id)?.title ?? id);
    const choose = button('选择地图', () => chooseMap(index));
    choose.disabled = !server?.available;
    map.append(choose, node('span', '', names.length > 3 ? names.slice(0, 2).join('、') + ' 等 ' + names.length + ' 张' : names.join('、') || '待选择'),
      node('span', 'minor', entrants + ' 人参赛 · 每局 ' + capacity + ' 席'));
    card.append(head, fields, map, modPicker(server?.mods, s.mods, next => { s.mods = next; render(); }));
    return card;
  }));
  const add = button('＋ 添加阶段', () => {
    const last = stages.at(-1);
    stages.push(newStage(last.maps, last.mods, false));
    render();
  }, 'secondary');
  add.disabled = stages.length >= 12;
  host.append(add, node('p', 'hint', '按上一阶段名次晋级，连续席位组成新队。晋级人数须保留完整队伍。循环赛和小组赛可设混战，双败决赛中胜者组首次失利将加赛。'));
}
