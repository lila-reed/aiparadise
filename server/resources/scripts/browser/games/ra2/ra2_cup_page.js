import { competitionMetrics } from '../../shared/competition_metrics.js';
import { avatarStack, playerAvatar } from '../../shared/player_card.js';
import { initializeUserBar } from '../../auth/user-bar.js';
import { bindRa2ServiceSettings } from './ra2_service_settings.js';
import { openAuthDialog } from '../../auth/auth_dialog.js';
import { RA2_CUP_MAP, RA2_RESULT } from '../../../common/games/ra2/ra2_protocol.js';
import { button, choose, dateTime, element, node, notify, request, requestCup, teamBadge } from './ra2_ui.js';
import { renderRa2Review } from './ra2_review.js';
import { executionControls } from '../../shared/competition_execution.js';
import { closeGame, liveFollower, gameFeatures, manageBots, playRecording } from './ra2_game.js';
import { scoreboard } from './ra2_scoreboard.js';
import { modPicker } from './ra2_stage_editor.js';
import { STAGES, recordings, recordingItem, renderProgress, renderStandings } from './ra2_cup_view.js';
import { historyTools } from './ra2_history.js';
import { matchFields } from './ra2_rule_editor.js';

const dashboard = competitionMetrics('ra2', requestCup, openCup, notify, g => {
  const teams = current.games[g.index]?.teams;
  const names = g.kind === 'official' ? teams.flatMap(t => [current.names[t], '强力 Bot']) : [current.names[g.player]];
  return playRecording(requestCup, '/' + current.id + '/replays/' + g.replayId, '杯赛录像', names);
});
const POLL_MS = 3000;
const execution = executionControls(validate);
const follow = liveFollower(requestCup);
const CUP_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const RUNNERS = { mastra: 'Mastra', codex: 'Codex' };
const ENTRY_COUNT = 3;
const round = element('round'), team = element('team'), outcome = element('outcome');
const historyList = element('history'), launch = element('launch'), review = element('review');
let users = [], seats = [], loggedIn = false, available = false, busy = false, training = false;
let rankScope = '', mods = [], catalog = [];
function renderMods() {
  element('mods').replaceChildren(modPicker(catalog, mods, next => { mods = next; renderMods(); }));
}
let current, timer, view = 0, inventory = 0, listing = 0, reviewing = 0, recordKey;
const limits = { timeoutRule: 'draw' };
const records = historyTools(requestCup, loadHistory, () => current, openCup, () => { current = undefined; signup(); });
element('cup-limits').append(matchFields(limits, validate));

function control(label, options, initial, change) {
  const select = node('select');
  select.setAttribute('aria-label', label);
  for (const [value, text] of options) select.add(new Option(text, value));
  select.value = String(initial ?? '');
  select.title = select.selectedOptions[0]?.text ?? label;
  select.onchange = () => { select.title = select.selectedOptions[0]?.text ?? label; change(select.value); };
  return select;
}

function validate() {
  const invalid = !loggedIn ? '登录后选择 AI 和模型。'
    : execution.issue ? execution.issue
    : element('cup-limits').querySelector(':invalid') ? '请填写 1 至 120 的整数分钟。'
    : !available ? '需要本机对战服务、强力 Bot 和超级大麻烦地图。'
    : seats.length !== ENTRY_COUNT || seats.some(s => !users.some(u => u.id === s.aiUserId && u.models[s.runtime]))
      ? '请为三支队伍选择可用的 AI 和模型。'
      : new Set(seats.map(s => s.aiUserId)).size !== ENTRY_COUNT ? '三位 AI 必须是不同账号。' : '';
  element('issue').textContent = invalid || '三位 AI 将同时开始首轮编程。';
  element('issue').classList.toggle('bad', Boolean(loggedIn && invalid));
  launch.textContent = execution.autoPlay ? '开始杯赛' : '开始编程';
  launch.hidden = !loggedIn;
  element('login').hidden = loggedIn;
  launch.disabled = busy || Boolean(invalid);
  element('resume').disabled = !available || busy;
  return !invalid;
}

/** 重检服务时保留已选择的账号，仅在首次进入时填入三个不同账号。 */
function renderEntries() {
  const rows = seats.map((seat, index) => {
    const row = node('li');
    const name = '第 ' + (index + 1) + ' 队';
    const identities = [['', '选择 AI'], ...users.map(u => [u.id, u.name])];
    const identity = control(name + '选手', identities, seat.aiUserId, value => {
      seat.aiUserId = Number(value) || undefined;
      seat.runtime = users.find(u => u.id === seat.aiUserId)?.runtime;
      renderEntries();
    });
    const selected = users.find(u => u.id === seat.aiUserId);
    const routes = Object.entries(selected?.models ?? {}).map(([id, model]) => [id, RUNNERS[id] + ' · ' + model]);
    const route = control(name + '运行时', routes.length ? routes : [['', '选择模型']], seat.runtime, value => {
      seat.runtime = value;
      validate();
    });
    identity.disabled = !users.length || busy;
    route.disabled = !routes.length || busy;
    const entry = node('div', 'pc-field');
    if (selected) entry.append(playerAvatar({ ...selected, get runtime() { return seat.runtime; } }, 'ra2'));
    entry.append(identity);
    row.append(teamBadge(index * 2, 2), entry, route, node('span', 'partner', '＋ 强力 Bot'));
    return row;
  });
  const last = node('li');
  last.append(teamBadge(6, 2), node('strong', '', '双强力队'), node('span', 'partner', '强力 Bot × 2'));
  element('entrants').replaceChildren(...rows, last);
  validate();
}

async function check() {
  const revision = ++inventory;
  element('check').disabled = true;
  element('online').className = '';
  element('online').textContent = '正在检测…';
  available = false;
  validate();
  try {
    const { server, aiUsers } = await request();
    if (revision !== inventory) return;
    available = server.available && server.maps.some(m => m.id === RA2_CUP_MAP && m.players === 4) && server.opponents.includes('adaptive');
    element('online').textContent = available ? '联机服务在线' : '杯赛服务不可用';
    element('online').className = available ? 'ok' : 'bad';
    element('service-note').textContent = available ? '端口 ' + server.port + ' · 地图和强力 Bot 已就绪' + gameFeatures(server)
      : (server.available ? '需要超级大麻烦地图与强力 Bot。' : server.message) + ' 历史录像仍可查看。';
    execution.service({ ...server, available });
    users = aiUsers;
    catalog = server.mods ?? [];
    mods = mods.filter(id => catalog.some(m => m.id === id));
    renderMods();
    if (!seats.some(s => s.aiUserId)) seats = seats.map((_, i) => ({ aiUserId: users[i]?.id, runtime: users[i]?.runtime }));
  } catch (error) {
    if (revision !== inventory) return;
    element('online').className = 'bad';
    execution.service();
    element('online').textContent = '检测失败';
    element('service-note').textContent = error.message;
  } finally {
    if (revision === inventory) { element('check').disabled = false; renderEntries(); }
  }
}

function highlight() {
  for (const row of historyList.children) row.firstChild.setAttribute('aria-current', String(row.dataset.cup === current?.id));
}

async function loadHistory(append = false) {
  const revision = ++listing;
  const offset = append ? historyList.children.length : 0;
  element('refresh').disabled = element('more').disabled = true;
  try {
    const result = await requestCup('?offset=' + offset + records.query());
    if (revision !== listing) return;
    if (!append) { historyList.replaceChildren(); records.categories(result.categories); }
    for (const cup of result.cups) {
      const row = node('li');
      row.dataset.cup = cup.id;
      const link = button('', () => openCup(cup.id), '');
      const state = cup.finished ? '已完赛' : cup.ready ? '等待开赛' : cup.stage ? STAGES[cup.stage] + (cup.live ? '进行中' : '已中断') : '';
      const names = node('strong', '', cup.names.join('、'));
      names.prepend(avatarStack(cup.portraits));
      link.append(names, node('span', 'minor', dateTime(cup.createdAt) + ' · ' + state));
      row.append(link);
      records.decorate(row, cup);
      historyList.append(row);
    }
    highlight();
    element('empty').textContent = historyList.children.length ? '' : '还没有组队杯赛。';
    element('more').hidden = !result.hasMore;
  } catch (error) { if (revision === listing) element('empty').textContent = error.message; }
  finally { if (revision === listing) element('refresh').disabled = element('more').disabled = false; }
}

async function openReview(path, names, title) {
  const revision = ++reviewing;
  const container = element('review-content');
  container.textContent = '正在读取录像…';
  element('review-title').textContent = title;
  review.showModal();
  try {
    const report = await requestCup(path + '?review=1');
    if (revision === reviewing) renderRa2Review(container, names, report);
  } catch (error) { if (revision === reviewing) container.textContent = error.message; }
}

/** 轮询时保留筛选、焦点和正在查看的录像。 */
function showGames() {
  const key = JSON.stringify([current.id, current.games.length, current.runs.reduce((n, r) => n + r.tests.length, 0),
    training, team.value, outcome.value, round.value]);
  if (recordKey === key) return;
  recordKey = key;
  const items = recordings(current, training, round.value, Number(team.value), outcome.value);
  const totals = element('training-totals');
  if (training) {
    const games = items.map(({ summary, replayId, team }) => ({
      ...summary, replayId, players: [team, -1, -1, -1], teams: summary.roster.map(s => s.team),
    }));
    totals.replaceChildren(scoreboard('筛选内的训练赛 · 参赛选手', games, current.names, requestCup,
      g => '/' + current.id + '/replays/' + g.replayId, id => games.some(g => g.players[0] === id)));
  } else totals.replaceChildren();
  element('recordings').replaceChildren(...items.map(item => recordingItem(current, item, training, openReview)));
  element('count').textContent = items.length ? '共 ' + items.length + ' 局' : '当前筛选下暂无已结束的对局。';
  choose(element('types'), training ? 'training' : 'official');
}

function selectFilter(tests, stage, index = -1) {
  training = tests;
  round.value = stage;
  team.value = String(index);
  outcome.value = '';
  outcome.disabled = index === -1;
  showProgress();
  showGames();
  if (tests) element('replays').scrollIntoView({ block: 'start' });
}

function showProgress() {
  renderProgress(current, stage => selectFilter(false, stage), run => selectFilter(true, run.stage, run.team), round.value);
}

function showCup(cup) {
  if (current?.id !== cup.id) {
    rankScope = '';
    team.replaceChildren(new Option('全部队伍', '-1'), ...cup.names.map((name, i) => new Option(name, i)));
    round.value = outcome.value = '';
    outcome.disabled = true;
    training = false;
    delete element('cup-totals').dataset.key;
  }
  current = cup;
  dashboard({ id: cup.id, players: cup.entrants, finished: cup.status === 'finished',
    restart: cup.status === 'paused' && cup.stage === 'L1' && !cup.startedAt && !cup.games.length });
  execution.waiting(cup.status === 'ready' && !cup.live ? cup : null, playback => start(true, playback));
  if (!cup.live || cup.playback === 'live') {
    const game = cup.active.find(item => item.broadcast);
    follow(cup.id, game?.broadcast, game?.teams.flatMap(t => [cup.names[t], '强力 Bot']));
  }
  element('stop').hidden = !cup.live;
  element('bots').hidden = !cup.games.length;
  element('setup').hidden = true;
  element('progress').hidden = element('replays').hidden = false;
  showProgress();
  renderStandings(cup, rankScope);
  showGames();
  highlight();
}

function setUrl(id) {
  const url = new URL(location.href);
  if (id) url.searchParams.set('cup', id);
  else url.searchParams.delete('cup');
  history.replaceState(null, '', url);
}

async function openCup(id) {
  closeGame();
  if (!CUP_ID.test(id)) { notify('杯赛编号无效'); return; }
  clearTimeout(timer);
  const revision = ++view;
  notify();
  async function poll() {
    try {
      const cup = await requestCup('/' + id);
      if (revision !== view) return;
      setUrl(id);
      showCup(cup);
      notify();
      if (cup.status === 'finished' || cup.status === 'paused' || cup.status === 'ready' && !cup.live) { void loadHistory(); return; }
    } catch (error) {
      if (revision !== view) return;
      notify(error.message);
      if (current?.id !== id) return;
    }
    timer = setTimeout(poll, POLL_MS);
  }
  await poll();
}

/** 服务端驱动赛程。切换到报名页只停止该浏览器的轮询。 */
function signup() {
  dashboard(null);
  closeGame();
  ++view;
  clearTimeout(timer);
  notify();
  setUrl();
  element('back').hidden = !current;
  element('setup').hidden = false;
  for (const id of ['progress', 'rankings', 'replays']) element(id).hidden = true;
  renderEntries();
}

async function start(resume = false, playback) {
  if (busy || !available || (!resume && !validate())) return;
  const revision = view;
  busy = true;
  renderEntries();
  notify();
  try {
    const { id } = await requestCup(resume ? '/' + current.id + '/resume' : '', resume ? { playback }
      : { seats, mods, ...limits, ...execution.rules(), autoPlay: execution.autoPlay });
    if (revision !== view) return;
    await openCup(id);
    void loadHistory();
  } catch (error) { if (revision === view) notify(error.message); }
  finally { busy = false; renderEntries(); }
}

function enter(user) {
  const id = new URL(location.href).searchParams.get('cup');
  loggedIn = Boolean(user);
  void bindRa2ServiceSettings(user, () => check());
  execution.service();
  execution.reset();
  mods = []; catalog = []; renderMods();
  ++inventory;
  ++listing;
  ++reviewing;
  review.close();
  users = [];
  seats = Array.from({ length: ENTRY_COUNT }, () => ({}));
  historyList.replaceChildren();
  records.reset();
  for (const target of ['stages', 'state', 'status-detail', 'podium', 'active', 'coding', 'standings', 'bracket', 'recordings', 'team', 'cup-totals', 'training-totals']) {
    element(target).replaceChildren();
  }
  recordKey = undefined;
  current = undefined;
  available = false;
  element('check').disabled = element('refresh').disabled = !loggedIn;
  element('more').hidden = true;
  signup();
  if (id) setUrl(id);
  if (!loggedIn) {
    element('empty').textContent = '登录后查看历次杯赛。';
    element('online').className = '';
    element('online').textContent = '等待登录';
    element('service-note').textContent = '登录后检测本机服务和指定地图。';
    return;
  }
  void check();
  void loadHistory();
  if (id) void openCup(id);
}

for (const [key, name] of [['', '总排名'], ['L1', '第一轮'], ['L2', '第二轮']]) {
  const item = button(name, () => { rankScope = key; renderStandings(current, rankScope); }, '');
  item.dataset.value = key;
  element('rank-scope').append(item);
}
for (const [key, name] of [['official', '正式赛'], ['training', '训练赛']]) {
  const item = button(name, () => { training = key === 'training'; showGames(); }, '');
  item.dataset.value = key;
  element('types').append(item);
}
round.add(new Option('全部赛段', ''));
for (const [id, title] of Object.entries(STAGES)) round.add(new Option(title, id));
outcome.add(new Option('所有结果', ''));
for (const value of Object.values(RA2_RESULT)) outcome.add(new Option(value, value));
team.onchange = () => {
  outcome.disabled = team.value === '-1';
  if (outcome.disabled) outcome.value = '';
  showGames();
};
round.onchange = () => { showProgress(); showGames(); };
outcome.onchange = showGames;
element('latest').onclick = () => selectFilter(false, '');
element('close').onclick = () => review.close();
review.onclose = () => { ++reviewing; element('review-content').replaceChildren(); };
element('check').onclick = check;
element('refresh').onclick = () => loadHistory();
element('more').onclick = () => loadHistory(true);
element('login').onclick = () => openAuthDialog();
element('new').onclick = signup;
element('back').onclick = () => openCup(current.id);
element('resume').onclick = () => start(true);
element('bots').onclick = () => manageBots(requestCup, current.id);
launch.onclick = () => start();
void initializeUserBar(enter);
