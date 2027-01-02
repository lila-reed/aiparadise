import { competitionMetrics } from '../shared/competition_metrics.js';
import { roundPlayback } from '../shared/competition_execution.js';
import { avatarStack } from '../shared/player_card.js';
import { initializeUserBar } from '../auth/user-bar.js';
import { openAuthDialog } from '../auth/auth_dialog.js';
import { DEFAULT_TRAINING_CONCURRENCY } from '../../common/games/shared/competition_execution.js';
import { PARTNER_LABELS } from '../../common/games/shared/tournament_draw.js';
import { STAGE_SYSTEMS } from '../../common/games/shared/tournament_stages.js';
import { archive, base, block, branch, button, dateText, download, el, game, maps, node, notice, person, request, stateLabel,
  tank, title, unit, timeoutLabels } from './ui.js';
import { localSpectator } from './spectator.js';
import { preferences, execution, prepareSetup } from './setup.js';
import { exhibition, gameTable, playerWork, scores } from './results.js';
import { jumpMovie, playMovie, stopMovie } from './playback.js';

const dashboard = competitionMetrics(game, request, openMatch, notice, g => showReview({ replayId: g.replayId, from: 1 }));
const viewer = localSpectator(tank);
const inProgress = status => !['paused', 'finished', 'ready'].includes(status);
const POLL_MS = 1200;
const GAME_POLL_MS = 650;
const main = el('report');
const modeButtons = [...main.querySelectorAll('[data-mode]')];
const clipType = el('kind'), focus = el('focus-player');
let data, match, timer, activeMovie;
let display = 'scores', stage = null, player = 0, cursor = null;
let revision = 0, listing = 0;
let attempts = 0;

function reportUrl(id) {
  if (archive) return;
  const url = new URL(location.href);
  if (!id || (url.searchParams.has('match') && url.searchParams.get('match') !== id)) url.hash = '';
  url.searchParams.set('game', game);
  if (id) url.searchParams.set('match', id);
  else url.searchParams.delete('match');
  history.replaceState(null, '', url);
}

/** 定位只使用本届的公开局号和物理帧号，不把凭据或文件路径写入链接。 */
function clipUrl(clip, type, run, from) {
  const prefix = run ? run.version + '-T' : type === 'friendly' ? 'F' : 'G';
  const hash = '#' + prefix + (clip.index + 1) + (from > 1 ? '@' + from : '');
  if (location.hash !== hash) history.replaceState(null, '', hash);
}

function openClipUrl() {
  const ref = /^#(?:(S\d+-P\d+(?:-R\d+)?)-T|([GF]))(\d+)(?:@(\d+))?$/.exec(location.hash);
  if (!ref || !match) return;
  const index = Number(ref[3]) - 1;
  const type = ref[1] ? 'training' : ref[2] === 'G' ? 'official' : 'friendly';
  const run = ref[1] && match.runs.find(r => r.version === ref[1] && r.tests.some(t => t.index === index));
  const clip = ref[1] ? run?.tests.find(t => t.index === index) : (type === 'official' ? match.games : match.exhibitions)[index];
  if (!clip) return;
  stage = clip.stageIndex;
  cursor = null;
  focus.value = run ? String(run.player) : '';
  renderHeader();
  void showClip(clip, type, run, Math.min(clip.tick, Number(ref[4]) || 1));
}
window.addEventListener('hashchange', openClipUrl);

function renderHistory() {
  const history = el('history');
  history.replaceChildren(...data.matches.map(item => {
    const btn = button('', () => openMatch(item.id), 'archive-entry');
    const label = stateLabel[item.live || !inProgress(item.status) ? item.status : 'paused'];
    btn.setAttribute('aria-current', String(match?.id === item.id));
    const names = node('small', 'dim', item.players.join(' · '));
    names.prepend(avatarStack(item.portraits?.length ? item.portraits : item.players.map(name => ({ name })), item.players.length));
    btn.append(block('section-heading', node('span', 'dim', dateText(item.createdAt)), node('span', 'small-state', label)),
      node('b', '', item.name), names);
    return btn;
  }));
  if (!data.matches.length) history.append(node('p', 'hint', '开赛后可在这里查看进度和往届存档。'));
  el('more').hidden = !data.hasMore;
}

async function loadHistory(more = false) {
  const version = ++listing;
  try {
    const page = await request(more ? '?offset=' + data.matches.length : '');
    if (version !== listing) return;
    if (more) page.matches = [...data.matches, ...page.matches];
    data = page;
    renderHistory();
    return true;
  } catch (error) {
    if (version === listing) notice(error.message);
    return false;
  }
}

const roundMode = roundPlayback((id, playback) => request('/' + id + '/playback', { playback }), notice);

function reset() {
  roundMode.render(null);
  dashboard(null);
  viewer.update();
  execution.waiting(null);
  clearTimeout(timer);
  stopMovie(true);
  if (el('source').open) el('source').close();
  notice();
  match = activeMovie = undefined;
  stage = cursor = null;
  player = attempts = 0;
  display = 'scores';
  clipType.value = 'official';
  main.hidden = el('setup').hidden = true;
  el('loading').hidden = true;
  return ++revision;
}

function setup(template) {
  reset();
  reportUrl(null);
  prepareSetup(data, id => { void loadHistory(); return openMatch(id); }, template);
  el('setup').hidden = false;
  renderHistory();
}

function changeMode(name) {
  if (display === 'video' && name !== display) {
    stopMovie();
    history.replaceState(null, '', location.href.split('#')[0]);
  }
  display = name;
  for (const btn of modeButtons) {
    const selected = btn.dataset.mode === name;
    btn.setAttribute('aria-pressed', String(selected));
    el(btn.dataset.mode).hidden = !selected;
  }
  if (display === 'scores') {
    scores(match, stage, cursor, n => { cursor = n; changeMode('scores'); }, inspect, showClip);
  } else if (display === 'bots') {
    playerWork(match, stage, player, next => { player = next; changeMode('bots'); }, showTrainings, showReview);
  } else if (display === 'play') {
    exhibition(match, async (id, result) => {
      if (match?.id !== id) return;
      await poll(id, revision);
      if (match?.id !== id) return;
      stage = null;
      clipType.value = 'friendly';
      focus.value = '';
      renderHeader();
      showClip(result, 'friendly');
    });
  }
}

function inspect(index, at) {
  player = index;
  stage = at;
  cursor = null;
  renderHeader();
  renderClips();
  changeMode('bots');
}

function showTrainings(run, clip = run.tests[0]) {
  stage = run.stage;
  cursor = null;
  clipType.value = 'training';
  focus.value = String(run.player);
  renderHeader();
  showClip(clip, 'training', run);
}

function showReview(action) {
  const official = match.games.find(g => g.replayId === action.replayId);
  const run = match.runs.find(r => r.tests.some(t => t.replayId === action.replayId));
  const clip = official || run?.tests.find(t => t.replayId === action.replayId);
  if (!clip) return;
  stage = clip.stageIndex;
  cursor = null;
  const seat = action.seat && action.seat <= clip.players.length ? action.seat - 1 : Math.max(0, clip.players.indexOf(player));
  const from = action.from || Math.max(1, (clip.stats[seat].survival || 1) - (tank ? 60 : 8));
  focus.value = run ? String(run.player) : '';
  renderHeader();
  showClip(clip, official ? 'official' : 'training', run, from);
}

function roundTitle(clip, type, run) {
  const prefix = 'S' + (clip.stageIndex + 1);
  if (type === 'training') return prefix + ' · ' + person(match, run.player) + (run.afterRound ? ' · 第 ' + run.afterRound + ' 轮后' : '') + ' · 第 ' + clip.batch + ' 批 ' +
    (run.tests.filter(t => t.batch === clip.batch).indexOf(clip) + 1) + ' 局';
  if (type === 'friendly') return '自由对战 · 第 ' + (clip.index + 1) + ' 局';
  return [prefix, branch[clip.bracket], clip.group && clip.group + ' 组', '第 ' + clip.round + ' 轮',
    clip.table && clip.table + ' 桌'].filter(Boolean).join(' · ');
}

async function showClip(clip, type, run, from) {
  if (!clip) return;
  clipType.value = type;
  if (focus.value && !clip.players.includes(Number(focus.value))) focus.value = '';
  activeMovie = clip.replayId;
  clipUrl(clip, type, run, from);
  changeMode('video');
  renderClips();
  const results = gameTable(match, clip, type === 'friendly', frame => {
    clipUrl(clip, type, run, frame);
    jumpMovie(frame);
    revealMovie();
  });
  await playMovie(match.id, clip, roundTitle(clip, type, run), results, from);
  if (activeMovie !== clip.replayId || display !== 'video') return;
  revealMovie();
}

function revealMovie() {
  const top = el('video').getBoundingClientRect().top;
  if (top < 0 || top > window.innerHeight * .18) {
    document.querySelector('.viewer-switch').scrollIntoView({ block: 'start', behavior: 'instant' });
  }
}

function renderClips() {
  const list = el('clips');
  const type = clipType.value;
  const player = focus.value === '' ? null : Number(focus.value);
  const included = c => stage === null || c.stageIndex === stage;
  const items = type === 'training' ? match.runs.flatMap(run => {
    if (player !== null && run.player !== player) return [];
    return run.tests.filter(included).map(clip => ({ clip, run }));
  }).sort((a, b) => b.clip.createdAt.localeCompare(a.clip.createdAt)) :
    (type === 'friendly' ? match.exhibitions : match.games)
      .filter(clip => included(clip) && (player === null || clip.players.includes(player))).map(clip => ({ clip }));
  el('clip-count').textContent = items.length + ' 局';
  const scroll = list.scrollTop;
  list.replaceChildren(...items.map(({ clip, run }) => {
    const btn = button('', () => showClip(clip, type, run), 'clip');
    btn.setAttribute('aria-current', String(activeMovie === clip.replayId));
    const winner = clip.players.filter((_, i) => clip.teams[i] === clip.winnerTeam).map(p => person(match, p)).join(' / ');
    const label = run ? '第 ' + clip.ranks[clip.seat] + ' 名 · ' + clip.hash.slice(0, 7) : winner ? winner + ' 胜' : '平局';
    const roster = clip.players.map((p, i) => person(match, p) + (run && p >= 0 && i !== clip.seat ? ' ' + clip.versions[i] : '')).join(' / ');
    const names = node('small', 'dim', item.players.join(' · '));
    names.prepend(avatarStack(item.portraits?.length ? item.portraits : item.players.map(name => ({ name })), item.players.length));
    btn.append(block('section-heading', node('b', '', roundTitle(clip, type, run)), node('span', 'play-icon', '▶')),
      node('small', 'dim', roster), block('section-heading', node('span', 'result', label),
        node('span', 'dim', maps[clip.map] + ' · ' + clip.tick + unit)));
    return btn;
  }));
  list.scrollTop = scroll;
  if (!items.length) list.append(node('p', 'hint empty-clips', '暂无符合条件的录像。每局结束后即可播放。'));
}

function renderHeader() {
  dashboard({ id: match.id, players: match.entrants, finished: match.status === 'finished', offline: archive,
    restart: !archive && match.status === 'paused' && !match.stage && !match.startedAt && !match.games.length });
  const live = inProgress(match.status);
  el('live-state').textContent = stateLabel[match.status];
  el('live-state').classList.toggle('pulsing', live);
  el('stamp').textContent = dateText(match.createdAt) + ' · ' + match.entrants.length + ' 位选手 · 种子 ' + match.seed;
  el('match-title').textContent = match.name;
  el('stop-match').hidden = Boolean(archive) || !live;
  el('resume').hidden = match.status !== 'paused' || Boolean(match.resumeIssue);
  el('clone').hidden = Boolean(archive) || live;
  el('portable').hidden = Boolean(archive) || match.status !== 'finished';
  const strip = el('phase-strip');
  const options = ['全程', ...match.stages.map((s, i) => s.name ?? '第 ' + (i + 1) + ' 阶段')];
  strip.replaceChildren(...options.map((label, i) => {
    const index = i ? i - 1 : null;
    const item = button('', () => {
      if (stage === index) return;
      stage = index;
      cursor = null;
      activeMovie = undefined;
      stopMovie(true);
      renderHeader();
      renderClips();
      changeMode(display === 'video' ? 'scores' : display);
    }, 'phase-button');
    const s = match.stages[index];
    item.append(node('b', '', label), node('small', '', i ?
      STAGE_SYSTEMS[s.system] + (s.skipOpening ? ' · 沿用交卷' : ' · ' + s.minutes + ' 分钟') : (match.scoring === 'sum' ? '累计积分' : '末阶段定名次')));
    item.setAttribute('aria-pressed', String(stage === index));
    item.disabled = index !== null && index > match.stage;
    if (live && match.stage === index) item.classList.add('current-phase');
    return item;
  }));
  const s = match.stages[stage ?? match.stage];
  const names = s.maps.map(id => maps[id]).join('、');
  const points = s.melee ? '并列取较低分 · ' + (s.placementPoints?.join(' / ') || '每领先一队积 1 分') : '胜 3 / 平 1 / 负 0';
  const info = [stage === null ? (match.status === 'finished' ? '共 ' + match.stages.length + ' 个阶段' : '当前第 ' + (match.stage + 1) + ' 阶段') : '',
    s.teamSize === 1 ? s.melee ? '个人混战' : '单挑' : s.teamSize + ' 人组队' + (s.melee ? '混战' : '对阵'),
    s.partnerMode && PARTNER_LABELS[s.partnerMode], s.gamesPerRound && '每轮 ' + s.gamesPerRound + ' 场',
    s.intermission && '每 ' + s.intermission.every + ' 轮改稿 ' + s.intermission.minutes + ' 分钟',
    match.playback === 'live' ? '实时观战' : '快速模拟', '训练并发上限 ' + (match.trainingConcurrency ?? DEFAULT_TRAINING_CONCURRENCY) + ' 局',
    names, !tank && s.maps.includes('board') && s.rules.width + ' × ' + s.rules.height,
    '单局 ' + (s.turnLimit ?? match.maxTurns) + ' ' + unit, timeoutLabels[s.timeoutRule ?? 'native'],
    s.swissWinsRequired && s.rounds + ' 轮 · ' + s.swissWinsRequired + ' 胜晋级 / ' + s.swissWinsRequired + ' 负淘汰',
    s.advance && '前 ' + s.advance + ' 人晋级', points].filter(Boolean);
  el('stage-note').textContent = info.join(' · ');
}

async function poll(id, view, first = false) {
  if (view !== revision) return;
  clearTimeout(timer);
  try {
    const latest = await request('/' + id);
    if (view !== revision) return;
    const wasLive = match && inProgress(match.status);
    match = latest;
    const running = match.status === 'playing' || match.status === 'coding' && match.games.length > 0;
    roundMode.render(!archive && (running || match.status === 'paused' && !match.resumeIssue) ? id : null, running,
      match.playback, running ? match.nextPlayback : undefined);
    execution.waiting(!archive && match.status === 'ready' ? match : null, playback => resume({ playback }));
    viewer.update(!archive && match.status === 'playing' && match.playback === 'live' ? base + '/' + id + '/view' : null);
    attempts = 0;
    el('loading').hidden = true;
    main.hidden = false;
    notice(match.resumeIssue || match.error || '');
    if (first) {
      focus.replaceChildren(new Option('全部选手', ''), ...match.entrants.map((e, i) => new Option(e.name, i)));
      renderHistory();
    }
    renderHeader();
    renderClips();
    if (display !== 'video') changeMode(display);
    if (inProgress(match.status)) {
      timer = setTimeout(() => poll(id, view), match.status === 'playing' ? GAME_POLL_MS : POLL_MS);
    }
    else if (wasLive) void loadHistory();
  } catch (error) {
    if (view !== revision) return;
    el('loading').hidden = true;
    notice(error.message);
    if (!first && ++attempts < 6) timer = setTimeout(() => poll(id, view), POLL_MS * attempts);
  }
}

async function openMatch(id) {
  const view = reset();
  reportUrl(id);
  el('loading').hidden = false;
  await poll(id, view, true);
  if (view === revision) openClipUrl();
}

for (const item of modeButtons) item.onclick = () => {
  if (item.dataset.mode === 'video' && !activeMovie && el('clips').querySelector('button')) el('clips').querySelector('button').click();
  else changeMode(item.dataset.mode);
};
clipType.onchange = focus.onchange = renderClips;
el('create').onclick = () => setup();
el('clone').onclick = () => setup(match);
el('refresh').onclick = async () => {
  await loadHistory();
  if (match) void poll(match.id, revision);
};
el('more').onclick = () => loadHistory(true);
el('stop-match').onclick = async () => {
  const id = match.id;
  if (!confirm('暂停整届比赛并停止所有选手 Agent？已完成的对局和交卷会保留。')) return;
  el('stop-match').disabled = true;
  try {
    await request('/' + id + '/stop', {});
    if (match?.id === id) await openMatch(id);
    void loadHistory();
  } catch (error) { notice(error.message); }
  finally { el('stop-match').disabled = false; }
};
el('resume').onclick = () => resume({ playback: roundMode.value() });
async function resume(options) {
  const id = match.id;
  el('resume').disabled = true;
  try {
    await request('/' + id + '/resume', options);
    if (match?.id === id) await openMatch(id);
  } catch (error) { notice(error.message); }
  finally { el('resume').disabled = false; }
}
el('export').onclick = () => download(match, game + '-report-' + match.id + '.json');
el('portable').onclick = async () => {
  const btn = el('portable'), id = match.id;
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = '正在打包全部录像…';
  try {
    const response = await fetch(base + '/' + id + '/archive', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    if (!response.ok) throw new Error((await response.json()).error || '生成复盘文件失败');
    const link = node('a');
    link.href = URL.createObjectURL(await response.blob());
    link.download = 'arena-' + game + '-' + id + '.html';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch (error) { notice(error.message); }
  finally { btn.disabled = false; btn.textContent = original; }
};
el('login').onclick = () => openAuthDialog();
if (archive) {
  document.body.dataset.game = game;
  document.body.classList.add('offline');
  el('layout').hidden = false;
  el('arena-title').textContent = title + ' · 离线复盘';
  document.title = archive.report.name + ' · 离线复盘';
  data = { matches: [archive.report] };
  void openMatch(archive.report.id);
} else void initializeUserBar(async user => {
  preferences.identify(user);
  el('guest').hidden = Boolean(user);
  el('layout').hidden = !user;
  if (!user || !await loadHistory()) return;
  const id = new URL(location.href).searchParams.get('match') || data.matches[0]?.id;
  if (id) await openMatch(id);
  else setup();
});
