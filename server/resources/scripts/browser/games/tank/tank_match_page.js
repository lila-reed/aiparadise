import { competitionMetrics } from '../../shared/competition_metrics.js';
import { avatarStack, bindPlayerCard } from '../../shared/player_card.js';
import { initializeUserBar } from '../../auth/user-bar.js';
import { competitionPreferences } from '../../shared/competition_preferences.js';
import { localExecution } from '../../shared/competition_execution.js';
import { localSpectator } from '../../arena/spectator.js';
import { openAuthDialog } from '../../auth/auth_dialog.js';
import { AGENT_LAB_API as API, COMPETITION_STATUS } from '../../../common/agent_lab_protocol.js';
import { TANK_ARENAS } from '../../../common/games/tank/tank_protocol.js';
import { TANK_FORMATS, tankFixtures } from '../../../common/games/tank/tank_tournament.js';
import { element, icon, node, selectChoice, setupTankPage, TEAMS } from './tank_ui.js';
import { MATCH_ROOT, clearResult, inspectPlayer, renderResult, request, watch } from './tank_match_results.js';

const dashboard = competitionMetrics('tank', request, openMatch, notify, g => g.kind === 'official' ? watch(g.index)
  : watch(0, '/' + match.id + '/players/' + g.runId + '/tests/' + g.replayId));
const POLL_MS = 1500;
const STATUS = { running: '编程中', queued: '排队中', completed: '已交卷', interrupted: '已中断', failed: '未交卷' };
const RUNTIME = { mastra: 'Mastra', codex: 'Codex' };
const ROUND_LABELS = ['1 轮', '2 轮 · 交换出生位', '3 轮 · 加赛新地图种子'];
const FORM_ICONS = { duel: 'crosshair', team: 'tank', melee: 'dice', league: 'trophy' };
const formats = element('formats');
const arena = element('arena');
const rounds = element('rounds');
const eligible = element('eligible');
const launch = element('launch');
const execution = localExecution(update);
const viewer = localSpectator(true);
const recent = element('history');
let defaults = { format: 'duel', arena: 'depot', rounds: 2 };
let format = defaults.format;
let users = [];
let roster = [];
let match;
let currentSeries;
const laterSeries = [];
let busy = false;
let timer;
let viewRevision = 0;
let historyRevision = 0;

/** 一次请求对应一套规则，重赛时仅提交修改后的规则。 */
function rules() {
  return { format, arena: arena.value, rounds: Number(rounds.value) };
}

function notify(message = '') {
  element('notice').textContent = message;
  element('notice').hidden = !message;
}

/** 改变赛制时保留阵容，超额时提示主动移除选手。 */
function setRules(next) {
  format = next.format;
  selectChoice(formats, format);
  const config = TANK_FORMATS[format];
  rounds.replaceChildren(...ROUND_LABELS.slice(0, config.maxRounds).map((label, i) => new Option(label, i + 1)));
  rounds.value = String(Math.min(next.rounds, config.maxRounds));
  arena.value = next.arena;
  element('format-hint').textContent = config.description;
}

/** 移动报名位置即可互换红蓝队，后端同样按顺序计算阵营。 */
function seatRow(player, index) {
  const row = node('li', 'competitor');
  const team = format === 'team' ? TEAMS[index % 2] : null;
  const position = node('span', 'position', team ? team.name : String(index + 1).padStart(2, '0'));
  if (team) position.style.color = team.color;
  const identity = node('div', 'identity');
  const avatar = node('span', 'portrait', player.name.slice(0, 1));
  if (player.avatarPath) {
    const image = new Image();
    image.alt = '';
    image.src = player.avatarPath;
    image.onerror = () => image.remove();
    avatar.append(image);
  }
  identity.append(bindPlayerCard(avatar, player, 'tank'), node('strong', '', player.name));
  row.append(position, identity);
  const controls = node('div', 'row-tools');
  if (!match) {
    const backend = node('select', 'backend');
    backend.setAttribute('aria-label', player.name + ' 的 Agent 后端');
    for (const [id, model] of Object.entries(player.models)) {
      const label = player.subscriptionRuntimes.includes(id) ? model : RUNTIME[id] + ' · API · ' + model;
      backend.add(new Option(label, id));
    }
    backend.value = player.runtime;
    backend.disabled = busy || backend.options.length === 1;
    backend.onchange = () => { player.runtime = backend.value; };
    row.append(backend);
    const move = node('button', 'icon-button up');
    move.append(icon('arrow'));
    move.title = '上移 ' + player.name;
    move.disabled = busy || index === 0;
    move.onclick = () => {
      [roster[index - 1], roster[index]] = [roster[index], roster[index - 1]];
      update();
    };
    const remove = node('button', 'icon-button');
    remove.append(icon('close'));
    remove.title = '移除 ' + player.name;
    remove.disabled = busy;
    remove.onclick = () => { roster.splice(index, 1); update(); };
    controls.append(move, remove);
  } else {
    const model = RUNTIME[player.runtime] + (player.subscription ? ' 订阅' : ' · API') + ' · ' + player.model;
    row.append(node('span', 'tip backend', model));
    const state = node('span', 'player-progress', STATUS[player.status]);
    state.dataset.status = player.status;
    if (player.status === 'running' && player.countdown) {
      state.append(' ' + Math.ceil(player.countdown.remainingMs / 1000) + 's');
      if (player.countdown.paused) state.title = '工具执行期间暂停计时';
    }
    const log = node('button', 'text-button', '记录');
    log.setAttribute('aria-label', '查看 ' + player.name + ' 的编程记录');
    log.onclick = () => inspectPlayer(match.id, player);
    controls.append(state, log);
  }
  row.append(controls);
  return row;
}

/** 根据实际报名人数及赛程限制推导按钮、费用提示、轮数和补位说明。 */
function update() {
  const { minPlayers, maxPlayers } = TANK_FORMATS[format];
  const count = roster.length;
  const playing = match?.status === COMPETITION_STATUS.ready && match.progress?.running;
  const running = match?.status === COMPETITION_STATUS.running || playing;
  const cancelled = match?.status === COMPETITION_STATUS.cancelled;
  const valid = count >= minPlayers && count <= maxPlayers;
  const plan = valid ? tankFixtures(format, count, 0, Number(rounds.value)) : [];
  element('settings-title').replaceChildren(icon('trophy'), !match ? '创建比赛' : playing ? '正式赛进行中' : running ? '选手编程中' : cancelled ? '比赛中止' : '参赛程序已就绪');
  element('new').hidden = !match;
  element('new').disabled = busy;
  element('repeat-row').hidden = !currentSeries;
  element('older').disabled = busy || !currentSeries?.previousId;
  element('newer').disabled = busy || !laterSeries.length;
  element('selection').hidden = Boolean(match) || element('actions').hidden;
  element('rules').disabled = busy || running || cancelled;
  for (const button of formats.children) {
    const mode = TANK_FORMATS[button.dataset.value];
    button.disabled = Boolean(match) && (count < mode.minPlayers || count > mode.maxPlayers);
  }
  element('capacity').textContent = count + ' / ' + maxPlayers;
  element('schedule').textContent = valid ? '共 ' + plan.length + ' 局'
    : count < minPlayers ? '至少 ' + minPlayers + ' 名选手' : '请移除 ' + (count - maxPlayers) + ' 名选手';
  const added = new Set(roster.map(user => user.id));
  const available = users.filter(user => !added.has(user.id));
  const full = count >= maxPlayers;
  eligible.replaceChildren(...available.map(player => new Option(player.name, player.id)));
  eligible.disabled = busy || full || !available.length;
  element('add').disabled = eligible.disabled;
  if (!available.length || full) eligible.replaceChildren(new Option(full ? '当前阵容已满' : '没有更多选手'));
  element('empty').textContent = users.length < minPlayers ? '可用选手不足，请管理员为 AI 角色配置模型连接和凭据。' : '';
  element('roster').replaceChildren(...roster.map(seatRow));
  const fillers = plan[0]?.players.filter(i => i < 0).length;
  element('fill').hidden = !fillers;
  if (fillers) element('fill').textContent = '本场 ' + plan[0].players.length / 2 + ' 人一队，由 ' + fillers + ' 辆系统 Bot 补位。';
  element('cost').textContent = match ? cancelled ? '本场未完成，可新建比赛再试。'
    : playing ? '正式比赛由服务器推进，可随时离开。' : running ? '全部选手交卷后即可开赛。' : '可更换赛制和地图，沿用已交程序，不再调用模型。'
    : '显示首选连接，失败时按角色配置切换。编程会产生 API 费用或消耗订阅额度。';
  element('execution').hidden = launch.hidden = Boolean(match);
  launch.disabled = busy || !valid || Boolean(execution.issue);
  launch.textContent = busy ? '正在创建…' : execution.autoPlay ? '开始编程赛' : '开始编程';
  const ready = match?.status === COMPETITION_STATUS.ready && !playing && !busy && valid;
  execution.waiting(ready ? { id: match.id, playback: match.execution?.playback, rematch: Boolean(match.simulation) } : null, launchMatch);
  element('status').textContent = match?.cancellation ? match.cancellation.player + ' 未能交卷，' + match.cancellation.message
    : match?.progress?.error || (playing ? match.progress.playback === 'live' ? '可随时重新观战。' : '正在模拟比赛…' : '');
  selectChoice(recent, match?.id ?? '');
}

/** 切换比赛时使旧轮询失效。地址栏只记录比赛 ID，鉴权仍由服务端执行。 */
function changeView(id) {
  dashboard(null);
  viewer.update();
  viewRevision++;
  clearTimeout(timer);
  clearResult();
  currentSeries = null;
  laterSeries.length = 0;
  element('repeat-seed').checked = false;
  notify();
  const url = new URL(location.href);
  if (id) url.searchParams.set('match', id);
  else url.searchParams.delete('match');
  history.replaceState(null, '', url);
  return viewRevision;
}

/** 成绩页切换既有模拟时同步显示当时的赛制，方便固定种子交叉比较。 */
function showSeries(series) {
  currentSeries = series;
  dashboard({ id: match.id, players: match.players, simulation: series.id, finished: Boolean(series.summary) });
  setRules(series.summary.rules);
  renderResult(match, series);
  element('series-nav').hidden = !series.previousId && !laterSeries.length;
  element('series-time').textContent = new Date(series.createdAt).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  element('seed-label').textContent = '重赛沿用种子 ' + series.seed;
  update();
}

async function earlierSeries() {
  if (!currentSeries?.previousId || busy) return;
  const revision = viewRevision;
  busy = true;
  update();
  try {
    const series = await request('/' + match.id + '/' + API.replays + '/' + currentSeries.previousId + '/' + API.summary);
    if (revision !== viewRevision) return;
    laterSeries.push(currentSeries);
    showSeries(series);
  } catch (error) {
    if (revision === viewRevision) notify(error.message);
  } finally {
    if (revision === viewRevision) {
      busy = false;
      update();
    }
  }
}

const preferences = competitionPreferences('tank-single', () => !match && ({
  ...execution.settings(), ...rules(),
}), ['rules', 'execution']);

function newMatch() {
  changeView();
  match = null;
  roster = [];
  busy = false;
  if (!preferences.restore(saved => {
    if (!Object.hasOwn(TANK_ARENAS, saved.arena) || !Number.isInteger(saved.rounds) || saved.rounds < 1
      || !Object.hasOwn(TANK_FORMATS, saved.format)) throw new Error('旧比赛配置已失效');
    setRules(saved);
    execution.reset(saved);
  })) {
    setRules(defaults);
    execution.reset();
  }
  update();
}

/** 创建任务才启动模型。已有阵容直接交给沙箱，重复点击不重复启动任务。 */
async function launchMatch(playback) {
  if (busy) return;
  const revision = viewRevision;
  busy = true;
  notify();
  update();
  try {
    if (!match) {
      const seats = roster.map(player => ({ aiUserId: player.id, runtime: player.runtime }));
      const { id } = await request('', { ...execution.settings(), seats, rules: rules() });
      if (revision !== viewRevision) return;
      void loadHistory();
      await openMatch(id);
    } else {
      const seed = element('repeat-seed').checked ? currentSeries?.seed : undefined;
      const id = match.id;
      await request('/' + id + '/' + API.replays, { rules: rules(), seed, playback });
      if (revision === viewRevision) await openMatch(id);
    }
  } catch (error) {
    if (revision === viewRevision) notify(error.message);
  } finally {
    if (revision === viewRevision) {
      busy = false;
      update();
    }
  }
}

/** 刷新页面或回到历史记录不重新请求模型。网络暂时失败时只重试只读查询。 */
async function openMatch(id) {
  const revision = changeView(id);
  match = null;
  roster = [];
  const path = '/' + encodeURIComponent(id);
  busy = true;
  update();
  async function poll() {
    let data;
    try { data = await request(path); }
    catch (error) {
      if (revision !== viewRevision) return;
      busy = false;
      update();
      notify(error.message);
      if (match?.id === id && (match.status === COMPETITION_STATUS.running || match.progress?.running)) timer = setTimeout(poll, POLL_MS * 3);
      return;
    }
    if (revision !== viewRevision) return;
    notify();
    busy = false;
    match = data;
    const restart = data.cancellation && !data.simulation && !data.progress?.running && data.status !== COMPETITION_STATUS.running;
    dashboard({ id, players: data.players, restart,
      resume: restart && !data.players.some(p => p.status !== 'completed' && p.countdown?.remainingMs === 0) });
    viewer.update(data.progress?.running && data.progress.playback === 'live' ? MATCH_ROOT + path + '/view' : null);
    roster = data.players;
    setRules(data.simulation?.summary.rules ?? data.rules);
    update();
    if (data.status === COMPETITION_STATUS.running || data.progress?.running) {
      timer = setTimeout(poll, POLL_MS);
      return;
    }
    if (data.simulation) showSeries(data.simulation);
    void loadHistory();
  }
  await poll();
}

/** 由服务器先按游戏和发起人过滤，再分页追加。 */
async function loadHistory(append = false) {
  const revision = ++historyRevision;
  const offset = append ? recent.children.length : 0;
  element('more').disabled = true;
  try {
    const page = await request('/' + API.history + '?' + API.offsetParam + '=' + offset);
    if (revision !== historyRevision) return;
    if (!append) recent.replaceChildren();
    for (const entry of page.matches) {
      const li = node('li');
      const button = node('button', 'history-entry');
      const time = /Z$|[+-]\d\d:\d\d$/.test(entry.createdAt) ? entry.createdAt : entry.createdAt.replace(' ', 'T') + 'Z';
      const stamp = new Date(time).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const status = entry.status === 'ready' ? '已交卷' : entry.status === 'cancelled' ? '已中止' : '编程中';
      button.dataset.value = entry.id;
      const names = node('strong', '', entry.names);
      names.prepend(avatarStack(entry.portraits, entry.playerCount));
      button.append(names, node('span', 'tip', stamp + ' · ' + entry.completedCount + '/' + entry.playerCount + ' ' + status));
      button.onclick = () => {
        if (busy) return;
        void openMatch(entry.id);
        element('settings').scrollIntoView({ block: 'nearest' });
      };
      li.append(button);
      recent.append(li);
    }
    selectChoice(recent, match?.id ?? '');
    element('history-message').textContent = recent.children.length ? '' : '还没有比赛，先选择参赛角色。';
    element('more').hidden = !page.hasMore;
  } catch (error) {
    if (revision === historyRevision) element('history-message').textContent = error.message;
  } finally {
    if (revision === historyRevision) element('more').disabled = false;
  }
}

async function enterLobby(user) {
  preferences.identify(user);
  element('guest').hidden = Boolean(user);
  element('refresh').hidden = element('actions').hidden = !user;
  const id = new URL(location.href).searchParams.get('match');
  if (!user) { update(); return; }
  try {
    const options = await request();
    users = options.aiUsers;
    defaults = options.defaults;
    setRules(defaults);
    void loadHistory();
    if (id) await openMatch(id);
    else newMatch();
  } catch (error) { notify(error.message); }
}

setupTankPage();
for (const [id, config] of Object.entries(TANK_FORMATS)) {
  const button = node('button');
  button.dataset.value = id;
  const range = config.minPlayers === config.maxPlayers ? config.minPlayers : config.minPlayers + '–' + config.maxPlayers;
  button.append(icon(FORM_ICONS[id]), node('strong', '', config.name), node('span', '', range + ' 人'));
  button.onclick = () => { setRules({ ...rules(), format: id }); update(); };
  formats.append(button);
}
for (const [value, name] of Object.entries(TANK_ARENAS)) arena.add(new Option(name, value));
rounds.onchange = update;
element('add').onclick = () => {
  const user = users.find(item => item.id === Number(eligible.value));
  if (!user || roster.some(player => player.id === user.id)) return;
  roster.push({ ...user });
  update();
};
element('login').onclick = () => openAuthDialog();
element('new').onclick = newMatch;
element('older').onclick = earlierSeries;
element('newer').onclick = () => { if (laterSeries.length) showSeries(laterSeries.pop()); };
element('refresh').onclick = () => loadHistory();
element('more').onclick = () => loadHistory(true);
launch.onclick = () => launchMatch();
setRules(defaults);
void initializeUserBar(enterLobby);
const sample = element('api-sample');
sample.parentElement.ontoggle = async () => {
  if (!sample.parentElement.open || sample.textContent) return;
  try {
    const response = await fetch('/scripts/common/games/tank/tank_bot_api.js');
    if (!response.ok) throw new Error();
    sample.textContent = await response.text();
  } catch { sample.textContent = '暂时无法读取接口示例。'; }
};
