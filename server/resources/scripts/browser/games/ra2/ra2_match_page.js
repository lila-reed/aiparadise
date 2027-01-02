import { competitionMetrics } from '../../shared/competition_metrics.js';
import { roundPlayback } from '../../shared/competition_execution.js';
import { avatarStack } from '../../shared/player_card.js';
import { showDraw } from './ra2_draw.js';
import { initializeUserBar } from '../../auth/user-bar.js';
import { bindRa2ServiceSettings } from './ra2_service_settings.js';
import { openAuthDialog } from '../../auth/auth_dialog.js';
import { AGENT_LAB_API as API, COMPETITION_STATUS as STATUS } from '../../../common/agent_lab_protocol.js';
import { RA2_FORMATS, RA2_SERIES, ra2GameCount } from '../../../common/games/ra2/ra2_tournament.js';
import { button, dateTime, element, node, notify, request } from './ra2_ui.js';
import { preferences, execution, editSetup, setOptions, setupRequest, submitting } from './ra2_setup.js';
import { openLabReview, renderPlayers, renderSeries } from './ra2_results.js';
import { liveTable } from './ra2_scoreboard.js';
import { closeGame, liveFollower, gameFeatures, manageBots, playRecording, watchGame } from './ra2_game.js';
import { historyTools } from './ra2_history.js';

const dashboard = competitionMetrics('ra2', request, openMatch, notify, g => {
  const path = '/' + match.id + (g.kind === 'official' ? '/replays/' + simulation.id : '/players/' + g.runId + '/tests') + '/' + g.replayId;
  const names = g.kind === 'official' ? simulation.summary.games[g.index].players.map(i => match.players[i]?.name)
    : [match.players[g.player].name];
  return playRecording(request, path, (g.kind === 'official' ? '正式赛' : '训练赛') + ' · ' + (g.index + 1), names);
});
const roundMode = roundPlayback((id, playback) => request('/' + id + '/playback', { playback }), notify);
let spectator = false;
const POLL_MS = 3000;
const follow = liveFollower(request);
const recent = element('history');
const check = element('check');
const refresh = element('refresh');
const more = element('more');
const later = [];
let loggedIn = false, busy = false, online = false;
let timer, match, simulation;
let view = 0, historyRevision = 0, serviceRevision = 0, seriesRevision = 0;
const records = historyTools(request, loadHistory, () => match, openMatch, () => edit());

/** 历史和比赛详情不要求外部对战服务当前可用。 */
async function checkServer(reset = false) {
  const token = ++serviceRevision;
  check.disabled = true;
  element('online').className = '';
  element('online').textContent = '正在检测…';
  element('service-note').textContent = '正在核对本机服务、地图和内置 Bot。';
  try {
    const options = await request();
    if (token !== serviceRevision) return;
    const { server } = options;
    online = server.available;
    spectator = online && Boolean(server.spectator);
    element('online').textContent = online ? '联机服务在线' : '对战服务不可用';
    element('online').className = online ? 'ok' : 'bad';
    element('service-note').textContent = online ? '端口 ' + server.port + ' · ' + server.maps.length + ' 张地图 · ' +
      server.opponents.length + ' 个内置 Bot' + gameFeatures(server)
      : server.message + '。仍可查阅已归档的战报和录像。';
    setOptions(options, loggedIn);
    if (reset && !match && !element('setup').hidden) editSetup();
  } catch (error) {
    if (token !== serviceRevision) return;
    online = false;
    element('online').textContent = '检测失败';
    element('online').className = 'bad';
    element('service-note').textContent = error.message;
    setOptions(undefined, loggedIn);
  } finally {
    if (token === serviceRevision) {
      check.disabled = false;
      element('rematch').disabled = !online;
      element('resume').disabled = !online;
      element('resume-opening').disabled = !online;
      if (match && !element('match').hidden) showSeriesActions();
    }
  }
}

function highlight() {
  for (const row of recent.children) row.firstChild.setAttribute('aria-current', String(row.dataset.match === match?.id));
}

async function loadHistory(append = false) {
  const token = ++historyRevision;
  const offset = append ? recent.children.length : 0;
  more.disabled = refresh.disabled = true;
  try {
    const page = await request('/' + API.history + '?' + API.offsetParam + '=' + offset + records.query());
    if (token !== historyRevision) return;
    if (!append) { recent.replaceChildren(); records.categories(page.categories); }
    for (const entry of page.matches) {
      const row = node('li');
      row.dataset.match = entry.id;
      const item = button('', () => openMatch(entry.id), '');
      const status = entry.stopped ? '已中止' : entry.live ? '进行中' : entry.status === STATUS.ready ? '已交卷'
        : entry.status === STATUS.running ? '编程中' : '已中止';
      const names = node('strong', '', entry.names);
      names.prepend(avatarStack(entry.portraits, entry.playerCount));
      item.append(names, node('span', 'minor',
        dateTime(entry.createdAt) + ' · ' + entry.completedCount + '/' + entry.playerCount + ' ' + status));
      row.append(item);
      records.decorate(row, entry);
      recent.append(row);
    }
    highlight();
    element('empty').textContent = recent.children.length ? '' : '当前分类下没有比赛。';
    more.hidden = !page.hasMore;
  } catch (error) { if (token === historyRevision) element('empty').textContent = error.message; }
  finally { if (token === historyRevision) more.disabled = refresh.disabled = false; }
}

/** 每次切换比赛都撤销旧计时器，忽略迟到的上一场响应。 */
function changeView(id, setup) {
  closeGame();
  execution.waiting(null);
  element('watch').hidden = element('bots').hidden = true;
  clearTimeout(timer);
  view++;
  seriesRevision++;
  later.length = 0;
  notify();
  element('setup').hidden = !setup;
  element('match').hidden = setup;
  element('results').hidden = true;
  const url = new URL(location.href);
  if (id) url.searchParams.set('match', id);
  else url.searchParams.delete('match');
  history.replaceState(null, '', url);
  if (id !== match?.id) { match = simulation = undefined; }
  highlight();
  return view;
}

function edit(copy = false, locked = false) {
  if (busy) return;
  const original = copy ? match : undefined;
  const rules = original && (simulation?.summary?.rules ?? match.rules);
  changeView(original?.id, true);
  editSetup(original, rules, locked);
  element('setup').scrollIntoView({ block: 'nearest' });
}

function showSeries(value) {
  simulation = value;
  renderSeries(match, value, later.length > 0);
  showSeriesActions();
}

/** 即使续赛在下一局结束前再次中断，原来的赛程仍可继续。 */
function showSeriesActions() {
  const value = simulation;
  dashboard({ id: match.id, players: match.players, simulation: value?.id, finished: value?.summary && !value.incomplete,
    restart: match.cancellation && !match.live && match.status !== STATUS.running && !match.simulation });
  element('resume').hidden = !value?.incomplete || later.length > 0 || Boolean(match.progress?.running) || match.status !== STATUS.ready;
  if (!element('resume').hidden) {
    const { games, rules } = value.summary;
    element('resume').textContent = games.length < ra2GameCount(rules, match.players.length) ?
      '从第 ' + (games.length + 1) + ' 局继续' : '完成赛程结算';
    element('resume').disabled = !online;
  }
  const during = Boolean(match.progress?.running && (match.progress.current || match.progress.editingAfter != null));
  roundMode.render(during || !element('resume').hidden ? match.id : null, during,
    match.progress?.playback ?? value?.summary?.rules?.playback ?? match.rules.playback, match.progress?.nextPlayback, spectator);
  element('results-title').textContent = later.length ? '历史战绩与录像'
    : match.progress?.running && !value?.incomplete ? '上次战绩与录像' : '战绩与录像';
}

async function earlier() {
  if (!simulation?.previousId) return;
  const token = ++seriesRevision;
  element('older').disabled = true;
  try {
    const result = await request('/' + match.id + '/' + API.replays + '/' + simulation.previousId + '/' + API.summary);
    if (token !== seriesRevision) return;
    later.push(simulation);
    showSeries(result);
  } catch (error) {
    if (token === seriesRevision) {
      element('older').disabled = false;
      notify(error.message);
    }
  }
}

function showMatch() {
  const { rules, players, cancellation, progress, status } = match;
  const active = status === STATUS.running;
  const count = players.filter(p => p.status === 'completed').length;
  const state = element('state');
  state.className = cancellation || progress?.error ? 'bad' : 'ok';
  const fixture = progress?.current;
  showDraw(match);
  const currentMap = fixture ? ' · ' + ['第 ' + (fixture.index + 1) + ' 局', fixture.stage,
    fixture.stageIndex != null && '第 ' + fixture.round + ' 轮', fixture.table && '第 ' + fixture.table + ' 场',
    fixture.bracket && fixture.seriesIndex && '第 ' + fixture.seriesIndex + ' 场',
    fixture.swissRecord && fixture.swissRecord + ' 组',
    fixture.bestOf && 'BO' + fixture.bestOf + ' 第 ' + fixture.gameInSeries + ' 局',
    new Set(fixture.teams).size > 2 && new Set(fixture.teams).size + ' 队混战', fixture.map].filter(Boolean).join(' · ') : '';
  const frames = element('frames');
  frames.hidden = !progress?.running || !fixture || !Number.isInteger(progress.tick);
  if (!frames.hidden) {
    frames.max = progress.maxTicks ?? match.maxTurns;
    frames.value = progress.tick;
  }
  if (match.stopped) state.textContent = '发起者已中止比赛，已完成的交卷与录像已保留。';
  else if (cancellation) state.textContent = '比赛中止 · ' + cancellation.player + ' · ' + cancellation.message;
  else if (active) state.textContent = 'AI 编程与训练中 · 已交卷 ' + count + ' / ' + players.length;
  else if (progress?.editingAfter != null) state.textContent = '已完成 ' + progress.editingAfter + ' 局 · 选手正在复盘改稿';
  else if (progress?.running) state.textContent = '正在进行正式赛' + currentMap +
    (frames.hidden ? '' : ' · ' + progress.tick + ' / ' + frames.max + ' 帧');
  else if (progress?.error) state.textContent = '对战中止 · ' + progress.error;
  else if (match.simulation?.incomplete) state.textContent = '赛程未完成。已保留结束场次，可以从中断处继续。';
  else state.textContent = match.simulation ? '比赛已结束' : '全部交卷，可以开赛';
  const archived = Boolean(match.simulation) && !match.simulation.incomplete && !progress?.running;
  element('match-title').textContent = match.title || (archived ? '整届比赛复盘' : '比赛进度');
  element('stop').hidden = !match.live;
  const canResume = !match.live && !active && !match.simulation && cancellation;
  const expired = players.some(p => p.status !== 'completed' && p.countdown?.remainingMs === 0);
  element('resume-opening').hidden = !canResume || expired;
  element('resume-opening').disabled = !online;
  if (canResume) {
    state.textContent += expired ? ' 有选手已超时且没有有效提交，无法续编。'
      : ' 可从各席位剩余时间继续，保留草稿、录像和有效提交。仅未交卷选手会重新调用模型。';
  }
  element('match-info').textContent = ['报名时', dateTime(match.createdAt),
    rules.stages ? rules.stages.length + ' 个阶段' : RA2_FORMATS[rules.format].name + RA2_SERIES[rules.series],
    (rules.stages ? '至多 ' : '') + ra2GameCount(rules, players.length) + ' 局',
    new Set(rules.stages?.flatMap(s => s.maps) ?? rules.maps).size + ' 张地图'].join(' · ');
  element('live-stats').replaceChildren(...(progress?.running && fixture
    ? [liveTable(progress.stats, fixture.players.map(i => players[i].name), fixture.players.map(i => players[i]))] : []));
  const waiting = status === STATUS.ready && !match.live && !match.simulation && !progress?.running && !match.stopped;
  execution.waiting(waiting ? { id: match.id, playback: rules.playback } : null, playback => launch(undefined, playback));
  element('rematch').hidden = status !== STATUS.ready || Boolean(progress?.running) || match.live || waiting;
  element('rematch').disabled = !online;
  element('rematch').textContent = !match.simulation && !progress?.error ? '开始正式赛' : '用原提交重赛';
  element('watch').hidden = !progress?.running || !progress.broadcast;
  if (!progress?.running || progress.playback === 'live') {
    follow(match.id, progress?.broadcast, fixture?.players.map(i => players[i].name));
  }
  element('bots').hidden = !count;
  element('copy').disabled = active;
  renderPlayers(match);
  highlight();
  const latest = match.simulation;
  if (!later.length && (simulation?.id !== latest?.id || simulation?.incomplete !== latest?.incomplete ||
    simulation?.summary?.games.length !== latest?.summary?.games.length || element('results').hidden)) showSeries(latest);
  else showSeriesActions();
  if (later.length) later[0] = latest;
  return active || progress?.running || match.live;
}

async function openMatch(id) {
  if (busy || !loggedIn) return;
  const token = changeView(id, false);
  element('state').textContent = '正在读取比赛…';
  element('current-draw').hidden = true;
  element('live-stats').replaceChildren();
  element('frames').hidden = true;
  element('match-info').textContent = '';
  element('players').replaceChildren();
  element('revision-list').replaceChildren();
  delete element('revision-list').dataset.key;
  element('stop').hidden = true;
  delete element('players').dataset.match;
  element('copy').disabled = true;
  element('rematch').hidden = true;
  element('resume').hidden = true;
  element('resume-opening').hidden = true;
  roundMode.render(null);
  dashboard(null);
  element('match').scrollIntoView({ block: 'nearest' });
  async function poll() {
    try {
      const data = await request('/' + encodeURIComponent(id));
      if (token !== view) return;
      notify();
      const previous = match?.status;
      const live = match?.live;
      match = data;
      if (previous !== match.status || live !== match.live) void loadHistory();
      if (showMatch()) timer = setTimeout(poll, match.progress?.playback === 'live' && !match.progress.broadcast ? 1200 : POLL_MS);
    } catch (error) {
      if (token !== view) return;
      notify(error.message);
      if (match) timer = setTimeout(poll, POLL_MS * 2);
      else element('state').textContent = '未能读取这场比赛。';
    }
  }
  await poll();
}

async function launch(resumeId, playback) {
  const submission = resumeId ? { rematch: true, body: { resumeId, playback: roundMode.value() } }
    : playback ? { rematch: true, body: { start: true, playback } } : setupRequest();
  if (!submission || busy) return;
  notify();
  const token = view;
  busy = true;
  if (resumeId) element('resume').disabled = true;
  submitting(true);
  let id;
  try {
    const path = submission.rematch ? '/' + match.id + '/' + API.replays : '';
    const created = await request(path, submission.body);
    id = submission.rematch ? match.id : created.id;
  } catch (error) {
    if (token === view) {
      notify(error.message);
      void checkServer();
    }
  } finally {
    busy = false;
    submitting(false);
    if (resumeId) element('resume').disabled = !online;
  }
  if (id && token === view) await openMatch(id);
}

async function enter(user) {
  closeGame();
  const params = new URL(location.href).searchParams;
  const id = params.get('match');
  preferences.identify(user);
  loggedIn = Boolean(user);
  void bindRa2ServiceSettings(user, () => checkServer());
  serviceRevision++;
  historyRevision++;
  seriesRevision++;
  later.length = 0;
  clearTimeout(timer);
  view++;
  recent.replaceChildren();
  records.reset();
  more.hidden = true;
  refresh.disabled = check.disabled = !loggedIn;
  match = simulation = undefined;
  notify();
  element('players').replaceChildren();
  for (const id of ['games', 'standings', 'live-stats', 'totals', 'phase-picker', 'phase-detail', 'match-info']) {
    element(id).replaceChildren();
  }
  delete element('phase-picker').dataset.series;
  delete element('players').dataset.match;
  element('match').hidden = element('results').hidden = true;
  element('setup').hidden = false;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  setOptions(undefined, loggedIn);
  editSetup();
  if (!loggedIn) {
    element('online').textContent = '等待登录';
    element('online').className = '';
    element('service-note').textContent = '登录后检测本机 ra2remake 服务。';
    element('empty').textContent = '登录后查看历史比赛。';
    return;
  }
  void checkServer(!id);
  if (id) await openMatch(id);
  else {
    if (params.has('run') && params.has('replay')) void openLabReview(params.get('run'), params.get('replay'));
    await loadHistory();
  }
}

element('login').onclick = () => openAuthDialog();
element('new').onclick = () => edit();
element('copy').onclick = () => edit(true);
element('bots').onclick = () => manageBots(request, match.id);
element('watch').onclick = () => {
  const { current, broadcast } = match.progress;
  if (broadcast) watchGame(request, match.id, broadcast, current.players.map(index => match.players[index].name));
};
element('rematch').onclick = () => edit(true, true);
element('back').onclick = () => openMatch(match.id);
element('launch').onclick = () => launch();
element('resume').onclick = () => launch(simulation.id);
element('resume-opening').onclick = async () => {
  const id = match.id, token = view;
  const resume = element('resume-opening');
  resume.disabled = true;
  try {
    await request('/' + id + '/resume-opening', {});
    if (view === token) await openMatch(id);
  } catch (error) {
    if (view === token) { notify(error.message); resume.disabled = !online; }
  }
};
element('older').onclick = earlier;
element('newer').onclick = () => { seriesRevision++; if (later.length) showSeries(later.pop()); };
check.onclick = () => checkServer();
refresh.onclick = () => loadHistory();
more.onclick = () => loadHistory(true);
editSetup();
void initializeUserBar(enter);
