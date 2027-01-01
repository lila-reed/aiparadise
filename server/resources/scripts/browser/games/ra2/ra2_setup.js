import { editStages, modPicker, newStage, placementEditor, stageSize } from './ra2_stage_editor.js';
import { RA2_COUNTRIES, RA2_MAX_SEATS, RA2_RANDOM_POSITION } from '../../../common/games/ra2/ra2_protocol.js';
import { RA2_FORMATS, RA2_SERIES, ra2GameCount, ra2Limits, ra2RosterError } from '../../../common/games/ra2/ra2_tournament.js';
import { button, choose, element, node, teamBadge, TEAM_COLORS } from './ra2_ui.js';

const FORMAT_LABELS = {
  duel: ['单挑', '1v1'], melee: ['混战排名', '3–8 人'], pairs: ['搭档混战', '3–4 支双人队'],
  team2: ['双人组队', '2v2'], team3: ['三人组队', '3v3'], team4: ['四人组队', '4v4'],
};
const RUNTIMES = { mastra: 'Mastra', codex: 'Codex' };
const EMPTY_SLOT = { country: '?', position: RA2_RANDOM_POSITION };
const picker = element('map-picker');
const rounds = element('rounds');
const launch = element('launch');
let server, defaults;
let users = [], roster = [], maps = [];
let selected = new Set(), mods = [], stages = [], picking = -1;
let scoring = {};
const manualStageMaps = new WeakSet();
const staged = () => series === 'stages';
const simpleScoring = () => series === 'league' && ['melee', 'pairs'].includes(format);
const pools = () => staged() ? stages : [{ maps, mods }];
const yrEnabled = () => pools().every(pool => pool.mods.includes('ww:yr'));
let format = 'duel', series = 'single';
let busy = false, automaticMap = true, locked = false, loggedIn = false;

const limits = () => ra2Limits(format, series);
const capacity = () => picking >= 0 ? stageSize(stages, picking, roster.length).capacity
  : ['melee', 'pairs'].includes(format) ? Math.max(limits().min, roster.length) : RA2_FORMATS[format].maxPlayers;
const mapById = id => server?.maps.find(map => map.id === id);
const toRules = () => ({
  format, series, rounds: Number(rounds.value), maps: staged() ? stages[0].maps : maps,
  ...(staged() ? { stages } : { mods }),
  ...(simpleScoring() && scoring[format]?.placementPoints && { placementPoints: scoring[format].placementPoints }),
  slots: roster.map(({ country, position }) => ({ country, position })),
});

/** 只有默认地图会自动适配新赛制，手选地图始终保留并指出不兼容项。 */
function fitMap(size, enabled) {
  const choices = server.maps.filter(m => m.players >= size && !m.requiredMods?.some(id => !enabled.includes(id)));
  const preferred = choices.find(m => defaults.maps.includes(m.id));
  const best = preferred ?? choices.find(m => m.players === size) ?? choices[0];
  return best ? [best.id] : [];
}

function validate() {
  if (!loggedIn) return '请先登录并选择 AI 选手。';
  if (!server?.available) return server?.message || '正在检测对战服务…';
  if (staged() && stages.some(s => !s.name)) return '请填写阶段名称。';
  if (pools().some(s => !s.maps.length)) return '请为每个阶段选择至少一张地图。';
  const issue = ra2RosterError(toRules(), roster.length);
  if (issue) return issue;
  for (const [i, pool] of pools().entries()) {
    const label = staged() ? '阶段 ' + (i + 1) + ' · ' : '';
    const size = staged() ? stageSize(stages, i, roster.length).capacity : capacity();
    if (pool.mods.some(id => !server.mods?.some(m => m.id === id))) return label + '所选 MOD 不可用。';
    for (const id of pool.maps) {
      const map = mapById(id);
      if (!(map?.players >= size)) return label + '请更换地图 ' + id + '，单局需要 ' + size + ' 个出生位。';
      const missing = map.requiredMods?.filter(m => !pool.mods.includes(m));
      if (missing?.length) return label + map.title + ' 需要开启 ' + missing.join('、');
    }
  }
  if (!yrEnabled() && roster.some(s => s.country === 'yuricountry')) return '指定尤里需要所有阶段启用尤里的复仇。';
  if (!locked && roster.some(seat => !users.some(user => user.id === seat.id && user.models[seat.runtime]))) {
    return users.length ? '请为每个席位选择选手和模型后端。' : '还没有可用的 AI 用户，请检查模型连接。';
  }
  const positions = roster.map(s => s.position).filter(p => p !== RA2_RANDOM_POSITION);
  if (new Set(positions).size !== positions.length) return '指定的出生位重复，请选择不同位置或随机。';
  if (positions.some(p => pools().some(pool => pool.maps.some(id => p >= mapById(id).players)))) return '指定的出生位在部分地图中不存在。';
  if (locked && !element('seed').validity.valid) return '赛程种子应为 0 到 4294967295 的整数。';
  return '';
}

function updateAction() {
  const issue = validate();
  const count = ra2RosterError(toRules(), roster.length) ? 0 : ra2GameCount(toRules(), roster.length);
  element('estimate').textContent = count ? (staged() ? '正式赛至多 ' : '正式赛共 ') + count + ' 局' : '等待完善报名';
  element('issue').textContent = issue || (locked ? '沿用已交卷代码，无需重新调用模型。' : '全员交卷后自动开赛。');
  element('issue').classList.toggle('bad', loggedIn && Boolean(issue));
  launch.disabled = busy || Boolean(issue);
  launch.hidden = !loggedIn;
  element('login').hidden = loggedIn;
  launch.textContent = busy ? '正在提交…' : locked ? '确认重赛' : '开始比赛';
}

/** 新增席位优先选择尚未使用的账号，重复使用必须由发起者显式选择。 */
function addSeat() {
  const user = users.find(u => !roster.some(s => s.id === u.id));
  roster.push({ ...EMPTY_SLOT, id: user?.id, runtime: user?.runtime });
}

function select(label, options, value, change) {
  const control = node('select');
  control.setAttribute('aria-label', label);
  for (const [key, text] of options) control.add(new Option(text, key));
  control.value = String(value ?? '');
  control.title = control.selectedOptions[0]?.text ?? label;
  control.onchange = () => {
    control.title = control.selectedOptions[0]?.text ?? label;
    change(control.value);
  };
  return control;
}

function seatRow(seat, index) {
  const size = staged() ? stages[0].teamSize : RA2_FORMATS[format].teamSize;
  const row = node('li', 'seat');
  const user = users.find(u => u.id === seat.id);
  const label = '第 ' + (index + 1) + ' 席';
  const identities = locked ? [[seat.id, seat.name]] : [['', '选择选手'], ...users.map(u => [u.id, u.name])];
  const identity = select(label + '选手', identities, seat.id, id => {
    seat.id = Number(id) || undefined;
    seat.runtime = users.find(u => u.id === seat.id)?.runtime;
    render();
  });
  const models = locked ? [[seat.runtime, seat.model]] : Object.entries(user?.models ?? {}).map(([id, model]) => [id, RUNTIMES[id] + ' · ' + model]);
  const model = select(label + '后端与模型', models.length ? models : [['', '选择后端']], seat.runtime, id => {
    seat.runtime = id;
    updateAction();
  });
  identity.disabled = locked || !users.length;
  model.disabled = locked || !models.length;
  const country = select(label + '国家或阵营', Object.entries(RA2_COUNTRIES).filter(([id]) => id !== 'yuricountry' || yrEnabled() || id === seat.country), seat.country, id => {
    seat.country = id;
    updateAction();
  });
  const max = Math.min(...pools().flatMap(s => s.maps.map(id => mapById(id)?.players || 0)), RA2_MAX_SEATS);
  const positions = [[RA2_RANDOM_POSITION, '随机位'], ...Array.from({ length: max }, (_, i) => [i, (i + 1) + ' 号位'])];
  if (seat.position >= max) positions.push([seat.position, (seat.position + 1) + ' 号位不可用']);
  const position = select(label + '出生位', positions, seat.position, value => {
    seat.position = Number(value);
    updateAction();
  });
  const tools = node('div', 'seat-tools');
  if (!locked) {
    function edit(text, name, disabled, action) {
      const control = button(text, () => { action(); render(); }, '');
      control.setAttribute('aria-label', name + label);
      control.title = name;
      control.disabled = disabled;
      tools.append(control);
    }
    const swap = i => { [roster[i], roster[index]] = [roster[index], roster[i]]; };
    edit('↑', '上移', !index, () => swap(index - 1));
    edit('↓', '下移', index === roster.length - 1, () => swap(index + 1));
    edit('×', '移除', roster.length <= limits().min, () => roster.splice(index, 1));
  }
  row.append(teamBadge(index, size), identity, model, country, position, tools);
  return row;
}

function render() {
  const group = RA2_FORMATS[format];
  const { min, max, minRounds, maxRounds } = limits();
  choose(element('formats'), format);
  choose(element('series'), series);
  element('round-label').hidden = series !== 'league';
  element('ranking-start').hidden = staged();
  const chosen = Math.min(maxRounds, Math.max(minRounds, Number(rounds.value)));
  rounds.replaceChildren(...Array.from({ length: maxRounds - minRounds + 1 }, (_, i) => new Option(i + minRounds + ' 轮', i + minRounds)));
  rounds.value = String(chosen);
  element('capacity').textContent = (format === 'pairs' ? '6 或 8' : min === max ? min : min + '–' + max) + ' 席报名';
  const multi = format === 'melee' || format === 'pairs';
  const detail = series === 'single' ? '所有选手同场对战。' : series === 'league'
    ? multi ? '每轮全员同场，按各轮累计积分排名。' : '每轮各队两两交手，按累计积分排名。'
    : multi ? '每轮排名前半数的队伍晋级，直到决出冠军。' : '单败淘汰，按报名顺序配对，首轮允许轮空。';
  element('format-hint').textContent = (group.teamSize > 1 ? '连续 ' + group.teamSize + ' 席为一队。' : '') + detail;
  element('simple-format').hidden = element('simple-maps').hidden = staged();
  element('stage-editor').hidden = !staged();
  element('simple-points').replaceChildren(...(simpleScoring()
    ? [placementEditor(scoring[format] ??= {}, roster.length / group.teamSize, render, updateAction)] : []));
  if (staged()) {
    element('format-hint').textContent = '赛前编程一次，所有阶段使用同一份交卷。每阶段可单独设置赛制、地图、MOD 和晋级人数。';
    editStages(element('stage-editor'), stages, roster.length, server, openMaps, render, updateAction, (s, size) => {
      if (automaticMap && server?.available && !manualStageMaps.has(s) && size <= RA2_MAX_SEATS &&
        (!s.maps.length || s.maps.some(id => mapById(id)?.players < size))) s.maps = fitMap(size, s.mods);
    });
  } else {
    element('stage-editor').replaceChildren();
    element('mods').replaceChildren(modPicker(server?.mods, mods, next => { mods = next; render(); }));
    if (automaticMap && server?.available) maps = fitMap(capacity(), mods);
  }
  element('maps').replaceChildren(...maps.map(id => {
    const map = mapById(id);
    const item = node('span', 'chip', map ? map.title + ' · ' + map.players + ' 人' : id);
    item.title = id;
    if (server?.available && !(map?.players >= capacity())) item.classList.add('bad');
    return item;
  }));
  element('map-hint').textContent = !server?.available ? '服务在线后可选择地图。' : !maps.length ? '尚未选择地图。'
    : maps.length === 1 ? '固定使用这张地图，可多选组成随机地图池。' : '每局从选中的 ' + maps.length + ' 张地图中随机抽取一张。';
  element('map-open').disabled = !server?.available;
  element('add').hidden = locked || (min === max && roster.length <= max);
  element('add').disabled = roster.length >= max || !loggedIn || !users.length;
  element('seat-count').textContent = roster.length + ' / ' + max;
  element('seats').replaceChildren(...roster.map(seatRow));
  element('fee').textContent = locked ? '选手和提交已锁定，可调整赛制、地图、国家与出生位。'
    : '每席独立调用模型并使用对应额度，同一 AI 报名多席也会分别调用。';
  element('seed-line').hidden = !locked;
  updateAction();
}

function showMapCount() {
  const valid = [...selected].every(id => mapById(id)?.players >= capacity());
  const required = new Set([...selected].flatMap(id => mapById(id)?.requiredMods ?? []));
  const missing = [...required].filter(id => !(stages[picking]?.mods ?? mods).includes(id));
  element('map-count').textContent = !valid ? '请移除不可用的地图' : '已选 ' + selected.size + ' 张' +
    (selected.size > 1 ? ' · 随机抽取' : '') + (missing.length ? ' · 同时启用 ' + missing.join('、') : '');
  element('map-apply').disabled = !selected.size || !valid;
}

function showMaps() {
  const term = element('map-query').value.trim().toLowerCase();
  const list = element('map-list');
  list.replaceChildren();
  const entries = server.maps.filter(m => (m.title + m.id).toLowerCase().includes(term))
    .sort((a, b) => Number(b.players >= capacity()) - Number(a.players >= capacity()) || a.players - b.players || a.title.localeCompare(b.title, 'zh-CN'));
  for (const map of entries) {
    const label = node('label');
    const input = node('input');
    input.type = 'checkbox';
    input.checked = selected.has(map.id);
    input.disabled = !input.checked && map.players < capacity();
    input.onchange = () => {
      if (input.checked) selected.add(map.id);
      else selected.delete(map.id);
      input.disabled = map.players < capacity();
      showMapCount();
    };
    const title = node('span', '', map.title);
    title.append(node('small', '', map.players + ' 人 · ' + map.id + (map.requiredMods?.length ? ' · 需 ' + map.requiredMods.join('、') : '')));
    label.append(input, title);
    list.append(label);
  }
  if (!entries.length) list.append(node('p', 'hint', '未找到匹配的地图。'));
  showMapCount();
}

/** 登录状态改变时清空旧选手列表。重新探活不重置正在编辑的表单。 */
export function setOptions(options, login) {
  loggedIn = login;
  server = options?.server;
  defaults = options?.defaults;
  users = options?.aiUsers ?? [];
  render();
}

export function editSetup(match, rules, useSubmissions = false) {
  locked = useSubmissions;
  const settings = rules ?? defaults ?? { format: 'duel', series: 'single', rounds: 1, maps: [] };
  format = settings.format;
  series = settings.series;
  rounds.replaceChildren(new Option('', settings.rounds));
  maps = [...settings.maps];
  picking = -1;
  mods = settings.mods?.slice() ?? [];
  stages = structuredClone(settings.stages ?? []);
  scoring = settings.placementPoints ? { [format]: { placementPoints: settings.placementPoints.slice() } } : {};
  automaticMap = !match;
  roster = match ? match.players.map((p, index) => {
    const user = users.find(u => u.id === p.id);
    return { ...p, ...settings.slots[index], id: locked || user ? p.id : undefined,
      runtime: locked || user?.models[p.runtime] ? p.runtime : user?.runtime };
  }) : [];
  while (roster.length < limits().min) addSeat();
  element('setup-title').textContent = locked ? '用已交卷的 Bot 重赛' : '创建比赛';
  element('back').hidden = !match;
  element('seed').value = '';
  render();
}

export function setupRequest() {
  if (validate() || busy) return null;
  if (locked) {
    const seed = element('seed').value;
    return { rematch: true, body: { rules: toRules(), ...(seed && { seed: Number(seed) }) } };
  }
  return { rematch: false, body: { rules: toRules(), autoPlay: true, seats: roster.map(({ id, runtime }) => ({ aiUserId: id, runtime })) } };
}

export function submitting(value) {
  busy = value;
  updateAction();
}

for (const [key, [title, description]] of Object.entries(FORMAT_LABELS)) {
  const group = RA2_FORMATS[key];
  const item = button('', () => {
    format = key;
    if (!locked) {
      while (roster.length < limits().min) addSeat();
      while (roster.length > limits().max && !roster.at(-1).id) roster.pop();
    }
    render();
  }, '');
  item.dataset.value = key;
  const formation = node('span', 'formation' + (key === 'pairs' || key === 'melee' ? ' multi' : ''));
  formation.setAttribute('aria-hidden', 'true');
  const count = key === 'melee' ? 4 : group.maxPlayers / group.teamSize;
  for (let i = 0; i < count; i++) {
    const side = node('span');
    side.style.setProperty('--team', TEAM_COLORS[i]);
    for (let j = 0; j < group.teamSize; j++) side.append(node('i'));
    formation.append(side);
  }
  item.append(formation, node('span', '', title), node('small', '', description));
  element('formats').append(item);
}
/** 将当前阵容转为混战积分阶段，保留地图、搭档和手工填写的得分。 */
function rankingStage(teamSize, roundCount = 3) {
  const stage = { ...newStage(maps, mods, true), name: '混战排名积分赛', system: 'ranking', melee: true,
    teamSize, rounds: roundCount };
  if (scoring[format]?.placementPoints) stage.placementPoints = scoring[format].placementPoints.slice();
  return stage;
}

for (const [key, name] of Object.entries(RA2_SERIES)) {
  const item = button(name, () => {
    if (key === 'stages' && !stages.length) {
      const { teamSize } = RA2_FORMATS[format];
      const first = ['melee', 'pairs'].includes(format)
        ? rankingStage(teamSize, series === 'league' ? Number(rounds.value) : 3) : { ...newStage(maps, mods, true), teamSize };
      stages = [first, { ...newStage(maps, mods, false), teamSize }];
    }
    series = key;
    render();
  }, '');
  item.dataset.value = key;
  element('series').append(item);
}
rounds.onchange = updateAction;
element('ranking-start').onclick = () => {
  const teamSize = format === 'pairs' || format === 'team2' ? 2 : 1;
  if (!locked) while (roster.length < 3 * teamSize) addSeat();
  stages = [rankingStage(teamSize)];
  series = 'stages';
  render();
};
element('seed').oninput = updateAction;
element('add').onclick = () => { addSeat(); render(); };
element('map-open').onclick = () => openMaps(-1);
function openMaps(index) {
  picking = index;
  selected = new Set((stages[index]?.maps ?? maps).filter(id => mapById(id)));
  element('map-query').value = '';
  showMaps();
  picker.showModal();
  element('map-query').focus();
}
picker.onclose = () => { picking = -1; };
element('map-query').oninput = showMaps;
element('select-all').onclick = () => {
  selected = new Set(server.maps.filter(m => m.players >= capacity()).map(m => m.id));
  showMaps();
};
element('clear').onclick = () => { selected.clear(); showMaps(); };
element('map-apply').onclick = () => {
  const pool = stages[picking];
  const required = [...selected].flatMap(id => mapById(id)?.requiredMods ?? []);
  if (pool) {
    manualStageMaps.add(pool);
    pool.maps = [...selected];
    pool.mods = [...new Set([...pool.mods, ...required])];
  } else {
    automaticMap = false;
    maps = [...selected];
    mods = [...new Set([...mods, ...required])];
  }
  picking = -1;
  picker.close();
  render();
};
