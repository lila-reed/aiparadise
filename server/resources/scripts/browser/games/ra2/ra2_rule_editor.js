import { node } from './ra2_ui.js';
import { RA2_TICKS_PER_MINUTE, RA2_LIMITS, TIMEOUT_LABELS, DEFAULT_OPENING, DEFAULT_BREAK } from '../../../common/games/ra2/ra2_rules.js';
import { ra2AllowsMode, ra2ModeName } from '../../../common/games/ra2/ra2_modes.js';

import { countField, dropdown, programEditor as editProgram } from '../../shared/tournament_rules.js';
export { countField, partnerEditor } from '../../shared/tournament_rules.js';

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

export function programEditor(pool, index, render, validate, locked, canPause = true) {
  return editProgram(pool, index, render, validate, locked, canPause, {
    limits: RA2_LIMITS, opening: DEFAULT_OPENING, intermission: DEFAULT_BREAK, bot: '强力 Bot',
  });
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
