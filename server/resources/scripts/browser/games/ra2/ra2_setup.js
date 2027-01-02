import { playerAvatar } from '../../shared/player_card.js';
import { defaultTournament } from './ra2_default.js';
import { competitionPreferences } from '../../shared/competition_preferences.js';
import { executionControls } from '../../shared/competition_execution.js';
import { roundMaps, seriesEditor } from './ra2_round_editor.js';
import { editStages, modName, modPicker, newStage, placementEditor, stageSize } from './ra2_stage_editor.js';
import { RA2_COUNTRIES, RA2_MAX_SEATS, RA2_RANDOM_POSITION } from '../../../common/games/ra2/ra2_protocol.js';
import { RA2_FORMATS, RA2_SERIES, ra2GameCount, ra2Limits, ra2RosterError } from '../../../common/games/ra2/ra2_tournament.js';
import { button, choose, element, node, teamBadge, TEAM_COLORS } from './ra2_ui.js';
import { mapName, matchFields, modeChoices, partnerEditor, programEditor } from './ra2_rule_editor.js';
import { packMaps, ra2AllowsMode, ra2ModeError, ra2PoolMode } from '../../../common/games/ra2/ra2_modes.js';
import { RA2_LIMITS, DEFAULT_OPENING } from '../../../common/games/ra2/ra2_rules.js';

const DEFAULT_MODS = ['ap:connector', 'ww:yr'];
const FORMAT_LABELS = {
  duel: ['单挑', '1v1'], melee: ['混战排名', '3–8 人'], pairs: ['搭档混战', '3–4 支双人队'],
  team2: ['双人组队', '2v2'], team3: ['三人组队', '3v3'], team4: ['四人组队', '4v4'],
};
const RUNTIMES = { mastra: 'Mastra', codex: 'Codex' };
const EMPTY_SLOT = { country: '?', position: RA2_RANDOM_POSITION };
const picker = element('map-picker');
const rounds = element('rounds');
const launch = element('launch');
export const execution = executionControls(updateAction);
let server, defaults;
let users = [], roster = [], maps = [];
let selected = new Set(), mods = [], stages = [], picking = -1;
let scoring = {};
let simple = {}, team = {}, defaultTicks = 60000;
const modePicker = element('map-mode');
const staged = () => series === 'stages';
const simpleScoring = () => series === 'league' && ['melee', 'pairs'].includes(format);
const pools = () => staged() ? stages : [{ ...simple, maps, mods }];
const yrEnabled = () => pools().every(pool => pool.mods.includes('ww:yr'));
let format = 'duel', series = 'single';
let busy = false, automaticMap = true, locked = false, loggedIn = false;

const limits = () => ra2Limits(format, series);
const capacity = () => picking >= 0 ? stageSize(stages, picking, roster.length).capacity
  : ['melee', 'pairs'].includes(format) ? Math.max(limits().min, roster.length) : RA2_FORMATS[format].maxPlayers;
let mapIndex = new Map();
const mapById = id => mapIndex.get(id);
const pickerMaps = () => packMaps(server.maps, stages[picking]?.mods ?? mods);
function matchesPool(id, size, mode, enabled) {
  const map = mapById(id);
  return map?.players >= size && ra2AllowsMode(map, mode) && (!map.sourcePack || enabled.includes(map.sourcePack));
}
function toRules() {
  const slots = roster.map(({ country, position }) => ({ country, position }));
  const points = simpleScoring() && scoring[format]?.placementPoints ? { placementPoints: scoring[format].placementPoints } : {};
  if (staged()) return { format, series, rounds: 1, maps: stages[0].maps, stages, slots };
  const { teamSize } = RA2_FORMATS[format];
  // 非连续队伍和个人计分沿用同一套阶段签表，避免简易表单与多阶段的积分算法分叉。
  if (series === 'cup' || teamSize > 1 && (team.partners || team.partnerMode && team.partnerMode !== 'fixed')) {
    const melee = ['pairs', 'melee'].includes(format);
    const system = series === 'cup' ? 'single' : melee ? 'ranking' : 'league';
    return { format, series: 'stages', maps, rounds: 1, slots, stages: [{
      ...simple, ...team, ...points, teamSize, maps, mods, melee, system, name: RA2_SERIES[series],
      rounds: Number(rounds.value), groups: 1, advance: 0,
    }] };
  }
  return { format, series, rounds: Number(rounds.value), maps, mods, slots, ...simple, ...points };
}

/** 在已选地图都不符合当前玩法或人数时，优先采用可用的默认地图。 */
function fitMap(size, enabled, mode) {
  const choices = packMaps(server.maps, enabled).filter(m => m.players >= size && ra2AllowsMode(m, mode) && !m.requiredMods?.some(id => !enabled.includes(id)));
  const preferred = choices.find(m => defaults.maps.includes(m.id));
  const best = preferred ?? choices.find(m => m.players === size) ?? choices[0];
  return best ? [best.id] : [];
}

/** 切换地图包后，当前模式完全无图时优先回到作战。 */
function fitMode(pool, ids, enabled, size) {
  const mode = pool.gameMode ?? ra2PoolMode({ maps: ids }, server.maps) ?? 'standard';
  const candidates = packMaps(server.maps, enabled).filter(map => map.players >= size);
  if (!candidates.length || candidates.some(map => ra2AllowsMode(map, mode))) return mode;
  return candidates.some(map => ra2AllowsMode(map, 'standard')) ? 'standard' : candidates[0].modes[0];
}

function validate() {
  if (!loggedIn) return '请先登录并选择 AI 选手。';
  if (!server?.available) return server?.message || '正在检测对战服务…';
  if (staged() && stages.some(s => !s.name)) return '请填写阶段名称。';
  if (execution.issue) return execution.issue;
  if (element('setup').querySelector('input[type=number]:invalid:not(:disabled)')) return '请按输入框标明的范围填写整数。';
  if (pools().some(s => !s.maps.length)) return '请为每个阶段选择至少一张地图。';
  const issue = ra2RosterError(toRules(), roster.length);
  if (issue) return issue;
  for (const [i, pool] of pools().entries()) {
    const label = staged() ? '阶段 ' + (i + 1) + ' · ' : '';
    const size = staged() ? stageSize(stages, i, roster.length).capacity : capacity();
    const modeIssue = ra2ModeError(pool, server.maps);
    if (modeIssue) return label + modeIssue;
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
  element('issue').textContent = issue || (locked ? '沿用已交卷代码，无需重新调用模型。' : execution.autoPlay ? '全员交卷后自动开赛。' : '全员交卷后等待你确认开赛。');
  element('issue').classList.toggle('bad', loggedIn && Boolean(issue));
  launch.disabled = busy || Boolean(issue);
  launch.hidden = !loggedIn;
  element('login').hidden = loggedIn;
  launch.textContent = busy ? '正在提交…' : locked ? '确认重赛' : execution.autoPlay ? '开始比赛' : '开始编程';
}

/** 新增席位优先选择尚未使用的账号，重复使用必须由发起者显式选择。 */
function addSeat() {
  const user = users.find(u => !roster.some(s => s.id === u.id));
  roster.push({ ...EMPTY_SLOT, id: user?.id, runtime: user?.runtime });
}

/** 按完整队伍调整第一阶段报名人数。缩减已选择的席位时由发起者确认。 */
function resizeRoster(count) {
  if (roster.slice(count).some(p => p.id) && !confirm('缩减队数会移除末尾 ' + (roster.length - count) + ' 个报名席位，是否继续？')) return;
  while (roster.length < count) addSeat();
  roster.length = count;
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
  const plan = staged() ? stages[0] : team;
  const random = ['round', 'game'].includes(plan.partnerMode);
  const entry = node('div', 'pc-field');
  const profile = locked ? seat : user && { ...user, get runtime() { return seat.runtime; } };
  if (profile) entry.append(playerAvatar(profile, 'ra2'));
  entry.append(identity);
  row.append(teamBadge(plan.partners?.indexOf(index) ?? index, random ? 1 : size), entry, model, country, position, tools);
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
  element('capacity').textContent = (!staged() && format === 'pairs' ? '6 或 8' : min === max ? min : min + '–' + max) + ' 席报名';
  const multi = format === 'melee' || format === 'pairs';
  const detail = series === 'single' ? '所有选手同场对战。' : series === 'league'
    ? multi ? '每轮全员同场，按各轮累计积分排名。' : '每轮各队两两交手，按累计积分排名。'
    : multi ? '每轮排名前半数的队伍晋级，直到决出冠军。' : '单败淘汰只在首轮抽签，后续按签表晋级。';
  element('format-hint').textContent = detail;
  element('simple-format').hidden = element('simple-maps').hidden = staged();
  element('stage-editor').hidden = !staged();
  element('simple-points').replaceChildren(...(simpleScoring()
    ? [placementEditor(scoring[format] ??= {}, roster.length / group.teamSize, render, updateAction)] : []));
  const names = roster.map(p => p.name ?? users.find(user => user.id === p.id)?.name);
  element('simple-rules').replaceChildren();
  if (staged()) {
    element('format-hint').textContent = '每阶段单独设置赛制、编程、队友、判定和地图池。同一阶段只使用一种游戏模式。';
    editStages(element('stage-editor'), stages, roster.length, server, openMaps, render, updateAction, (s, size) => {
      if (!server?.available) return;
      s.gameMode = fitMode(s, s.maps, s.mods, size);
      if (size > RA2_MAX_SEATS) return;
      s.maps = s.maps.filter(id => matchesPool(id, size, s.gameMode, s.mods));
      if (!s.maps.length) s.maps = fitMap(size, s.mods, s.gameMode);
    }, names, locked, defaultTicks, resizeRoster);
  } else {
    element('stage-editor').replaceChildren();
    element('mods').replaceChildren(modPicker(server?.mods, mods, next => { mods = next; render(); }, server?.maps));
    if (server?.available) {
      simple.gameMode = fitMode(simple, maps, mods, capacity());
      maps = maps.filter(id => matchesPool(id, capacity(), simple.gameMode, mods));
      if (automaticMap || !maps.length) maps = fitMap(capacity(), mods, simple.gameMode);
    }
    team.teamSize = group.teamSize;
    if (series === 'single') {
      delete simple.intermission;
      delete simple.mapPlan;
      delete simple.balancedMaps;
    }
    const system = series === 'cup' ? 'single' : 'league';
    const stage = { system, maps, teamSize: group.teamSize, melee: multi, rounds: chosen, advance: 0 };
    element('simple-rules').append(partnerEditor(team, roster.length, 0, render, names),
      matchFields(simple, updateAction, { items: modeChoices(packMaps(server?.maps, mods), capacity(), simple.gameMode ?? 'standard'),
        change: value => { simple.gameMode = value; maps = []; render(); } }, defaultTicks),
      seriesEditor(simple, system, 0, render, updateAction),
      ...(series !== 'single' ? [roundMaps(simple, stage, roster.length, server?.maps, updateAction)] : []),
      programEditor(simple, 0, render, updateAction, locked, series !== 'single'));
  }
  element('maps').replaceChildren(...maps.map(id => {
    const map = mapById(id);
    const item = node('span', 'chip', map ? mapName(map) + ' · ' + map.players + ' 人' : id);
    item.title = id;
    if (server?.available && !(map?.players >= capacity())) item.classList.add('bad');
    return item;
  }));
  element('map-hint').textContent = !server?.available ? '服务在线后可选择地图。' : !maps.length ? '尚未选择地图。'
    : maps.length === 1 ? '固定使用这张地图，可多选组成随机地图池。' : '每' + (series === 'cup' ? '场' : '轮') + '从选中的 ' + maps.length + ' 张地图中指定或随机抽取一张。';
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

const PAGE_SIZE = 100;
const collator = new Intl.Collator('zh-CN');
function showMapCount() {
  const valid = [...selected].every(id => matchesPool(id, capacity(), modePicker.value, stages[picking]?.mods ?? mods));
  const overflow = selected.size > RA2_LIMITS.maps;
  const required = new Set([...selected].flatMap(id => mapById(id)?.requiredMods ?? []));
  const missing = [...required].filter(id => !(stages[picking]?.mods ?? mods).includes(id));
  element('map-count').textContent = overflow ? '每阶段最多选择 ' + RA2_LIMITS.maps + ' 张，请减少选择' : !valid ? '请移除不可用的地图' : '已选 ' + selected.size + ' 张' +
    (selected.size > 1 ? ' · 随机抽取' : '') + (missing.length ? ' · 同时启用 ' + missing.join('、') : '');
  element('map-apply').disabled = !selected.size || !valid || overflow;
}

function availableMaps() {
  const term = element('map-query').value.trim().toLowerCase();
  const size = capacity();
  return pickerMaps().filter(m => m.players >= size && ra2AllowsMode(m, modePicker.value)
    && (mapName(m) + m.id).toLowerCase().includes(term));
}

function showMaps() {
  const entries = availableMaps().sort((a, b) => a.players - b.players || collator.compare(a.title, b.title));
  renderPage(entries, 0);
}

function renderPage(entries, offset) {
  const list = element('map-list');
  list.replaceChildren();
  list.scrollTop = 0;
  const paged = entries.length > PAGE_SIZE;
  const pageEntries = entries.slice(offset, offset + PAGE_SIZE);
  element('select-all').textContent = paged ? '全选本页' : '全选可用';
  element('map-title').textContent = '选择地图 · 至少 ' + capacity() + ' 人 · ' + entries.length + ' 张';
  if (paged) {
    const pager = node('div', 'map-pages');
    const prev = button('上一页', () => renderPage(entries, offset - PAGE_SIZE));
    const next = button('下一页', () => renderPage(entries, offset + PAGE_SIZE));
    prev.disabled = offset === 0;
    next.disabled = offset + PAGE_SIZE >= entries.length;
    pager.append(prev, node('span', '', (1 + offset / PAGE_SIZE) + ' / ' + Math.ceil(entries.length / PAGE_SIZE)), next);
    list.append(pager);
  }
  for (const map of pageEntries) {
    const label = node('label');
    const input = node('input');
    input.type = 'checkbox';
    input.value = map.id;
    input.checked = selected.has(map.id);
    input.onchange = () => {
      if (input.checked) selected.add(map.id);
      else selected.delete(map.id);
      showMapCount();
    };
    const title = node('span', '', mapName(map));
    const code = map.id.startsWith('map:') ? map.id.slice(0, 16) : map.id;
    title.append(node('small', '', [map.players + ' 人', map.sourcePack && modName(map.sourcePack), code,
      map.requiredMods?.length && '需 ' + map.requiredMods.join('、')].filter(Boolean).join(' · ')));
    label.append(input, title);
    list.append(label);
  }
  if (!entries.length) list.append(node('p', 'hint', '未找到匹配的地图。'));
  showMapCount();
}

// 离线编辑或重新检测时，等首份可用清单到达后再恢复一次，保留手动取消的选择。
let pendingPacks = false, restoreDefault = false;
function restoreMapPacks() {
  if (!pendingPacks || !server?.available) return;
  pendingPacks = false;
  // 旧比赛只保存地图编号，重赛时从已选地图恢复来源。
  function restorePacks(ids, enabled) {
    const packs = ids.map(id => mapById(id)?.sourcePack).filter(Boolean);
    if (restoreDefault) {
      if (server.maps.some(map => map.sourcePack === 'ww:official-maps')) packs.push('ww:official-maps');
      for (const id of DEFAULT_MODS) if (server.mods?.some(mod => mod.id === id)) packs.push(id);
    }
    return [...new Set([...enabled, ...packs])];
  }
  mods = restorePacks(maps, mods);
  for (const stage of stages) stage.mods = restorePacks(stage.maps, stage.mods);
}

/** 登录状态改变时清空旧选手列表。重新探活不重置正在编辑的表单。 */
export function setOptions(options, login) {
  loggedIn = login;
  server = options?.server;
  execution.service(server);
  mapIndex = new Map(server?.maps?.map(map => [map.id, map]));
  restoreMapPacks();
  defaults = options?.defaults;
  defaultTicks = options?.maxTurns ?? defaultTicks;
  users = options?.aiUsers ?? [];
  render();
}

// 保留简易表单原貌，避免报名时转换为多阶段赛后丢失用户选择。
export const preferences = competitionPreferences('ra2', () => !locked && server?.available && ({
  format, series, rounds: Number(rounds.value), maps, mods, stages, simple, team, scoring, automaticMap,
  players: roster.map(({ id, runtime, country, position }) => ({ id, runtime, country, position })),
  ...execution.settings(),
}));

export function editSetup(match, rules, useSubmissions = false) {
  locked = useSubmissions;
  if (!match && !rules && defaults && preferences.restore(saved => fillSetup(null, saved, true))) return;
  fillSetup(match, rules ?? defaultTournament(server));
}

function fillSetup(match, settings, saved = false) {
  execution.reset(settings, locked);
  format = settings.format;
  series = settings.series;
  rounds.replaceChildren(new Option('', settings.rounds));
  maps = [...settings.maps];
  picking = -1;
  mods = settings.mods?.slice() ?? [];
  stages = structuredClone(settings.stages ?? []);
  pendingPacks = !saved;
  restoreDefault = !match && !saved;
  restoreMapPacks();
  simple = saved ? settings.simple : { drawRules: true, roundRules: true, mapPlan: settings.mapPlan?.slice(), balancedMaps: settings.balancedMaps,
    bestOf: settings.bestOf, gameMode: settings.gameMode, maxTicks: settings.maxTicks, timeoutRule: settings.timeoutRule ?? 'draw',
    opening: structuredClone(settings.opening ?? DEFAULT_OPENING), intermission: structuredClone(settings.intermission) };
  team = saved ? settings.team : {};
  scoring = saved ? settings.scoring : settings.placementPoints ? { [format]: { placementPoints: settings.placementPoints.slice() } } : {};
  automaticMap = saved ? settings.automaticMap : !match;
  const players = saved ? settings.players : match?.players ?? settings.slots?.map(() => ({})) ?? [];
  roster = players.map((p, index) => {
    const user = users.find(u => u.id === p.id);
    return { ...p, ...settings.slots?.[index], id: locked || user ? p.id : undefined,
      runtime: locked || user?.models[p.runtime] ? p.runtime : user?.runtime };
  });
  while (roster.length < limits().min) addSeat();
  element('setup-title').textContent = locked ? '用已交卷的 Bot 重赛' : '创建比赛';
  element('back').hidden = !match;
  element('seed').value = '';
  render();
}

export function setupRequest() {
  if (validate() || busy) return null;
  const rules = { ...toRules(), ...execution.rules() };
  if (locked) {
    const seed = element('seed').value;
    return { rematch: true, body: { rules, ...(seed && { seed: Number(seed) }) } };
  }
  return { rematch: false, body: { rules, autoPlay: execution.autoPlay, seats: roster.map(({ id, runtime }) => ({ aiUserId: id, runtime })) } };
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
  const stage = { ...newStage(maps, mods, true), ...structuredClone(simple), ...structuredClone(team), name: '混战排名积分赛', system: 'ranking', melee: true,
    teamSize, rounds: roundCount };
  if (scoring[format]?.placementPoints) stage.placementPoints = scoring[format].placementPoints.slice();
  return stage;
}

for (const [key, name] of Object.entries(RA2_SERIES)) {
  const item = button(name, () => {
    if (key === 'stages' && !stages.length) {
      const { teamSize } = RA2_FORMATS[format];
      const first = ['melee', 'pairs'].includes(format)
        ? rankingStage(teamSize, series === 'league' ? Number(rounds.value) : 3)
        : { ...newStage(maps, mods, true), ...structuredClone(simple), ...structuredClone(team), teamSize };
      stages = [first, { ...newStage(maps, mods, false), teamSize }];
    }
    series = key;
    render();
  }, '');
  item.dataset.value = key;
  element('series').append(item);
}
rounds.onchange = render;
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
  const current = stages[index]?.gameMode ?? simple.gameMode ?? 'standard';
  modePicker.replaceChildren(...modeChoices(pickerMaps(), capacity(), current).map(([id, name]) => new Option(name, id)));
  modePicker.value = current;
  selected = new Set((stages[index]?.maps ?? maps).filter(id => matchesPool(id, capacity(), current, stages[index]?.mods ?? mods)));
  element('map-query').value = '';
  showMaps();
  picker.showModal();
  element('map-query').focus();
}
picker.onclose = () => { picking = -1; };
element('map-query').oninput = showMaps;
modePicker.onchange = () => {
  selected = new Set([...selected].filter(id => ra2AllowsMode(mapById(id), modePicker.value)));
  showMaps();
};
element('select-all').onclick = () => {
  for (const input of element('map-list').querySelectorAll('input')) {
    input.checked = true;
    selected.add(input.value);
  }
  showMapCount();
};
element('clear').onclick = () => { selected.clear(); showMaps(); };
element('map-apply').onclick = () => {
  const pool = stages[picking];
  (pool ?? simple).gameMode = modePicker.value;
  const required = [...selected].flatMap(id => mapById(id)?.requiredMods ?? []);
  if (pool) {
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
  preferences.save();
};
