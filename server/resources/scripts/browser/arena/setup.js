import { threeStages } from '../shared/competition_preset.js';
import { playerLabel } from '../shared/player_card.js';
import { competitionPreferences } from '../shared/competition_preferences.js';
import { localExecution } from '../shared/competition_execution.js';
import { partnerEditor, programEditor } from '../shared/tournament_rules.js';
import { swissEditor, seriesEditor, roundMaps } from '../shared/tournament_rounds.js';
import { individualScore, stageRoundLimit, rankingGames, swissOptions } from '../../common/games/shared/tournament_rounds.js';
import { snakeBoardRules } from '../../common/games/snake01/snake_boards.js';
import { ARENA_LIMITS as LIMITS, arenaStage, arenaError } from '../../common/games/shared/arena.js';
import { stageCapacity, stagedGameCount, STAGE_SYSTEMS } from '../../common/games/shared/tournament_stages.js';
import { placementScale } from '../../common/games/shared/tournament_melee.js';
import { findSnakeRuleError, SNAKE_RULE_FIELDS } from '../../common/games/snake01/snake_rules.js';
import { block, button, capacity, detail, el, game, input, label, maps, node, notice, request, select, tank, title, unit, timeoutLabels } from './ui.js';

let options, seats, stages, launched, busy = false;
const config = () => options.configurations.find(item => item.id === el('config').value);
const rules = () => tank ? {} : config().rules;
const stageName = index => '第 ' + (index + 1) + ' 阶段';

const opening = { minutes: LIMITS.minutes, training: 7, matchesPerTest: 2, opponents: true, knowledge: 128, reviews: 128 };
const coding = {
  limits: { games: 256, minutes: LIMITS.maxMinutes, training: LIMITS.maxTraining, reads: 128, batch: 4 },
  opening, intermission: { ...opening, every: 3, minutes: 15 }, bot: '系统 Bot',
};

/** 界面和红警共用编程窗口。存档继续把开局预算保存在阶段本身，兼容原有配置。 */
function editable(stage) {
  stage.roundRules = stage.drawRules = true;
  if (!stage.skipOpening) stage.opening = Object.fromEntries(Object.entries(opening).map(([k, v]) => [k, stage[k] ?? v]));
  if (stage.intermission) stage.intermission = { ...coding.intermission, ...stage.intermission };
  return stage;
}

function serialize({ opening, ...stage }) {
  return { ...stage, ...opening, skipOpening: !opening };
}

function preset() {
  const count = Math.max(2, seats.length);
  const value = el('preset').value;
  const first = editable(arenaStage(count, tank ? Object.keys(maps) : ['board'], rules()));
  first.rotateMaps = false;
  if (count > capacity && value === 'ranking') first.sampleTeams = capacity;
  if (value === 'three') {
    stages = threeStages().map(({ opening, ...stage }) => editable({
      ...structuredClone(first), ...stage, ...opening, rotateMaps: true, timeoutRule: 'destroyed',
    }));
    if (capacity < 8) {
      stages[0].sampleTeams = Math.floor(capacity / 2);
      stages[0].placementPoints = [5, 3, 1];
    }
    el('scoring').value = 'last';
  } else if (value === 'ranking') {
    stages = [{ ...first, name: '预赛' }, { ...structuredClone(first), name: '复赛' }];
    el('scoring').value = 'sum';
  } else {
    const league = { ...first, rounds: value === 'swiss' ? 3 : 1, system: value === 'swiss' ? 'swiss' : 'league', melee: false };
    stages = [league];
    if (value !== 'solo') {
      if (count > 4 || count === 3) league.advance = count === 3 ? 2 : 4;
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
  el('add-player').disabled = el('eligible').disabled = !eligible.length || seats.length >= LIMITS.maxPlayers && seats.every(s => s.aiUserId);
  el('roster-count').textContent = seats.length + ' / ' + LIMITS.maxPlayers;
  el('roster').replaceChildren(...seats.map((seat, i) => {
    const info = options.aiUsers.find(u => u.id === seat.aiUserId);
    if (!seat.aiUserId) {
      const choice = select({ '': '选择选手', ...Object.fromEntries(eligible.map(user => [user.id, user.name])) }, '', value => {
        const user = eligible.find(u => u.id === Number(value));
        if (user) Object.assign(seat, { aiUserId: user.id, runtime: user.runtime });
        roster();
      }, '第 ' + (i + 1) + ' 席选手');
      return block('roster-row', node('span', 'number', i + 1), node('span', 'dim', '空席'), choice,
        orderButtons(seats, i, roster, '空席'));
    }
    const choices = Object.fromEntries(Object.entries(info?.models ?? {}).map(([name, model]) => [name, (name === 'codex' ? 'Codex' : 'Mastra') + ' · ' + model]));
    const picker = select(choices, seat.runtime, value => { seat.runtime = value; estimate(); }, (info?.name ?? '') + ' 运行时');
    return block('roster-row', node('span', 'number', i + 1), playerLabel(info && { ...info, get runtime() { return seat.runtime; } }, game, info?.name || '账号已移除'), picker,
      orderButtons(seats, i, roster, info?.name ?? '选手'));
  }));
  if (!seats.length) el('roster').append(node('p', 'hint', '请至少添加两位配置了模型的 AI 选手。'));
  drawStages();
}

function snakeFields(stage, count) {
  const fields = SNAKE_RULE_FIELDS.map(({ label: name, key, min, max }) =>
    label(name, input(stage.rules[key], value => { stage.rules[key] = value; estimate(); }, min, max)));
  return detail('棋盘与体力 · ' + count + ' 席',
    block('snake-rules', node('p', 'hint', '宽高只影响自定义棋盘，体力和豆子参数适用于本阶段全部棋盘。'),
      block('arena-fields', ...fields)));
}

function mapFields(stage) {
  const row = block('line tile-row');
  for (const [id, text] of Object.entries(maps)) {
    const field = node('input');
    field.type = 'checkbox';
    field.checked = stage.maps.includes(id);
    field.onchange = () => {
      stage.maps = Object.keys(maps).filter(k => k === id ? field.checked : stage.maps.includes(k));
      drawStages();
    };
    row.append(label(text, field, 'check'));
  }
  row.append(select({ order: '按地图顺序轮换', random: '按轮或淘汰场次抽取' }, stage.rotateMaps ? 'order' : 'random',
    choice => {
      stage.rotateMaps = choice === 'order';
      if (stage.rotateMaps) delete stage.balancedMaps;
      drawStages();
    }, '地图选择方式'));
  return row;
}

function stageEditor(stage, index, players, inherited) {
  if (inherited) {
    stage.partnerMode = 'fixed';
    stage.teamSize = inherited;
    delete stage.partners;
  }
  if (!index || stage.system !== 'double') delete stage.upperDivisor;
  if (!index || stage.system !== 'single' || stage.melee) delete stage.opponentDivisor;
  if (stage.system !== 'ranking') delete stage.gamesPerRound;
  const teams = players / stage.teamSize;
  const unitSize = individualScore(stage) ? 1 : stage.teamSize;
  const knockout = ['single', 'double'].includes(stage.system);
  const group = stage.system === 'groups';
  const ranking = stage.system === 'ranking';
  const swiss = stage.system === 'swiss';
  if (!swiss) delete stage.swissWinsRequired;
  const split = stage.melee && (ranking || swiss);
  const name = input(stage.name ?? '', text => { stage.name = text.trim() || undefined; }, undefined, undefined, stageName(index));
  name.maxLength = 36;
  const heading = block('section-heading', block('line', node('span', 'number', String(index + 1).padStart(2, '0')), name),
    orderButtons(stages, index, drawStages, stageName(index)));
  name.setAttribute('aria-label', stageName(index) + '名称');
  const resetMelee = () => {
    delete stage.teamsPerGame;
    delete stage.sampleTeams;
    delete stage.placementPoints;
    drawStages();
  };
  const fields = block('arena-fields',
    label('赛制', select(STAGE_SYSTEMS, stage.system, system => {
      if (swiss) stage.advance = 0;
      stage.system = system;
      stage.melee = system === 'ranking';
      stage.groups = system === 'groups' ? 2 : 1;
      if (system !== 'ranking') stage.rounds = Math.min(12, stage.rounds);
      if (['single', 'double'].includes(system)) stage.rounds = 1;
      resetMelee();
    })),
    label('交锋方式', select(ranking ? { yes: '多队混战' } : { no: '两队对阵', yes: '多队混战' }, stage.melee ? 'yes' : 'no',
      v => { stage.melee = v === 'yes'; resetMelee(); })));
  const teamSize = select({ 1: '单人队', 2: '2 人组', 3: '3 人组', ...(!tank && { 4: '4 人组' }) }, stage.teamSize, v => {
    stage.teamSize = Number(v);
    if (stage.teamSize > 1) stage.partnerMode ??= stages.length > 1 ? 'preset' : 'fixed';
    else delete stage.partnerMode;
    delete stage.partners;
    resetMelee();
  });
  teamSize.disabled = Boolean(inherited);
  fields.append(label('每队人数', teamSize));
  if (!knockout && !swiss) {
    const rounds = input(stage.rounds, v => { stage.rounds = v; estimate(); }, 1, ranking ? 256 : 12);
    rounds.onchange = () => { if (rounds.validity.valid) drawStages(); };
    fields.append(label('轮数', rounds));
  }
  function restriction(key, name, options) {
    fields.append(label(name, select(options, stage[key] ?? 0, v => {
      if (+v) stage[key] = +v;
      else delete stage[key];
      drawStages();
    })));
  }
  if (index && stage.system === 'double') restriction('upperDivisor', '胜败组初始分配', {
    0: '全部进入胜者组', 2: '前 1/2 进入胜者组', 3: '前 1/3 进入胜者组',
  });
  if (index && stage.system === 'single' && !stage.melee) restriction('opponentDivisor', '首轮对手限制', {
    0: '自由抽签', 2: '前 1/2 对后 1/2', 4: '前 1/4 对后 1/4', 8: '前 1/8 对后 1/8',
  });
  if (group) {
    const groups = input(stage.groups, v => { stage.groups = v; estimate(); }, 2, 6);
    groups.onchange = () => { delete stage.placementPoints; drawStages(); };
    fields.append(label('分组数', groups));
  }
  if (!swiss && index < stages.length - 1) {
    const advance = input(stage.advance / unitSize, v => { stage.advance = v * unitSize; estimate(); }, 0, Math.floor(players / unitSize));
    advance.onchange = () => { if (advance.validity.valid) drawStages(); };
    fields.append(label((unitSize === 1 ? '晋级人数' : '晋级队数') + '（0 全员）', advance));
  }
  if (split) {
    const sizes = ranking && players <= capacity ? { all: '所有队伍同场' } : {};
    for (let n = 3; n < teams && n * stage.teamSize <= capacity; n++) {
      if (teams % n === 0 && (ranking || swissOptions(teams, n).length)) sizes['split' + n] = n + ' 队一场 · 整分';
      if (ranking) sizes['sample' + n] = n + ' 队一场 · 随机抽选';
    }
    if (!Object.keys(sizes).length) sizes.all = '无法整分';
    if (!Object.hasOwn(sizes, stage.sampleTeams ? 'sample' + stage.sampleTeams : stage.teamsPerGame ? 'split' + stage.teamsPerGame : 'all')) {
      delete stage.teamsPerGame;
      delete stage.sampleTeams;
      delete stage.placementPoints;
      const first = Object.keys(sizes).find(key => key.startsWith('split'));
      if (first) stage.teamsPerGame = Number(first.slice(5));
      else if (ranking && players > capacity) stage.sampleTeams = Math.floor(capacity / stage.teamSize);
    }
    const size = stage.sampleTeams ? 'sample' + stage.sampleTeams : stage.teamsPerGame ? 'split' + stage.teamsPerGame : 'all';
    fields.append(label('每局队数', select(sizes, size, value => {
      delete stage.sampleTeams;
      delete stage.teamsPerGame;
      if (value.startsWith('sample')) stage.sampleTeams = Number(value.slice(6));
      if (value.startsWith('split')) stage.teamsPerGame = Number(value.slice(5));
      delete stage.placementPoints;
      drawStages();
    })));
    if (ranking) fields.append(label('每轮比赛场数', input(rankingGames(stage, teams), n => {
      stage.gamesPerRound = n;
      estimate();
    }, 1, 256)));
  }
  if (swiss) fields.append(swissEditor(stage, index, players, drawStages));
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
  const limit = input(stage.turnLimit, v => {
    if (Number.isNaN(v)) delete stage.turnLimit;
    else stage.turnLimit = v;
    estimate();
  }, 1, config().maxTurns, '默认 ' + config().maxTurns);
  limit.required = false;
  fields.append(label('单局上限（' + unit + '）', limit),
    label('超时判定', select(timeoutLabels, stage.timeoutRule ?? 'native', v => { stage.timeoutRule = v; })));
  const names = seats.map(seat => options.aiUsers.find(u => u.id === seat.aiUserId)?.name);
  const card = block('arena-box phase-editor', heading, fields);
  if (!swiss && index === stages.length - 1) card.append(node('p', 'hint', unitSize === 1 ? '最终决出 1 名冠军。' : '最终决出 1 支冠军队。'));
  if (knockout && !stage.melee) {
    stage.fixedBracket = true;
    card.append(node('p', 'hint', (stage.system === 'double' ? '胜者组' : '单败赛') + '只在首轮抽签，后续对阵按签表确定。'));
  } else delete stage.fixedBracket;
  if (knockout || stage.system === 'swiss') card.append(seriesEditor(stage, stage.system, index, drawStages, estimate));
  else for (const key of ['swissBestOf', 'swissSeed', 'bestOf']) delete stage[key];
  if (stage.system === 'single') card.append(node('p', 'hint', '单败参赛和晋级签位数都须为 2 的整数次方。'));
  if (stage.teamSize > 1) card.append(partnerEditor(stage, players, index, drawStages, names, Boolean(inherited)));
  card.append(node('h3', '', '地图池 · 单局最多 ' + size + ' 席'), mapFields(stage));
  if (!tank) card.append(snakeFields(stage, size));
  card.append(roundMaps(stage, stage, players, Object.entries(maps).map(([id, title]) => ({ id, title })), estimate),
    programEditor(stage, index, drawStages, estimate, false, true, coding));
  return card;
}

function drawStages() {
  let players = seats.length, fixed;
  el('stages').replaceChildren(...stages.map((stage, i) => {
    if (i === stages.length - 1) stage.advance = 0;
    if (stage.teamSize > 1) stage.partnerMode ??= stages.length > 1 ? 'preset' : 'fixed';
    const editor = stageEditor(stage, i, players, fixed);
    if (stage.teamSize > 1 && stage.partnerMode === 'fixed') fixed = stage.teamSize;
    players = stage.advance || players;
    return editor;
  }));
  const canSum = stages.every(s => (!s.advance || s.advance === seats.length) && (s.teamSize === 1 || individualScore(s))
    && ['league', 'ranking'].includes(s.system));
  el('scoring').querySelector('[value=sum]').disabled = !canSum;
  if (!canSum) el('scoring').value = 'last';
  el('add-stage').disabled = stages.length >= LIMITS.maxStages;
  estimate();
}

/** 赛程和服务端使用同一套验算，提前标明调用模型的总席次和最坏对局数。 */
export const execution = localExecution(estimate);

function estimate() {
  let error = execution.issue || arenaError(stages, seats.length, capacity, el('scoring').value);
  const missing = seats.some(s => !options.aiUsers.find(u => u.id === s.aiUserId)?.models[s.runtime]);
  if (seats.some(s => !s.aiUserId)) error = '请为每个空席选择参赛选手，或移除多余的席位。';
  else if (missing) error = '有选手的模型已停用，请更换运行时或移除该选手。';
  let players = seats.length, minutes = 0, sessions = 0;
  for (const s of stages) {
    if (!tank) for (const map of s.maps) error ||= findSnakeRuleError(snakeBoardRules(s.rules, map), stageCapacity(s, players))?.message;
    if (s.turnLimit > config().maxTurns || s.turnLimit < 1) error ||= '单局上限应在 1 至 ' + config().maxTurns + ' 之间。';
    const rounds = stageRoundLimit(s, players / s.teamSize);
    for (const budget of [s.opening, s.intermission].filter(Boolean)) {
      const times = budget === s.opening ? 1 : Math.floor((rounds - 1) / budget.every);
      minutes += budget.minutes * times;
      sessions += players * times;
    }
    players = s.advance || players;
  }
  if (el('stages').querySelector(':invalid')) error ||= '请检查人数、轮次、时限和工具次数是否在允许范围内。';
  const estimate = el('estimate');
  estimate.classList.toggle('invalid', Boolean(error));
  estimate.textContent = error || stages.length + ' 阶段 · 最多 ' + stagedGameCount(stages, seats.length, capacity, true) + ' 局正式赛';
  el('budget').textContent = error ? '请调整设置后开赛。' : '最多启动 ' + sessions + ' 次模型编程，每人最多 ' + minutes + ' 分钟，可提前交卷。API 连接按实际用量计费。';
  el('launch').disabled = busy || Boolean(error);
}

function defaults() {
  el('name').value = title + ' · 三阶段赛';
  el('preset').value = 'three';
  el('seed').value = '';
  seats = Array.from({ length: 8 }, () => ({}));
  preset();
}

export const preferences = competitionPreferences(game, () => stages && ({
  ...execution.settings(), preset: el('preset').value, configId: el('config').value,
  name: el('name').value, seed: el('seed').value, scoring: el('scoring').value,
  stages: stages.map(serialize), entrants: seats,
}));

export function prepareSetup(data, onStarted, match) {
  options = data;
  launched = onStarted;
  el('config').replaceChildren(...data.configurations.map(c => new Option(c.name + ' · ' + c.maxTurns + (tank ? ' 帧' : ' 回合'), c.id)));
  if (match) return fillSetup(match);
  if (!preferences.restore(fillSetup)) {
    execution.reset({ trainingConcurrency: 4 });
    defaults();
    roster();
  }
}

function fillSetup(match) {
  execution.reset(match);
  el('preset').value = match.preset ?? 'ranking';
  el('name').value = match.name;
  el('seed').value = match.seed;
  if (options.configurations.some(c => c.id === match.configId)) el('config').value = match.configId;
  el('scoring').value = match.scoring;
  stages = structuredClone(match.stages).map(editable);
  seats = match.entrants.map(({ aiUserId, runtime }) => ({ aiUserId, runtime }));
  roster();
}

el('add-player').onclick = () => {
  const user = options.aiUsers.find(u => u.id === Number(el('eligible').value));
  if (!user || seats.some(s => s.aiUserId === user.id)) return;
  const slot = seats.find(s => !s.aiUserId);
  if (slot) Object.assign(slot, { aiUserId: user.id, runtime: user.runtime });
  else seats.push({ aiUserId: user.id, runtime: user.runtime });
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
      ...execution.settings(), configId: el('config').value, scoring: el('scoring').value, stages: stages.map(serialize), seats,
    });
    await launched(id);
  } catch (error) { notice(error.message); }
  finally { busy = false; estimate(); }
};
