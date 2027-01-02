import { node, button } from './ra2_ui.js';
import { RA2_TICKS_PER_MINUTE, RA2_LIMITS, TIMEOUT_LABELS, PARTNER_LABELS, DEFAULT_OPENING, DEFAULT_BREAK } from '../../../common/games/ra2/ra2_rules.js';
import { ra2AllowsMode, ra2ModeName } from '../../../common/games/ra2/ra2_modes.js';

const expanded = new WeakSet();

/** 移动端也使用原生输入框和关联标签。 */
function field(host, title, input) {
  const label = node('label', '', title);
  label.append(input);
  host.append(label);
  return input;
}

function dropdown(host, title, items, value, change) {
  const select = node('select');
  for (const [id, name] of items) select.add(new Option(name, id));
  select.value = value;
  select.onchange = () => change(select.value);
  return field(host, title, select);
}

/** 可清空的时间上限使用服务器默认值，其余计数均要求完整整数。 */
export function countField(host, title, value, min, max, change, optional = false) {
  const input = node('input');
  input.type = 'number';
  input.min = min;
  input.max = max;
  input.step = 1;
  input.required = !optional;
  input.value = value ?? '';
  input.oninput = () => change(!input.value && optional ? undefined : input.valueAsNumber);
  return field(host, title, input);
}

export function mapName(map) {
  if (!map) return '';
  const special = map.modes?.length && !ra2AllowsMode(map, 'standard');
  return map.title + (special ? '（' + map.modes.map(ra2ModeName).join(' / ') + '）' : '');
}

/** 每个选项标出当前人数下仍可用的地图数。 */
export function modeChoices(maps, capacity, current = 'standard') {
  const counts = new Map();
  for (const map of maps) {
    if (map.players < capacity) continue;
    for (const mode of map.modes ?? ['standard']) counts.set(mode, (counts.get(mode) ?? 0) + 1);
  }
  if (!counts.has(current)) counts.set(current, 0);
  return [...counts].sort(([a], [b]) => Number(b === 'standard') - Number(a === 'standard'))
    .map(([id, count]) => [id, ra2ModeName(id) + ' · ' + count + ' 张']);
}

export function matchFields(pool, validate, mode, defaultTicks = 60000) {
  const fields = node('div', 'rule-grid');
  if (mode) dropdown(fields, '游戏模式', mode.items, pool.gameMode, mode.change);
  const minutes = pool.maxTicks === undefined ? undefined : pool.maxTicks / RA2_TICKS_PER_MINUTE;
  const input = countField(fields, '单局上限（游戏分钟）', minutes, 1, RA2_LIMITS.ticks / RA2_TICKS_PER_MINUTE, n => {
    if (n === undefined) delete pool.maxTicks;
    else pool.maxTicks = n * RA2_TICKS_PER_MINUTE;
    validate();
  }, true);
  input.placeholder = '默认 ' + Math.floor(defaultTicks / RA2_TICKS_PER_MINUTE) + ' 分 ' + Math.floor(defaultTicks / 15 % 60) + ' 秒';
  dropdown(fields, '超时判定', Object.entries(TIMEOUT_LABELS), pool.timeoutRule ?? 'draw',
    value => { pool.timeoutRule = value; validate(); });
  return fields;
}

/** 预设排列为报名席位或上阶段名次；选择已占用的席位时交换两人的位置。 */
export function partnerEditor(stage, entrants, index, render, names, inherited = false) {
  const box = node('div', 'partner-editor');
  if (stage.teamSize === 1) {
    delete stage.partnerMode;
    delete stage.partners;
    return box;
  }
  const grid = node('div', 'rule-grid');
  const mode = stage.partnerMode ?? 'fixed';
  const picker = dropdown(grid, '队友决定方式', Object.entries(PARTNER_LABELS), mode, value => {
    stage.partnerMode = value;
    delete stage.partners;
    render();
  });
  picker.disabled = inherited;
  box.append(grid);
  if (inherited) {
    box.append(node('p', 'hint', '沿用整届固定队伍，晋级时保留完整搭档。'));
    return box;
  }
  if (mode === 'round' || mode === 'game') {
    box.append(node('p', 'hint', mode === 'round' ? '每轮开始时抽签，同一轮内保持搭档。' : '每局在当场参赛者中重新分配搭档。'));
    return box;
  }
  if (stage.partners?.length !== entrants && stage.partners) {
    // 增减报名席时保留原有的相对排列，只补齐新增席位。
    stage.partners = stage.partners.filter(player => player < entrants);
    for (let i = 0; i < entrants; i++) if (!stage.partners.includes(i)) stage.partners.push(i);
  }
  const order = stage.partners ?? Array.from({ length: entrants }, (_, i) => i);
  const choices = order.map((_, i) => [i, index ? '上阶段第 ' + (i + 1) + ' 席' : (i + 1) + ' 席' + (names[i] ? ' · ' + names[i] : '')]);
  const list = node('div', 'pair-grid');
  order.forEach((player, i) => {
    const group = Math.floor(i / stage.teamSize) + 1;
    dropdown(list, group + ' 队 · ' + (i % stage.teamSize + 1) + ' 号', choices, String(player), value => {
      const other = order.indexOf(Number(value));
      [order[i], order[other]] = [order[other], order[i]];
      stage.partners = order;
      stage.partnerMode = mode;
      render();
    });
  });
  list.style.setProperty('--size', stage.teamSize);
  box.append(list, node('p', 'hint', index ? '按上阶段晋级名单的顺序安排。更换一个席位会自动互换。'
    : '默认按报名顺序组队。更换一个席位会自动互换。'));
  return box;
}

function budgetFields(host, budget, title, validate, initial) {
  host.append(node('strong', '', title));
  const fields = node('div', 'rule-grid');
  const number = (key, name, min, max) => countField(fields, name, budget[key], min, max, n => {
    budget[key] = n;
    explain();
    validate();
  });
  if ('every' in budget) number('every', '每完成多少局改稿', 1, RA2_LIMITS.games);
  number('minutes', '编程限时（分钟）', 1, RA2_LIMITS.minutes);
  number('training', '训练批数', 0, RA2_LIMITS.training);
  const batch = number('matchesPerTest', '每批局数', 1, RA2_LIMITS.batch);
  number('knowledge', '知识检索次数', 0, RA2_LIMITS.reads);
  number('reviews', '录像读取次数', 0, RA2_LIMITS.reads);
  const opponents = !initial && dropdown(fields, '允许的陪练', [['true', '强力 Bot 和已上场对手'], ['false', '仅强力 Bot']],
    String(budget.opponents), value => { budget.opponents = value === 'true'; validate(); });
  const note = node('p', 'hint');
  function explain() {
    batch.disabled = !budget.training;
    if (opponents) opponents.disabled = !budget.training;
    note.textContent = budget.training ? '每人最多训练 ' + budget.training * budget.matchesPerTest + ' 局，排队、对战和保存录像期间停表。'
      : '不开放训练，提交时仅检查沙箱能否加载 Bot。';
  }
  explain();
  host.append(fields, note);
}

/** 同一阶段可单独启用开局改稿和按实际局数触发的中场。 */
export function programEditor(pool, index, render, validate, locked, canPause = true) {
  if (locked) return node('div');
  if (!index) pool.opening ??= { ...DEFAULT_OPENING };
  const box = node('details', 'program-editor');
  const heading = node('summary');
  const describe = () => {
    const start = pool.opening ? (index ? '阶段前改稿 ' : '开局编程 ') + pool.opening.minutes + ' 分钟' : '沿用上阶段交卷';
    heading.textContent = start + (pool.intermission ? ' · 每 ' + pool.intermission.every + ' 局改稿 ' + pool.intermission.minutes + ' 分钟' : ' · 无中场') + ' · 工具额度';
  };
  describe();
  box.append(heading);
  box.open = expanded.has(pool) || Boolean(pool.intermission);
  box.ontoggle = () => { if (box.open) expanded.add(pool); else expanded.delete(pool); };
  const update = () => { describe(); validate(); };
  const toggle = (key, label, value) => {
    const action = button((pool[key] ? '移除' : '＋ 添加') + label, () => {
      if (pool[key]) delete pool[key];
      else pool[key] = { ...value };
      expanded.add(pool);
      render();
    });
    box.append(action);
  };
  if (index) toggle('opening', '阶段前改稿', { ...DEFAULT_OPENING, opponents: true, minutes: 15 });
  if (pool.opening) budgetFields(box, pool.opening, index ? '阶段开始前' : '开局编程', update, !index);
  if (canPause) toggle('intermission', '中场复盘改稿', DEFAULT_BREAK);
  if (pool.intermission) {
    budgetFields(box, pool.intermission, '中场复盘改稿', update, false);
    box.append(node('p', 'hint', '按本阶段实际完成的正式局数计，分场分别计数。阶段最后一局结束后不再改稿。每次改稿都会产生新的模型用量。'));
  }
  box.append(node('p', 'hint', '工具次数填 0 即关闭。改稿从本人上次交卷开始，历史对手只可陪练或复盘，无法读取其源码。'));
  return box;
}

export function timeoutReport(game) {
  if (game.reason !== 'time-limit') return '';
  const rule = game.timeoutRule ?? 'draw';
  if (!game.timeoutScores) return TIMEOUT_LABELS[rule];
  const totals = new Map();
  game.timeoutScores.forEach((value, i) => {
    const team = game.roster[i].team;
    totals.set(team, (totals.get(team) ?? 0) + value);
  });
  return TIMEOUT_LABELS[rule] + ' · ' + [...totals].map(([team, n]) => team + ' 队 ' + n).join(' / ');
}
