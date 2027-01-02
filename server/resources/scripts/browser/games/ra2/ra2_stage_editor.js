import { packMaps } from '../../../common/games/ra2/ra2_modes.js';
import { powerOfTwo } from '../../../common/games/shared/tournament_draw.js';
import { roundMaps, seriesEditor, swissEditor } from './ra2_round_editor.js';
import { individualScore, rankingGames, swissOptions } from '../../../common/games/shared/tournament_rounds.js';
import { button, node } from './ra2_ui.js';
import { MAX_PLACEMENT_POINTS, placementScale, placementError } from '../../../common/games/ra2/ra2_melee.js';
import { RA2_MAX_SEATS } from '../../../common/games/ra2/ra2_protocol.js';
import { STAGE_SYSTEMS, stageCapacity } from '../../../common/games/ra2/ra2_stages.js';
import { countField, mapName, matchFields, modeChoices, partnerEditor, programEditor } from './ra2_rule_editor.js';
import { RA2_LIMITS } from '../../../common/games/ra2/ra2_rules.js';
import { MAX_TOURNAMENT_PLAYERS } from '../../../common/match_protocol.js';

export const SYSTEMS = STAGE_SYSTEMS;
const ALWAYS = ['ww:mechanics', 'ww:ra2', 'lab:bots'];
const MOD_LABEL = {
  'ww:ra2': '原版内置地图', 'ww:yr': '尤里的复仇', 'ww:official-maps': '官方地图包', 'ww:expansion-maps': '扩展地图包',
  'ww:community-maps': '社区地图包', 'ap:connector': '比赛 Bot',
};
export const modName = id => MOD_LABEL[id] || id;

/** 地图来源按阶段选择，原版内置地图开关不改变基础规则依赖。 */
export function modPicker(inventory, selected, change, maps) {
  const holder = node('div', 'mod-picker');
  const counts = new Map();
  for (const map of maps ?? []) counts.set(map.sourcePack, (counts.get(map.sourcePack) ?? 0) + 1);
  holder.append(node('strong', '', maps ? '地图包与附加 MOD' : '附加 MOD'));
  const options = (inventory ?? []).filter(m => (!ALWAYS.includes(m.id) || counts.has(m.id)) && m.id !== 'ww:yr-mechanics');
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
    label.append(enabled, document.createTextNode(modName(id) + (counts.has(id) ? ' · ' + counts.get(id) + ' 张' : '')));
    holder.append(label);
  }
  return holder;
}

export function newStage(maps, mods, first) {
  return { drawRules: true, roundRules: true, name: first ? '积分赛' : '淘汰赛', system: first ? 'league' : 'single', teamSize: 1,
    rounds: 1, groups: 2, advance: 0, melee: false, maps: maps.slice(), mods: mods.slice() };
}

export function stageSize(stages, index, count) {
  const entrants = stages.slice(0, index).reduce((n, s) => s.advance || n, count);
  return { entrants, capacity: stageCapacity(stages[index], entrants) };
}

const range = (start, end) => Array.from({ length: end - start + 1 }, (_, i) => [start + i, start + i]);

/** 普通混战联赛与多阶段共用。未改分值时省略字段，沿用每领先一队得一分。 */
export function placementEditor(settings, count, render, validate) {
  const box = node('div', 'placement-editor');
  if (!Number.isInteger(count) || count < 3 || count > RA2_MAX_SEATS) {
    box.hidden = true;
    return box;
  }
  const header = node('div', 'row');
  const actions = node('div', 'links');
  actions.append(button('每领先一队得 1 分', () => { delete settings.placementPoints; render(); }),
    button('冠军加权', () => {
      settings.placementPoints = placementScale(count).map((n, i) => n + (i === 0 ? 7 : i === 1 ? 4 : i === 2 && n ? 2 : 0));
      render();
    }));
  header.append(node('strong', '', '名次积分'), actions);
  const fields = node('div', 'placement-fields');
  const values = settings.placementPoints
    ? Array.from({ length: count }, (_, i) => settings.placementPoints[i] ?? 0) : placementScale(count);
  if (settings.placementPoints) settings.placementPoints = values;
  const note = node('p', 'hint');
  function explain() {
    const issue = placementError(values, count);
    note.textContent = issue || '并列取所占名次中的最低分。总分相同依次比胜场、击杀。';
    note.classList.toggle('bad', Boolean(issue));
  }
  values.forEach((value, i) => {
    const label = node('label', '', '第 ' + (i + 1) + ' 名');
    const input = node('input');
    input.type = 'number';
    input.min = '0';
    input.max = String(MAX_PLACEMENT_POINTS);
    input.required = true;
    input.value = Number.isFinite(value) ? String(value) : '';
    input.oninput = () => {
      values[i] = input.valueAsNumber;
      settings.placementPoints = values;
      explain();
      validate();
    };
    label.append(input);
    fields.append(label);
  });
  explain();
  box.append(header, fields, note);
  return box;
}

/** 可均分的多场混战选项，瑞士轮需要至少两场才有按战绩重新匹配的空间。 */
function roomOptions(s, entrants) {
  const teams = entrants / s.teamSize;
  const sizes = range(3, Math.floor(RA2_MAX_SEATS / s.teamSize))
    .filter(([n]) => teams % n === 0 && n < teams && (s.system === 'ranking' || swissOptions(teams, n).length)).map(([n]) => [n, n + ' 队分场']);
  if (s.system === 'ranking' && entrants <= RA2_MAX_SEATS) sizes.unshift([0, '全部同场']);
  if (s.system === 'ranking') {
    for (const [n] of range(3, Math.min(teams - 1, Math.floor(RA2_MAX_SEATS / s.teamSize)))) {
      sizes.push([-n, '随机抽 ' + n + ' 队']);
    }
  }
  if (!sizes.length) sizes.push([0, '无法均分']);
  return sizes;
}

/** 编辑器以用户选定的顺序提交，任何阶段的地图和扩展均为独立快照。 */
export function editStages(host, stages, count, server, chooseMap, render, validate, fitMap, names, locked, ticks, resizeRoster) {
  host.replaceChildren(...stages.map((s, index) => {
    s.drawRules = true;
    if (!s.melee && ['single', 'double'].includes(s.system)) s.fixedBracket = true;
    else delete s.fixedBracket;
    s.roundRules = true;
    if (!index || s.system !== 'double') delete s.upperDivisor;
    if (!index || s.system !== 'single' || s.melee) delete s.opponentDivisor;
    const { entrants } = stageSize(stages, index, count);
    const inherited = stages.slice(0, index).find(p => p.partnerMode === 'fixed');
    if (inherited) {
      s.teamSize = inherited.teamSize;
      s.partnerMode = 'fixed';
      delete s.partners;
    } else if (s.teamSize > 1 && !locked) s.partnerMode ??= stages.length > 1 ? 'preset' : 'fixed';
    const split = s.melee && ['ranking', 'swiss'].includes(s.system);
    const rooms = split ? roomOptions(s, entrants) : [];
    function setRoom(n) {
      delete s.teamsPerGame;
      delete s.sampleTeams;
      if (n < 0) s.sampleTeams = -n;
      if (n > 0) s.teamsPerGame = n;
    }
    if (s.system !== 'ranking') delete s.gamesPerRound;
    if (!split) setRoom(0);
    else if (!rooms.some(([n]) => n === (s.sampleTeams ? -s.sampleTeams : s.teamsPerGame ?? 0))) setRoom(rooms[0][0]);
    const capacity = stageCapacity(s, entrants);
    fitMap(s, capacity);
    const knockout = ['single', 'double'].includes(s.system);
    const editable = s.melee && !knockout && capacity >= 3 * s.teamSize &&
      (s.system !== 'groups' || entrants >= 3 * s.groups * s.teamSize);
    if (!editable) delete s.placementPoints;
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
      select.value = String(key === 'registeredTeams' ? entrants / s.teamSize
        : key === 'teamsPerGame' && s.sampleTeams ? -s.sampleTeams : s[key] ?? 0);
      if (key === 'teamSize' && inherited) select.disabled = true;
      select.onchange = () => {
        const old = s[key];
        if (key === 'registeredTeams') resizeRoster(Number(select.value) * s.teamSize);
        else if (key === 'teamsPerGame') setRoom(Number(select.value));
        else s[key] = key === 'system' ? select.value : key === 'melee' ? select.value === 'true' : Number(select.value);
        if (['upperDivisor', 'opponentDivisor'].includes(key) && !s[key]) delete s[key];
        if (key === 'system') {
          if (['积分赛', '淘汰赛', SYSTEMS[old]].includes(s.name)) s.name = SYSTEMS[s.system];
          if (['single', 'double'].includes(s.system)) s.rounds = 1;
          if (old === 'swiss') s.advance = 0;
          if (s.system === 'swiss') s.melee = false;
          if (s.system !== 'ranking') s.rounds = Math.min(s.rounds, 12);
          if (s.system === 'ranking') {
            s.melee = true;
            s.rounds = Math.max(s.rounds, 3);
            s.teamSize = Math.min(s.teamSize, 2);
          }
          if (s.system === 'groups') s.groups = Math.max(2, s.groups);
        }
        if (key === 'melee' && s.melee) s.teamSize = Math.min(s.teamSize, 2);
        if (key === 'teamSize' && s.teamSize > 1) s.partnerMode ??= stages.length > 1 ? 'preset' : 'fixed';
        render();
      };
      label.append(select);
      fields.append(label);
    }
    field('system', '赛制', Object.entries(SYSTEMS));
    field('teamSize', '每队人数', range(1, s.melee ? Math.max(2, s.teamSize) : 4));
    if (!index && !locked && s.system === 'ranking') {
      const sizes = range(3, Math.floor(MAX_TOURNAMENT_PLAYERS / s.teamSize))
        .map(([n]) => [n, n + ' 队 · ' + (n * s.teamSize) + ' 人']);
      if (!sizes.some(([n]) => n === entrants / s.teamSize)) sizes.unshift([entrants / s.teamSize, '请选择队数']);
      field('registeredTeams', '参赛队伍数', sizes);
    }
    if (s.system !== 'ranking') field('melee', '形式', [[false, '两队对阵'], [true, '多队混战']]);
    const teamCount = entrants / s.teamSize;
    function drawChoice(key, title, fallback, options) {
      const values = [[0, fallback], ...options.map(n => [n, key === 'upperDivisor'
        ? '前 1/' + n + ' 进胜者组' : '前 1/' + n + ' 对后 1/' + n])];
      field(key, title, values);
      for (const option of fields.lastElementChild.querySelectorAll('option')) {
        if (!Number(option.value) || !(teamCount % Number(option.value))) continue;
        option.disabled = true;
        option.text += '（无法整分）';
      }
    }
    if (index && s.system === 'double') drawChoice('upperDivisor', '胜败组初始分配', '全部进入胜者组', [2, 3]);
    if (index && s.system === 'single' && !s.melee) drawChoice('opponentDivisor', '首轮对手限制', '自由抽签', [2, 4, 8]);
    if (split) field('teamsPerGame', '每场队伍', rooms);
    if (s.system === 'groups') field('groups', '小组数', range(2, 6));
    const plan = node('div');
    const refreshMaps = () => plan.replaceChildren(roundMaps(s, s, entrants, server?.maps, validate));
    if (s.system === 'ranking') {
      countField(fields, '轮数', s.rounds, 1, RA2_LIMITS.games, value => {
        s.rounds = value;
        refreshMaps();
        validate();
      });
      countField(fields, '每轮场数', rankingGames(s, entrants / s.teamSize), 1, RA2_LIMITS.games,
        value => { s.gamesPerRound = value; validate(); });
    } else if (!knockout && s.system !== 'swiss') field('rounds', '轮数', range(1, 12));
    const byTeam = s.teamSize > 1 && !individualScore(s);
    if (s.system === 'swiss') {
      fields.append(swissEditor(s, index, entrants, render));
    } else if (index < stages.length - 1) {
      const next = stages[index + 1];
      const even = next.system !== 'ranking';
      const nextSize = s.partnerMode === 'fixed' ? s.teamSize : next.teamSize;
      const validAdvance = n => (!even || !(n % 2)) && n % nextSize === 0 && n >= nextSize * 2
        && (s.system !== 'single' || powerOfTwo(byTeam ? n / s.teamSize : n))
        && (next.system !== 'single' || powerOfTwo(n / nextSize));
      const choices = range(2, entrants - 1).filter(([n]) => (!byTeam || !(n % s.teamSize))
        && validAdvance(n) && (!byTeam || n >= 2 * s.teamSize))
        .map(([n]) => [n, byTeam ? n / s.teamSize + ' 队 · ' + n + ' 人' : n + ' 人']);
      if (s.advance && !choices.some(([n]) => n === s.advance)) {
        choices.push([s.advance, s.advance + ' 人 · 请调整']);
      }
      choices.unshift([0, validAdvance(entrants) ? '全部晋级' : '全部 · 请调整人数']);
      field('advance', byTeam ? '晋级队伍数' : '晋级人数', choices);
    } else {
      s.advance = 0;
      fields.append(node('strong', 'champion-note', byTeam ? '最终决出 1 支冠军队' : '最终决出 1 名冠军'));
    }
    refreshMaps();
    const map = node('div', 'stage-map');
    const titles = s.maps.map(id => mapName(server?.maps.find(m => m.id === id)) || id);
    const choose = button('选择地图', () => chooseMap(index));
    choose.disabled = !server?.available;
    map.append(choose, node('span', '', titles.length > 3 ? titles.slice(0, 2).join('、') + ' 等 ' + titles.length + ' 张' : titles.join('、') || '待选择'),
      node('span', 'minor', entrants + ' 人参赛 · 每局最多 ' + capacity + ' 席'));
    card.append(head, fields, seriesEditor(s, s.system, index, render, validate));
    if (s.system === 'single') card.append(node('p', 'hint',
      '参赛和晋级签位须为 2 的整数次方。' + (s.opponentDivisor
        ? '首尾两档互抽，中间选手互抽。' : '') + (s.melee ? '' : '只在首轮抽签，后续按签表晋级。')));
    if (!s.melee && s.system === 'double') card.append(node('p', 'hint', '胜者组只在首轮抽签，后续对阵按签表确定。'));
    if (s.upperDivisor && !(teamCount % s.upperDivisor)) card.append(node('p', 'hint',
      '按上阶段名次分组。胜者组 ' + teamCount / s.upperDivisor + ' 队，败者组 ' + (teamCount - teamCount / s.upperDivisor) + ' 队。败者组再失利即出局。'));
    if (s.melee) {
      const mode = s.teamSize === 1 ? '各自为战' : s.teamSize + ' 人一队';
      const detail = knockout ? '同组前半数晋级，奇数向上取整。' + (s.system === 'double' ? '胜者组后半数进入败者组。' : '')
        : s.system === 'swiss' ? '仅在同战绩组内分桌，每桌前半记胜，后半记负。'
        : s.system === 'groups' ? '每组同场，按组内名次优先晋级。'
        : s.sampleTeams ? '每场从报名队伍中抽签，优先安排出场少的队伍。未出场不计分。'
        : s.teamsPerGame ? '按指定场数分场，优先安排出场少的队伍并减少重复交手。' : '每场全部队伍同场，累计积分排名。';
      card.append(node('p', 'hint', mode + '。' + detail));
    }
    if (editable) card.append(placementEditor(s, capacity / s.teamSize, render, validate));
    card.append(partnerEditor(s, entrants, index, render, names, Boolean(inherited)),
      matchFields(s, validate, { items: modeChoices(packMaps(server?.maps, s.mods), capacity, s.gameMode),
        change: value => { s.gameMode = value; s.maps = []; render(); } }, ticks),
      map, plan, modPicker(server?.mods, s.mods, next => { s.mods = next; render(); }, server?.maps),
      programEditor(s, index, render, validate, locked));
    return card;
  }));
  const add = button('＋ 添加阶段', () => {
    const last = stages.at(-1);
    stages.push({ ...newStage(last.maps, last.mods, false), teamSize: last.teamSize, gameMode: last.gameMode,
      timeoutRule: last.timeoutRule, maxTicks: last.maxTicks, partnerMode: last.partnerMode });
    render();
  }, 'secondary');
  add.disabled = stages.length >= 12;
  host.append(add, node('p', 'hint', '按上一阶段排名晋级。整届固定队须保留完整搭档，其他方式按个人晋级。双败决赛中胜者组首次失利将加赛。'));
}
