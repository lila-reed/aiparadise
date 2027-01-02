import { node, button } from './tournament_ui.js';
import { SERIES_LENGTHS, individualScore, isKnockout, mapSlots, swissGroups, swissOptions, swissTarget } from '../../common/games/shared/tournament_rounds.js';

const PAGE_SIZE = 8;
const pages = new WeakMap();
const seriesExpanded = new WeakSet();

function toggle(label, checked, change) {
  const wrap = node('label', 'round-toggle');
  const input = node('input');
  input.type = 'checkbox';
  input.checked = Boolean(checked);
  input.onchange = () => change(input.checked);
  wrap.append(input, document.createTextNode(label));
  return wrap;
}

function seriesField(label, current, change) {
  const wrap = node('label', '', label);
  const select = node('select');
  for (const n of SERIES_LENGTHS) select.add(new Option(n === 1 ? 'BO1 · 一局定胜负' : 'BO' + n + ' · ' + n + ' 局 ' + (n + 1) / 2 + ' 胜', n));
  select.value = String(current);
  select.onchange = () => change(Number(select.value));
  wrap.append(select);
  return wrap;
}

/** 两个编辑器使用同一套报名校验和默认值。人数、分桌或继承变化时重算实际轮数。 */
export function swissEditor(stage, index, players, render) {
  if (!index) delete stage.swissSeed;
  const teams = players / stage.teamSize;
  const size = stage.melee ? stage.teamsPerGame ?? 0 : 2;
  const choices = swissOptions(teams, size, Boolean(stage.swissSeed));
  const choice = choices.find(c => c.wins === swissTarget(stage)) ?? choices[0];
  stage.swissWinsRequired = choice?.wins ?? 2;
  stage.rounds = choice?.rounds ?? (stage.swissSeed ? 2 : 3);
  stage.advance = choice ? players / 2 : 0;
  const label = node('label', 'swiss-choice', '瑞士轮晋级条件');
  const select = node('select', 'swiss-format');
  for (const { rounds, wins } of choices) {
    select.add(new Option(rounds + ' 轮 · ' + wins + ' 胜晋级 / ' + wins + ' 负淘汰', wins));
  }
  if (choice) select.value = String(choice.wins);
  else {
    select.add(new Option('无法按战绩整分，请调整人数', ''));
    select.disabled = true;
  }
  select.onchange = () => { stage.swissWinsRequired = Number(select.value); render(); };
  label.append(select);
  return label;
}

/** 轮次和战绩一一对应，改变轮数后舍弃已不存在的战绩组。 */
export function seriesEditor(pool, system, index, render, validate) {
  const box = node('div', 'series-config');
  if (system !== 'swiss') {
    delete pool.swissSeed;
    delete pool.swissWinsRequired;
    delete pool.swissBestOf;
  }
  if (['single', 'double'].includes(system)) {
    const fields = node('div', 'rule-grid');
    fields.append(seriesField('每场决胜局数', pool.bestOf ?? 5, n => { pool.bestOf = n; validate(); }));
    box.append(fields, node('p', 'hint', '两队对阵先过半即胜。多队混战打满所选局数，按累计名次积分晋级。'));
    return box;
  }
  delete pool.bestOf;
  if (system !== 'swiss') return box;
  if (!index) delete pool.swissSeed;
  else box.append(toggle('继承上阶段排名 · 前半从 1-0 开始，后半从 0-1 开始', pool.swissSeed, value => {
    pool.swissSeed = value;
    render();
  }));
  if (!pool.advance) {
    box.append(node('p', 'hint', '每个战绩组都必须能整分，不能跨组或轮空。请调整参赛人数或每局队数。'));
    return box;
  }
  const limit = swissTarget(pool);
  const quota = pool.teamSize === 1 || individualScore(pool) ? pool.advance + ' 人' : pool.advance / pool.teamSize + ' 队（' + pool.advance + ' 人）';
  box.append(node('p', 'hint', '半数晋级，共 ' + quota + '。' + (pool.swissSeed ? '继承战绩，少打 1 轮。' : '')
    + '晋级者按负场从少到多排名，同负场并列。'));
  const details = node('details', 'program-editor');
  details.open = seriesExpanded.has(pool);
  details.ontoggle = () => details.open ? seriesExpanded.add(pool) : seriesExpanded.delete(pool);
  details.append(node('summary', '', '按轮设置各战绩组的决胜局数'),
    node('p', 'hint', '仅同战绩组内抽签。' + (pool.melee ? '每桌前半记胜，后半记负。' : '')
      + '先到 ' + limit + ' 胜或 ' + limit + ' 负即停止配对。晋级赛或淘汰赛默认 BO3，其他组默认 BO1。'));
  const keys = new Set();
  for (let round = 1; round <= Math.min(pool.rounds, 12); round++) {
    const row = node('div', 'swiss-row');
    row.append(node('strong', '', '第 ' + round + ' 轮'));
    const fields = node('div', 'rule-grid');
    for (const { key, label, bestOf } of swissGroups(pool, round)) {
      keys.add(key);
      fields.append(seriesField(key + ' 组' + (label ? ' · ' + label : ''), bestOf, n => {
        (pool.swissBestOf ??= {})[key] = n;
        validate();
      }));
    }
    row.append(fields);
    details.append(row);
  }
  for (const key of Object.keys(pool.swissBestOf ?? {})) if (!keys.has(key)) delete pool.swissBestOf[key];
  details.append(button('恢复默认局数', () => { delete pool.swissBestOf; render(); }, 'secondary'));
  box.append(details);
  return box;
}

/** 大地图池按页创建原生选择器，避免一次渲染最多 256 × 512 个选项。 */
export function roundMaps(pool, stage, entrants, inventory, validate) {
  const box = node('div', 'round-maps');
  const knockout = isKnockout(stage);
  const slots = mapSlots(stage, entrants / stage.teamSize);
  const unit = knockout ? '场' : '轮';
  if (!Number.isInteger(slots) || slots < 1 || slots > 256) return box;
  const choices = new Map(stage.maps.map(id => [id, inventory?.find(m => m.id === id)?.title || id]));
  const plan = (pool.mapPlan ?? []).slice(0, slots).map(id => choices.has(id) ? id : '');
  function save() {
    while (plan.length && !plan.at(-1)) plan.pop();
    if (plan.length) pool.mapPlan = plan;
    else delete pool.mapPlan;
  }
  save();
  if (!pool.rotateMaps) box.append(toggle('伪随机 · 优先抽取本阶段已打局数较少的地图', pool.balancedMaps, value => {
    pool.balancedMaps = value;
    validate();
  }));
  const details = node('details', 'program-editor');
  const summary = node('summary');
  const grid = node('div', 'rule-grid');
  const toolbar = node('div', 'round-pages');
  let start = Math.min(pages.get(pool) ?? 0, Math.floor((slots - 1) / PAGE_SIZE) * PAGE_SIZE);
  const fallback = pool.rotateMaps ? '轮换' : '随机';
  function describe() {
    const fixed = plan.filter(Boolean).length;
    summary.textContent = '逐' + unit + '选图 · ' + fixed + ' ' + unit + '指定，' + (slots - fixed) + ' ' + unit + fallback;
  }
  function show(offset) {
    start = offset;
    pages.set(pool, start);
    grid.replaceChildren();
    toolbar.replaceChildren();
    const end = Math.min(start + PAGE_SIZE, slots);
    for (let i = start; i < end; i++) {
      const field = node('label', '', '第 ' + (i + 1) + ' ' + unit);
      const select = node('select');
      select.add(new Option(pool.rotateMaps ? '按顺序轮换' : '随机抽取', ''));
      for (const [id, name] of choices) select.add(new Option(name, id));
      select.value = plan[i] ?? '';
      select.onchange = () => {
        while (plan.length <= i) plan.push('');
        plan[i] = select.value;
        save();
        describe();
        validate();
      };
      field.append(select);
      grid.append(field);
    }
    if (slots > PAGE_SIZE) {
      const prev = button('上一页', () => show(start - PAGE_SIZE), 'secondary');
      const next = button('下一页', () => show(start + PAGE_SIZE), 'secondary');
      prev.disabled = !start;
      next.disabled = end === slots;
      toolbar.append(prev, node('span', 'minor', (start + 1) + '–' + end + ' / ' + slots), next);
    }
    toolbar.append(button('全部' + fallback, () => { plan.length = 0; save(); describe(); show(start); validate(); }, 'secondary'));
  }
  describe();
  details.append(summary, node('p', 'hint', knockout
    ? '按对阵先后编号，一场内所有小局共用地图。双败可能的决胜场列在最后。'
    : '同一轮内所有对阵和小局共用一张地图。可在地图池中增减候选地图。'), grid, toolbar);
  details.open = pages.has(pool);
  if (details.open) show(start);
  details.ontoggle = () => details.open ? show(start) : pages.delete(pool);
  box.append(details);
  return box;
}
