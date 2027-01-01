import { ARENA_LIMITS as LIMITS, arenaStage, arenaError } from '../../common/games/shared/arena.js';
import { stageCapacity, stagedGameCount, STAGE_SYSTEMS } from '../../common/games/shared/tournament_stages.js';
import { placementScale } from '../../common/games/shared/tournament_melee.js';
import { findSnakeRuleError, SNAKE_RULE_FIELDS } from '../../common/games/snake01/snake_rules.js';
import { block, button, capacity, detail, el, input, label, maps, node, notice, request, select, tank, title } from './ui.js';

let options, seats, stages, launched, busy = false;
const config = () => options.configurations.find(item => item.id === el('config').value);
const rules = () => tank ? {} : config().rules;
const stageName = index => '第 ' + (index + 1) + ' 阶段';

function preset() {
  const count = Math.max(2, seats.length);
  const value = el('preset').value;
  const first = arenaStage(count, Object.keys(maps), rules());
  if (value === 'ranking') {
    stages = [{ ...first, name: '预赛' }, { ...structuredClone(first), name: '复赛' }];
    el('scoring').value = 'sum';
  } else {
    const league = { ...first, rounds: value === 'swiss' ? 3 : 1, system: value === 'swiss' ? 'swiss' : 'league', melee: false };
    stages = [league];
    if (value !== 'solo') {
      if (count > 4) league.advance = 4;
      stages.push({ ...structuredClone(league), system: value === 'cup' ? 'single' : 'double', rounds: 1, advance: 0 });
    }
    el('scoring').value = 'last';
  }
  drawStages();
}

function move(list, index, delta, render) {
  const item = list.splice(index, 1)[0];
  list.splice(index + delta, 0, item);
  render();
}

function orderButtons(list, index, render, description) {
  const up = button('↑', () => move(list, index, -1, render), 'light');
  const down = button('↓', () => move(list, index, 1, render), 'light');
  const remove = button('移除', () => { list.splice(index, 1); render(); }, 'light remove');
  up.disabled = !index;
  down.disabled = index === list.length - 1;
  remove.disabled = list === stages && list.length === 1;
  for (const [item, name] of [[up, '上移'], [down, '下移'], [remove, '移除']]) item.setAttribute('aria-label', name + description);
  return block('line tight', up, down, remove);
}

function roster() {
  const eligible = options.aiUsers.filter(user => !seats.some(s => s.aiUserId === user.id));
  el('eligible').replaceChildren(...eligible.map(user => new Option(user.name, user.id)));
  el('add-player').disabled = el('eligible').disabled = !eligible.length || seats.length >= LIMITS.maxPlayers;
  el('roster-count').textContent = seats.length + ' / ' + LIMITS.maxPlayers;
  el('roster').replaceChildren(...seats.map((seat, i) => {
    const info = options.aiUsers.find(u => u.id === seat.aiUserId);
    const choices = Object.fromEntries(Object.entries(info?.models ?? {}).map(([name, model]) => [name, (name === 'codex' ? 'Codex' : 'Mastra') + ' · ' + model]));
    const picker = select(choices, seat.runtime, value => { seat.runtime = value; estimate(); }, (info?.name ?? '') + ' 运行时');
    return block('roster-row', node('span', 'number', i + 1), node('b', '', info?.name || '账号已移除'), picker,
      orderButtons(seats, i, roster, info?.name ?? '选手'));
  }));
  if (!seats.length) el('roster').append(node('p', 'hint', '请至少添加两位配置了模型的 AI 选手。'));
  drawStages();
}

function snakeFields(stage, count) {
  const fields = SNAKE_RULE_FIELDS.map(({ label: name, key, min, max }) =>
    label(name, input(stage.rules[key], value => { stage.rules[key] = value; estimate(); }, min, max)));
  return detail('棋盘与体力 · ' + stage.rules.width + ' × ' + stage.rules.height + ' · ' + count + ' 席',
    block('arena-fields', ...fields));
}

function mapFields(stage) {
  const row = block('line tile-row');
  for (const [id, text] of Object.entries(maps)) {
    const field = node('input');
    field.type = 'checkbox';
    field.checked = stage.maps.includes(id);
    field.onchange = () => {
      stage.maps = Object.keys(maps).filter(k => k === id ? field.checked : stage.maps.includes(k));
      estimate();
    };
    row.append(label(text, field, 'check'));
  }
  row.append(select({ order: '每轮依次轮换', random: '每局从池中抽取' }, stage.rotateMaps ? 'order' : 'random',
    choice => { stage.rotateMaps = choice === 'order'; }, '地图选择方式'));
  return row;
}

function stageEditor(stage, index, players) {
  const knockout = ['single', 'double'].includes(stage.system);
  const group = stage.system === 'groups';
  const ranking = stage.system === 'ranking';
  const split = stage.melee && (ranking || stage.system === 'swiss');
  const name = input(stage.name ?? '', text => { stage.name = text.trim() || undefined; }, undefined, undefined, stageName(index));
  name.maxLength = 36;
  const heading = block('section-heading', block('line', node('span', 'number', String(index + 1).padStart(2, '0')), name),
    orderButtons(stages, index, drawStages, stageName(index)));
  name.setAttribute('aria-label', stageName(index) + '名称');
  const resetMelee = () => {
    delete stage.teamsPerGame;
    delete stage.placementPoints;
    drawStages();
  };
  const fields = block('arena-fields',
    label('赛制', select(STAGE_SYSTEMS, stage.system, system => {
      stage.system = system;
      stage.melee = system === 'ranking';
      stage.groups = system === 'groups' ? 2 : 1;
      if (['single', 'double'].includes(system)) stage.rounds = 1;
      resetMelee();
    })),
    label('交锋方式', select(ranking ? { yes: '多队混战' } : { no: '两队对阵', yes: '多队混战' }, stage.melee ? 'yes' : 'no',
      v => { stage.melee = v === 'yes'; resetMelee(); })),
    label('编程时间（分钟）', input(stage.minutes, v => { stage.minutes = v; estimate(); }, LIMITS.minMinutes, LIMITS.maxMinutes)));
  if (tank) fields.append(label('每队人数', select({ 1: '单人队', 2: '2 人组', 3: '3 人组' }, stage.teamSize,
    v => { stage.teamSize = Number(v); resetMelee(); })));
  if (!knockout) fields.append(label('轮数', input(stage.rounds, v => { stage.rounds = v; estimate(); }, 1, 12)));
  if (group) {
    const groups = input(stage.groups, v => { stage.groups = v; estimate(); }, 2, 6);
    groups.onchange = () => { delete stage.placementPoints; drawStages(); };
    fields.append(label('分组数', groups));
  }
  if (index < stages.length - 1) {
    const advance = input(stage.advance, v => { stage.advance = v; estimate(); }, 0, players);
    advance.onchange = drawStages;
    fields.append(label('晋级人数（0 全员）', advance));
  }
  if (split) {
    const teams = players / stage.teamSize;
    const sizes = { all: '所有队伍同场' };
    for (let n = 3; n < teams && n * stage.teamSize <= capacity; n++) if (teams % n === 0) sizes[n] = n + ' 队一场';
    fields.append(label('每局队数', select(sizes, stage.teamsPerGame ?? 'all', value => {
      if (value === 'all') delete stage.teamsPerGame;
      else stage.teamsPerGame = Number(value);
      delete stage.placementPoints;
      drawStages();
    })));
  }
  if (ranking) fields.append(label('出生位', select({ rotate: '轮换位置', draw: '每轮抽签' }, stage.rotateSeats ? 'rotate' : 'draw',
    v => { stage.rotateSeats = v === 'rotate'; })));
  const size = stageCapacity(stage, players);
  const points = size / stage.teamSize;
  if (stage.melee && !knockout && Number.isInteger(points) && points >= 3 && points <= LIMITS.maxPlayers) {
    const scale = input(stage.placementPoints?.join(' '), v => {
      if (!v.trim()) delete stage.placementPoints;
      else stage.placementPoints = v.trim().split(/[\s,，、]+/).map(Number);
      estimate();
    }, undefined, undefined, placementScale(points).join(' '));
    fields.append(label('名次积分（从高到低）', scale));
  }
  return block('arena-box phase-editor', heading, fields, tank ? mapFields(stage) : snakeFields(stage, size));
}

function drawStages() {
  let players = seats.length;
  el('stages').replaceChildren(...stages.map((stage, i) => {
    if (i === stages.length - 1) stage.advance = 0;
    const editor = stageEditor(stage, i, players);
    players = stage.advance || players;
    return editor;
  }));
  el('add-stage').disabled = stages.length >= LIMITS.maxStages;
  estimate();
}

/** 赛程和服务端使用同一套验算，提前标明调用模型的总席次和最坏对局数。 */
function estimate() {
  let error = arenaError(stages, seats.length, capacity, el('scoring').value);
  const missing = seats.some(s => !options.aiUsers.find(u => u.id === s.aiUserId)?.models[s.runtime]);
  if (missing) error = '有选手的模型已停用，请更换运行时或移除该选手。';
  let players = seats.length, minutes = 0, sessions = 0;
  for (const s of stages) {
    if (!tank) error ||= findSnakeRuleError(s.rules, stageCapacity(s, players))?.message;
    if (!Number.isInteger(s.minutes) || s.minutes < 1 || s.minutes > LIMITS.maxMinutes) error ||= '单阶段编程时间为 1 至 30 分钟。';
    minutes += s.minutes;
    sessions += players;
    players = s.advance || players;
  }
  const estimate = el('estimate');
  estimate.classList.toggle('invalid', Boolean(error));
  estimate.textContent = error || stages.length + ' 阶段 · 最多 ' + stagedGameCount(stages, seats.length, capacity) + ' 局正式赛';
  el('budget').textContent = error ? '请调整设置后开赛。' : '将启动 ' + sessions + ' 次模型编程，每人最多 ' + minutes + ' 分钟，可提前交卷。API 连接按实际用量计费。';
  el('launch').disabled = busy || Boolean(error);
}

function defaults() {
  el('name').value = title + ' · 双阶段混战';
  el('preset').value = 'ranking';
  el('seed').value = '';
  seats = options.aiUsers.slice(0, 4).map(u => ({ aiUserId: u.id, runtime: u.runtime }));
  preset();
}

export function prepareSetup(data, onStarted, match) {
  options = data;
  launched = onStarted;
  el('config').replaceChildren(...data.configurations.map(c => new Option(c.name + ' · ' + c.maxTurns + (tank ? ' 帧' : ' 回合'), c.id)));
  if (match) {
    el('name').value = match.name;
    el('seed').value = match.seed;
    if (data.configurations.some(c => c.id === match.configId)) el('config').value = match.configId;
    el('scoring').value = match.scoring;
    stages = structuredClone(match.stages);
    seats = match.entrants.map(({ aiUserId, runtime }) => ({ aiUserId, runtime }));
  } else defaults();
  roster();
}

el('add-player').onclick = () => {
  const user = options.aiUsers.find(u => u.id === Number(el('eligible').value));
  if (!user || seats.some(s => s.aiUserId === user.id)) return;
  seats.push({ aiUserId: user.id, runtime: user.runtime });
  roster();
};
el('preset').onchange = () => { el('name').value = title + ' · ' + el('preset').selectedOptions[0].text; preset(); };
el('config').onchange = () => {
  if (!tank) for (const stage of stages) stage.rules = { ...rules() };
  drawStages();
};
el('add-stage').onclick = () => {
  const next = structuredClone(stages.at(-1));
  delete next.name;
  stages.push(next);
  drawStages();
};
el('scoring').onchange = estimate;
el('setup').onsubmit = async event => {
  event.preventDefault();
  if (busy || el('launch').disabled) return;
  busy = true;
  estimate();
  notice();
  try {
    const { id } = await request('', {
      name: el('name').value.trim(), seed: el('seed').value === '' ? undefined : el('seed').valueAsNumber,
      configId: el('config').value, scoring: el('scoring').value, stages, seats,
    });
    await launched(id);
  } catch (error) { notice(error.message); }
  finally { busy = false; estimate(); }
};
