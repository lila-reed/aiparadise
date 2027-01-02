import { playerLabel } from '../../shared/player_card.js';
import { RA2_COUNTRIES, RA2_REPLAY_EXTENSION, RA2_RESULT } from '../../../common/games/ra2/ra2_protocol.js';
import { timeoutReport } from './ra2_rule_editor.js';
import { cupGameNumber, cupStandings } from '../../../common/games/ra2/ra2_cup.js';
import { button, choose, clock, CUP_ROOT, dateTime, element, node, requestCup, table, teamBadge } from './ra2_ui.js';
import { liveTable, scoreboard } from './ra2_scoreboard.js';
import { playRecording, showSource, watchGame } from './ra2_game.js';

export const STAGES = { L1: '第一轮', L2: '第二轮', G1: 'G1', G2: 'G2', G3: 'G3', F: '决赛' };
const STATUS = { ready: '等待开赛', coding: '编程中', playing: '比赛中', paused: '已中断', resuming: '正在核对存档', finished: '已完赛' };
const PLACES = ['冠军', '亚军', '季军', '第四名'];
const ROLE = { G1: '败者组首轮', G2: '胜者组', G3: '败者组决赛', F: '冠军争夺战' };
const place = (seat) => seat === 'left' ? '左' : '右';
const duration = ms => clock(Math.ceil(ms / 1000));
function teamProfile(cup, index, size = 'sm') {
  const entry = cup.entrants?.[index];
  return playerLabel(entry && { ...entry, model: cup.runs.findLast(run => run.team === index && run.model)?.model },
    'ra2', cup.names[index], size);
}

const pair = (cup, teams) => teams.map(t => cup.names[t]).join('  vs  ');

/** 直播和历史录像用同一局号，平局后的重赛单独标注次数。 */
function gameTitle(cup, stage, index) {
  const { gameNumber, rematch } = cupGameNumber(stage, index, cup.games);
  return '第 ' + gameNumber + ' 局' + (rematch ? ' · 第 ' + rematch + ' 次重赛' : '');
}

/** 选边偏好对应每个选边回合，在对方优先的一局仍由己方决定左右站位。 */
function planLabel(plan) {
  const choices = plan.picks === 'top' ? '上' : plan.picks === 'bottom' ? '下' : plan.picks.replaceAll('T', '上').replaceAll('B', '下');
  return '上边靠' + place(plan.topSeat) + '，下边靠' + place(plan.bottomSeat) + ' · 选边 ' + choices;
}

/** 训练对手标签仅映射到昵称和历史阶段。 */
function sparring(cup, key) {
  if (key === 'adaptive') return cup.names[3];
  const [stage, number] = key.split('-');
  return cup.names[Number(number) - 1] + '（' + STAGES[stage] + '版）';
}

function runItem(cup, r, openTests) {
  const row = node('li');
  const header = node('div', 'row');
  const identity = node('div', 'links');
  identity.append(teamBadge(r.team * 2, 2), teamProfile(cup, r.team, 'md'));
  const time = r.remainingMs ?? r.limitSeconds * 1000;
  const status = r.status === 'failed' ? '未交卷' : r.timedOut ? '到期取最后提交' : r.status === 'finished' || r.finalized ? '已交卷'
    : r.status === 'queued' ? '排队中' : r.paused ? '训练中 · 暂停计时' : '编程中';
  const info = node('div', 'links');
  info.append(node('span', r.paused ? 'simulating' : 'minor', status + ' · 剩余'), node('span', 'time', duration(time)));
  if (r.tests.length) info.append(button('训练 ' + r.tests.length + ' 局', () => openTests(r)));
  header.append(identity, info);
  const timing = '净用时 ' + clock(r.limitSeconds - Math.ceil(time / 1000)) + ' · 模拟停表 ' + duration(r.pausedMs ?? 0);
  row.append(header, node('p', 'hint', [r.model, planLabel(r.plan), timing].filter(Boolean).join(' · ')));
  if (r.previousAttempt) row.append(node('p', 'hint', '上次会话未确认交卷，已按原剩余时间续接。'));
  if (r.paused) {
    const progress = r.training?.map(item =>
      (item.side === 'top' ? '上边' : '下边') + (item.finished ? '已结束' : ' ' + item.tick + ' 帧')).join(' · ');
    row.append(node('p', 'hint', '陪练队伍　' + sparring(cup, r.plan.opponent) + ' · ' + (progress || '等候对战与录像')));
  }
  if (r.status === 'finished') {
    const detail = r.hash === r.inherited ? '沿用上轮版本' : r.inherited ? '已更新版本' : '首次交卷';
    row.append(node('p', 'hint', detail + ' · ' + r.hash.slice(0, 10)));
    info.append(button('查看 Bot', () => showSource(requestCup, '/' + cup.id + '/players/' + r.id + '/source',
      cup.names[r.team] + ' · ' + STAGES[r.stage] + '交卷')));
  }
  if (r.error) row.append(node('p', 'hint bad', r.error));
  return row;
}

/** 进度、实时净剩余时间及全赛程的最终名次。 */
export function renderProgress(cup, jump, openTests, selected) {
  const finished = cup.status === 'finished';
  const rounds = Object.entries(STAGES);
  const activeIndex = rounds.findIndex(([id]) => id === cup.stage);
  const items = rounds.map(([id, title], index) => {
    const row = node('li');
    const item = button(title, () => jump(id), finished || index < activeIndex ? 'done' : '');
    if (index === activeIndex && !finished) item.setAttribute('aria-current', 'true');
    item.setAttribute('aria-pressed', String(id === selected));
    item.disabled = index > activeIndex;
    row.append(item);
    return row;
  });
  element('stages').replaceChildren(...items);
  element('state').textContent = (finished ? '杯赛' : STAGES[cup.stage] + ' · ') + STATUS[cup.status];
  element('status-detail').textContent = cup.error || [
    dateTime(cup.createdAt) + ' 开赛', cup.mods?.length ? cup.mods.join('、') : '原版', '正式赛 ' + cup.games.length + ' 局',
    '训练 ' + cup.runs.reduce((n, r) => n + r.tests.length, 0) + ' 局', '赛程种子 ' + cup.seed,
  ].join(' · ');
  element('status-detail').classList.toggle('bad', Boolean(cup.error));
  element('resume').hidden = cup.status !== 'paused';
  element('podium').hidden = !finished;
  element('podium').replaceChildren(...(cup.podium ?? []).map((team, i) => {
    const row = node('li', '', PLACES[i]);
    row.append(teamProfile(cup, team, 'md'));
    return row;
  }));
  const active = node('ol');
  for (const current of cup.active) {
    const row = node('li');
    const bar = node('progress');
    bar.max = cup.maxTicks;
    bar.value = current.tick;
    bar.setAttribute('aria-label', '已运行帧数与上限');
    row.append(node('span', '', gameTitle(cup, cup.stage, current.index) + '　' + pair(cup, current.teams)),
      node('span', 'minor', '　上边 ' + cup.names[current.top] + ' · ' + current.tick + ' 帧'));
    const names = current.teams.flatMap(team => [team === 3 ? '强力 Bot' : cup.names[team], '强力 Bot']);
    if (current.broadcast) {
      row.append(button('实时观战', () => watchGame(requestCup, cup.id, current.broadcast, names), 'link watch'));
    }
    row.append(bar, liveTable(current.stats, names, current.teams.flatMap(team => [cup.entrants?.[team], null])));
    active.append(row);
  }
  element('active').replaceChildren(active);
  const scope = selected ? STAGES[selected] : finished ? '全届最终' : '累计';
  const names = cup.names.flatMap((name, i) => i === 3 ? ['双强力 A', '双强力 B'] : [name, name + '的队友']);
  const games = cup.games.filter(g => !selected || g.stage === selected).map(g => ({
    ...g, players: g.teams.flatMap(t => [2 * t, 2 * t + 1]), teams: g.roster.map(s => s.team),
  }));
  const path = g => '/' + cup.id + '/replays/' + g.replayId;
  const totals = element('cup-totals');
  const key = [cup.id, selected, games.length, scope].join('/');
  if (totals.dataset.key !== key) {
    totals.dataset.key = key;
    totals.replaceChildren(scoreboard(scope + ' · 正式赛个人统计', games, names, requestCup, path,
      id => games.some(g => g.players.includes(id)), cup.names.flatMap((_, i) => [cup.entrants?.[i], null])));
  }
  element('progress-title').textContent = cup.title || (finished ? '整届杯赛复盘' : '杯赛进度');
  const stage = selected || cup.stage;
  element('coding-title').textContent = STAGES[stage] + ' · 编程记录';
  element('latest').hidden = !selected;
  element('latest').textContent = finished ? '查看全届统计' : '返回当前赛段';
  const runs = cup.runs.filter(r => r.stage === stage).sort((a, b) => a.team - b.team);
  element('coding').replaceChildren(...runs.map(r => runItem(cup, r, openTests)));
}

/** 联赛用时以游戏时钟为准；不将淘汰赛的胜负纳入联赛排名。 */
export function renderStandings(cup, scope = '') {
  const league = cup.games.filter(g => g.stage.startsWith('L'));
  element('rankings').hidden = !league.length;
  const tabs = element('rank-scope');
  for (const tab of tabs.children) tab.disabled = !!tab.dataset.value && !league.some(g => g.stage === tab.dataset.value);
  choose(tabs, scope);
  const games = scope ? league.filter(g => g.stage === scope) : league;
  const standings = scope ? cupStandings(games, cup.seed) : cup.standings;
  element('league-count').textContent = scope ? STAGES[scope] + ' ' + games.length + ' / 6 局 · 单轮战绩仅供复盘，淘汰赛按总排名排位。'
    : '双循环合计 ' + games.length + ' / 12 局';
  const time = t => t == null ? '—' : clock(t);
  const tied = s => standings.some(o => o.team !== s.team && o.wins === s.wins && o.losses === s.losses);
  const rows = standings.map(s => [
    s.rank, teamProfile(cup, s.team), s.wins + ' / ' + s.losses + ' / ' + s.draws, tied(s) ? s.h2hWins + ' / ' + s.h2hLosses : '—',
    time(s.avgWin), time(s.avgLoss), s.difference == null ? '—' : (s.difference > 0 ? '+' : '') + s.difference.toFixed(2),
  ]);
  const grid = table(['排名', '队伍', '胜 / 负 / 平', '组内胜 / 负', '平均胜时', '平均负时', '差值（秒）'], rows);
  element('standings').replaceChildren(grid);
  element('bracket').replaceChildren(...cup.series.map(series => {
    const card = node('div', 'tie');
    const draws = series.draws ? ' · ' + series.draws + ' 局平' : '';
    card.append(node('h3', '', STAGES[series.stage] + ' · ' + ROLE[series.stage] + draws));
    for (const [i, team] of series.teams.entries()) {
      const row = node('div', 'row' + (series.winner === team ? ' winner' : ''));
      row.append(node('span', '', cup.names[team] + (series.picker === team ? ' · 选边' : '')), node('b', '', series.wins[i]));
      card.append(row);
    }
    return card;
  }));
}

/** 复盘的名称始终与录像席位顺序一致，AI 编号不能当作固定的上边或下边。 */
function labels(cup, game) {
  const team = index => index === 3 ? '强力 A' : cup.names[index];
  const partner = index => index === 3 ? '强力 B' : cup.names[index] + '的队友';
  return game.teams.flatMap(index => [team(index), partner(index)]);
}

/** 将官方赛事和私人训练分开展示，胜负始终相对所选队伍。 */
export function recordings(cup, training, stage, selected, outcome) {
  const all = training ? cup.runs.flatMap(run => run.tests.map(t => ({ ...t, team: run.team, stage: run.stage }))) : cup.games;
  return all.filter(item => {
    if (stage && item.stage !== stage) return false;
    if (selected === -1) return true;
    if (training ? item.team !== selected : !item.teams.includes(selected)) return false;
    if (!outcome) return true;
    const result = training ? item.result : item.winner === null ? RA2_RESULT.draw
      : item.winner === selected ? RA2_RESULT.win : RA2_RESULT.loss;
    return result === outcome;
  });
}

export function recordingItem(cup, item, training, openReview) {
  const { stage, replayId } = item;
  const summary = training ? item.summary : item;
  const row = node('li');
  const header = node('div', 'row');
  const names = training ? [cup.names[item.team], '强力队友', sparring(cup, item.opponent), '对方强力'] : labels(cup, item);
  const title = training ? '训练 ' + item.batch + ' · ' + names[0] + ' vs ' + names[2]
    : gameTitle(cup, stage, item.index) + ' · ' + pair(cup, item.teams);
  const result = training ? item.result : item.winner === null ? '平局' : cup.names[item.winner] + ' 胜';
  const state = result === '负' ? ' loss' : result.startsWith('平') ? ' draw' : '';
  const path = '/' + cup.id + '/replays/' + replayId;
  const actions = node('div', 'links');
  const link = node('a', 'link', '下载录像 ↓');
  link.href = CUP_ROOT + path;
  link.download = 'ra2-' + replayId + RA2_REPLAY_EXTENSION;
  actions.append(node('span', 'cup-result' + state, result),
    button('播放录像', () => playRecording(requestCup, path, title, names), 'link play-film'), button('查看复盘', () => openReview(path, names, title)), link);
  header.append(node('strong', '', STAGES[stage] + ' · ' + title), actions);
  const info = [duration(summary.tick / summary.tickRate * 1000)];
  if (training) info.push(item.side === 'top' ? '己方在上' : '己方在下', '版本 ' + item.hash.slice(0, 8));
  else {
    info.push('上边 ' + cup.names[item.top]);
    if (item.picker !== null) info.push(cup.names[item.picker] + ' 选边');
  }
  if (summary.reason === 'bot-error') info.push('Bot 运行故障');
  if (summary.reason === 'time-limit') info.push(timeoutReport(summary));
  const seats = summary.roster.map(s => (s.position + 1) + ' 号位 ' + (RA2_COUNTRIES[s.country] ?? s.country));
  info.push(seats.slice(0, 2).join(' + ') + ' vs ' + seats.slice(2).join(' + '));
  row.append(header, node('p', 'hint', info.join(' · ')));
  return row;
}
