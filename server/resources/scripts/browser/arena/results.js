import { playerAvatar, playerLabel } from '../shared/player_card.js';
import { drawCard, drawRounds } from '../shared/tournament_draw.js';
import { arenaStandings } from '../../common/games/shared/arena.js';
import { teamPlacements } from '../../common/games/shared/tournament_melee.js';
import { stagedUpcoming } from '../../common/games/shared/tournament_stages.js';
import { MAX_MATCH_SEED } from '../../common/match_protocol.js';
import { standingsPlot } from './standings_plot.js';
import { archive, block, branch, button, capacity, clock, dateText, detail, el, game, input, linkBlob, maps, node, notice, person, request,
  select, stateLabel, tank, unit, versionLabel, timeoutLabels } from './ui.js';

const actionText = { candidate: '保存草稿', submission: '有效提交', 'tool-call': '工具', 'tool-error': '工具提示',
  final: '本轮总结', finalized: '交卷', 'model-retry': '重试' };
const toolNames = {
  get_game_spec: '查阅规则', get_remaining_time: '查询时间', arena_guide: '查阅战术手册', list_arena_games: '查看历史比赛',
  test_bot: '模拟训练', set_sparring: '更换陪练', read_arena_replay: '分析录像', read_bot: '读取自己的草稿',
  repeat_arena_batch: '安排同场复测',
  save_bot: '保存代码', edit_bot: '局部改稿', submit_bot: '提交 Bot', finalize_bot: '确认交卷', rollback_submission: '回滚版本',
  list_submissions: '查看版本列表', compare_submissions: '比较版本', read_submission: '读取提交',
};

function table(columns, rows, cls = '') {
  const grid = node('table', 'rankings ' + cls);
  const header = grid.createTHead().insertRow();
  for (const column of columns) {
    const th = node('th', '', column);
    th.scope = 'col';
    header.append(th);
  }
  const body = grid.createTBody();
  for (const cells of rows) {
    const row = body.insertRow();
    for (const value of cells) {
      const cell = row.insertCell();
      if (value instanceof Node) cell.append(value);
      else cell.textContent = String(value);
    }
  }
  return block('table-wrap', grid);
}

function competitor(match, player) {
  const entry = match.entrants[player];
  return entry && { ...entry, model: match.runs.findLast(r => r.player === player && r.model)?.model };
}

function rank(value) { return node('span', 'rank rank-' + value, value); }
const metric = (name, value) => block('metric', node('span', 'dim', name), node('strong', '', value));
const mean = (value, n) => n ? (value / n).toFixed(1) : '—';

const outcomes = {
  survived: '存活', botFailed: '运行失败', wallCollision: '撞墙', bodyCollision: '撞蛇身',
  headCollision: '撞头', healthDepleted: '体力耗尽', selfHit: '反弹自伤', allyHit: '友军误伤', enemyHit: '敌方击中',
};

function outcome(clip, seat) {
  const event = clip.highlights?.[seat];
  const label = outcomes[event?.reason] || (clip.stats[seat].alive ? '存活' : '出局');
  return event?.ricochets && event.reason !== 'selfHit' ? label + ' · 反弹' + event.ricochets : label;
}

function moment(clip, seat, jump) {
  const highlight = clip.highlights?.[seat];
  const at = tank ? highlight?.firstShot : highlight?.lastBean;
  if (!at) return highlight ? (tank ? '未开火' : '未吃豆') : '—';
  return button('▶ ' + at, () => jump(Math.max(1, at - (tank ? 24 : 4))), 'text-link key-moment');
}

function ending(clip, seat, jump) {
  const last = clip.stats[seat].survival;
  const event = clip.highlights?.[seat];
  const text = '▶ ' + outcome(clip, seat);
  const link = button(text, () => jump(Math.max(1, last - (tank ? 60 : 8))), 'text-link key-moment');
  link.title = event?.shooterSeat ? '发射座位 ' + event.shooterSeat + ' · 反弹 ' + event.ricochets + ' 次' : '回放出局或终局前的片段';
  return link;
}

export function gameTable(match, clip, friendly, jump) {
  const points = teamPlacements(clip, friendly ? undefined : match.stages[clip.stageIndex].placementPoints);
  const multiple = new Set(clip.teams).size < clip.teams.length;
  const ordered = clip.players.map((player, i) => ({ player, seat: i, place: points.get(clip.teams[i]) }))
    .sort((a, b) => a.place.rank - b.place.rank);
  const rows = ordered.map(({ player, seat, place }) => {
    const stats = clip.stats[seat];
    return [rank(place.rank), playerLabel(competitor(match, player), game), clip.versions[seat] === 'system' ? '系统' : clip.versions[seat] === 'draft' ? '草稿' : clip.versions[seat],
      ...(multiple ? [clip.teams[seat]] : []), ...(friendly ? [] : [place.points]),
      stats.kills, ...(tank ? [stats.shots] : [stats.beans, stats.length]), stats.survival,
      moment(clip, seat, jump), ending(clip, seat, jump)];
  });
  const failures = Object.entries(clip.botFailures ?? {}).map(([id, reason]) => node('p', 'invalid', id + ' · ' + String(reason).slice(0, 260)));
  const summary = block('game-summary', table(['名次', '选手', '版本', ...(multiple ? ['队'] : []), ...(friendly ? [] : ['积分']),
    '击杀', ...(tank ? ['开火'] : ['吃豆', '蛇长']), '存活' + unit, tank ? '首发帧' : '末次吃豆', '终局片段'], rows), ...failures);
  if (clip.stopReason === 'timeout') {
    const rule = match.stages[clip.stageIndex].timeoutRule ?? 'native';
    const values = clip.timeoutScores?.map((n, i) => (i + 1) + ' 队 ' + n).join(' / ');
    summary.prepend(node('p', 'hint', ['已达单局上限', timeoutLabels[rule], values].filter(Boolean).join(' · ')));
  }
  const basis = friendly && match.games.find(g => g.stageIndex === clip.stageIndex && g.map === clip.map && g.seed === clip.seed
    && g.teams.length === clip.teams.length && g.teams.every((t, i) => t === clip.teams[i]));
  if (basis) {
    const delta = n => n > 0 ? '+' + n : String(n);
    summary.append(node('h3', '', '与正式局 G' + (basis.index + 1) + ' 同场对照'),
      table(['座位', '原版本', '复测版本', '名次', '击杀变化', '存活变化（' + unit + '）'], clip.stats.map((s, i) => [
        i + 1, basis.versions[i], clip.versions[i], basis.ranks[i] + ' → ' + clip.ranks[i],
        delta(s.kills - basis.stats[i].kills), delta(s.survival - basis.stats[i].survival),
      ])));
  }
  return summary;
}

function liveCards(match, stage, inspect) {
  const roster = match.tables[stage]?.rows.flatMap(row => row.players) ?? [];
  return block('seat-progress', ...roster.sort((a, b) => a - b).map(player => {
    const r = match.runs.findLast(run => run.player === player && run.stage === stage);
    const label = r?.status === 'finished' ? sealedLabel(r) : stateLabel[r?.status] || '待开始';
    const line = r?.training ? '训练 ' + r.training.batch + ' · 第 ' + r.training.game + ' 局' :
      r?.paused ? '等待模拟' : r?.actions.at(-1)?.type === 'tool-call' ? toolNames[r.actions.at(-1).text] : undefined;
    const left = r?.remainingMs ?? match.stages[stage].minutes * 60000;
    const item = button('', () => inspect(player, stage), 'seat-card');
    item.append(block('section-heading', playerLabel(competitor(match, player), game, undefined, 'md', false), node('span', 'tag', label)),
      node('span', 'model-name', r?.model ?? match.entrants[player].runtime),
      block('section-heading', node('span', '', line || (r?.tests.length ?? 0) + ' 局训练'),
        node('time', '', (r?.paused ? '停表 ' : '') + clock(left))));
    if (r?.training?.live) {
      const { tick, stats } = r.training.live;
      const mine = stats[r.training.seat];
      item.append(node('small', 'dim', tick + unit + ' · ' + mine.kills + ' 击杀 · ' + (tank ? mine.shots + ' 次开火' : mine.beans + ' 豆')));
    }
    return item;
  }));
}

function sealedLabel(run) {
  if (run.carried) return '沿用上次交卷';
  return run.timedOut ? '到时封存' : run.finalized ? '已交卷' : '取末次提交';
}

function ongoing(match) {
  const { players, map, round, index, live } = match.active;
  const panel = block('arena-box', block('section-heading', node('h3', '', '正式赛 · 第 ' + (index + 1) + ' 局'),
    node('span', 'tag pulsing', live ? live.tick + ' / ' + (match.stages[match.active.stageIndex].turnLimit ?? match.maxTurns) + ' ' + unit : '准备中')),
    node('p', 'hint', maps[map] + ' · 第 ' + round + ' 轮 · 对局结束后计分并开放录像'));
  panel.append(table(['选手', '状态', '击杀', ...(tank ? ['开火'] : ['吃豆', '蛇长', '体力']), '存活' + unit],
    players.map((p, seat) => {
      const s = live?.stats[seat];
      return [playerLabel(competitor(match, p), game), s ? s.alive ? '存活' : '出局' : '入场', s?.kills ?? 0,
        ...(tank ? [s?.shots ?? 0] : [s?.beans ?? 0, s?.length ?? '—', s?.health ?? '—']), s?.survival ?? 0];
    })));
  return panel;
}

/** 把确定的未赛对阵和已赛录像放在同一签表，回看较早的局次时也不提前透露赛果。 */
function schedule(match, stage, past, games, play, expanded, showHistory) {
  const next = stagedUpcoming(match.stages, match.entrants.length, match.seed, past, capacity, true)
    .filter(g => g.stageIndex === stage);
  const rows = [...games, ...next].map(g => {
    const label = 'G' + (g.index + 1);
    const teams = [...new Set(g.teams)].map(team =>
      g.players.filter((_, i) => g.teams[i] === team).map(p => person(match, p)).join(' + '));
    const slot = ['S' + (g.stageIndex + 1), branch[g.bracket], g.group && g.group + ' 组',
      '第 ' + g.round + ' 轮', g.table && g.table + ' 桌', g.swissRecord && g.swissRecord + ' 组',
      g.bestOf && '第 ' + g.seriesIndex + ' 场 BO' + g.bestOf + ' · 第 ' + g.gameInSeries + ' 局'].filter(Boolean).join(' · ');
    const state = g.replayId ? (g.winnerTeam == null ? '平局' : teams[g.winnerTeam - 1] + ' 胜') + (g.stopReason === 'timeout' ? ' · 超时' : '')
      : match.active?.index === g.index ? '比赛中' : '待赛';
    return [g.replayId ? button('▶ ' + label, () => play(g, 'official'), 'text-link') : label,
      slot, maps[g.map], node('span', 'draw-roster', teams.join(' / ')), state];
  });
  const content = table(['场次', '轮次', '地图', '按出生位排列', '结果'], rows, 'draw-table');
  const label = '赛程与对阵 · ' + games.length + ' 局已结算' + (next.length ? ' · 已排定 ' + next.length + ' 局' : '');
  const box = detail(label, content, expanded ?? !games.length);
  box.className = 'draw';
  if (next.length && ['single', 'double', 'swiss'].includes(match.stages[stage].system)) {
    box.append(node('p', 'hint', '后续对阵按已完成的赛果生成。'));
  }
  const rounds = drawRounds(games);
  const parts = [];
  const current = next[0];
  if (current?.draw) {
    const key = current.stageIndex + '/' + current.round;
    const same = next.filter(g => g.round === current.round);
    const group = [...(rounds.get(key) ?? []), ...same];
    parts.push(drawCard(group, match.entrants, match.active?.index === current.index ? current : null));
  }
  if (rounds.size) {
    const history = detail('历轮抽签记录 · ' + rounds.size + ' 轮', block('draw-history'), showHistory);
    history.className = 'draw-log';
    const populate = () => {
      if (!history.open || history.lastChild.childElementCount) return;
      for (const group of rounds.values()) history.lastChild.append(drawCard(group, match.entrants));
    };
    history.ontoggle = populate;
    populate();
    parts.push(history);
  }
  return block('schedule', ...parts, box);
}

/** 复盘按选定局次截断正式结果，以当时的签表重算积分和晋级。 */
export function scores(match, selected, cursor, change, inspect, play) {
  const area = el('scores');
  const expanded = area.querySelector('.draw')?.open;
  const showHistory = area.querySelector('.draw-log')?.open;
  const set = match.games.filter(g => selected === null || g.stageIndex === selected);
  const through = Math.min(cursor ?? set.length, set.length);
  const games = set.slice(0, through);
  const stage = selected ?? (cursor === null ? match.stage : games.at(-1)?.stageIndex ?? 0);
  const past = selected === null ? games : match.games.filter(g => g.stageIndex < stage).concat(games);
  const { tables, totals } = arenaStandings(match.stages, match.entrants.length, match.seed, past, capacity, match.scoring, stage);
  const phase = match.stages[stage];
  const rows = selected === null ? totals.map(t => ({ ...t, players: [t.player], score: t.kills })) : tables[stage].rows;
  const count = games.reduce((n, g) => n + g.scores.reduce((s, kills) => s + kills, 0), 0);
  const programs = match.runs.filter(r => selected === null ? r.stage <= stage : r.stage === stage);
  const training = programs.reduce((n, r) => n + r.tests.length, 0);
  const total = selected === null && !['finished', 'paused'].includes(match.status) ? match.limit : set.length;
  area.replaceChildren(block('metrics', metric('正式赛', through + ' / ' + total), metric('训练赛', training),
    metric('总击杀', count), metric('有效版本', new Set(programs.flatMap(r => r.actions.filter(a => a.type === 'submission').map(a => a.hash))).size)));
  if (match.active && stage === match.active.stageIndex && cursor === null) area.append(ongoing(match));
  const heading = node('h3', '', selected === null ? '总排名' : '阶段排名');
  const board = block('arena-box', block('section-heading', heading, node('small', 'dim',
    phase.swissWinsRequired ? '半数晋级 · 晋级者按负场升序，同负场并列' : selected === null && match.scoring === 'last' ? '末阶段定名次 · 全程累计数据' : '积分 · 胜场 · 击杀')));
  const swiss = Boolean(phase.swissWinsRequired) || (selected !== null && phase.system === 'swiss' && phase.roundRules);
  const records = new Map();
  if (swiss && selected === null) {
    for (const row of tables[stage]?.rows ?? []) for (const player of row.players) records.set(player, row);
  }
  const group = selected !== null && phase.system === 'groups';
  if (set.length) {
    const progress = node('input');
    progress.type = 'range';
    progress.min = 0;
    progress.max = set.length;
    progress.value = through;
    progress.setAttribute('aria-label', '复盘至第几局正式赛');
    const label = node('output', '', '第 ' + through + ' 局后');
    progress.oninput = () => { label.textContent = '第 ' + progress.value + ' 局后'; };
    progress.onchange = () => change(Number(progress.value) === set.length ? null : Number(progress.value));
    const watch = button('播放该局', () => play(games.at(-1), 'official'), 'light');
    watch.disabled = !games.length;
    board.append(block('history-range', node('span', 'dim', '逐局复盘'), progress, label, watch));
  }
  const body = rows.map(r => {
    const who = block('players-in-row', ...r.players.map(p => block('pc-label', playerAvatar(competitor(match, p), game), button(person(match, p), () => inspect(p, selected), 'text-link'))));
    const record = selected === null ? records.get(r.player) : r;
    if (record?.qualified && (phase.swissWinsRequired || stage < match.stages.length - 1)) who.append(node('small', 'tag', '晋级'));
    if (selected !== null && r.out) who.append(node('small', 'dim', '第 ' + r.out + ' 轮出局'));
    if (swiss && record?.swissLosses >= phase.swissWinsRequired) who.append(node('small', 'tag', '淘汰'));
    return [rank(r.rank), ...(swiss ? [record ? record.swissWins + '-' + record.swissLosses : '—'] : []), ...(group ? [r.group + ' 组 · ' + r.groupRank] : []), who, node('b', 'points', r.points),
      r.played, r.wins, r.draws, r.losses, r.score, ...(selected === null ? [] : [r.byes])];
  });
  board.append(table(['名次', ...(swiss ? ['大场战绩'] : []), ...(group ? ['组内'] : []), '选手', '积分', '对局', '胜', '平', '负', '击杀',
    ...(selected === null ? [] : ['轮空'])], body));
  if (!games.length) board.append(node('p', 'hint', '尚无正式赛果，当前顺序仅供参考。'));
  board.append(schedule(match, stage, past, games, play, expanded, showHistory));
  const progressPanel = block('arena-box', block('section-heading', node('h3', '', '编程进度'),
    node('small', 'dim', '第 ' + (stage + 1) + ' 阶段 · 剩余时间')), liveCards(match, stage, inspect));
  const coding = match.status === 'coding' && stage === match.stage;
  if (coding) area.append(progressPanel);
  area.append(board);
  if (games.length > 1 && (selected !== null || match.scoring === 'sum')
      && games.every(g => match.stages[g.stageIndex].system === 'ranking')) {
    area.append(standingsPlot(match, games, p => inspect(p, selected)));
  }
  if (!coding) area.append(progressPanel);
  if (games.length) {
    const data = match.entrants.map((_, player) => {
      const stats = games.flatMap(g => g.players.includes(player) ? [g.stats[g.players.indexOf(player)]] : []);
      const sum = key => stats.reduce((n, s) => n + (s[key] || 0), 0);
      if (!stats.length) return null;
      return [playerLabel(competitor(match, player), game), stats.length, sum('kills'), ...(tank ? [sum('shots'), stats.filter(s => !s.shots).length, sum('alive')] :
        [sum('beans'), Math.max(...stats.map(s => s.length)), mean(sum('health'), stats.length)]),
        mean(sum('survival'), stats.length)];
    }).filter(Boolean);
    area.append(block('arena-box', node('h3', '', '个人数据'),
      table(['选手', '场次', '击杀', ...(tank ? ['有效开火', '未开火局', '存活局数'] : ['吃豆', '最长蛇身', '场均余力']), '平均存活' + unit], data),
      node('p', 'hint', '仅统计当前复盘进度内的正式对局。训练和自由对战不计分。')));
  }
  if (games.length && selected !== null && phase.melee) {
    area.append(block('arena-box', node('h3', '', '混战逐局积分'),
      table(['选手', ...games.map(g => '局 ' + (g.index + 1))], rows.map(r => [
        r.players.map(p => person(match, p)).join(' / '),
        ...games.map(g => {
          const entry = r.placements?.find(x => x.index === g.index);
          return entry ? '#' + entry.rank + ' · ' + entry.points + ' 分' : '—';
        }),
      ]))));
  }
}

let sourceRevision = 0;
async function showSource(match, run, hash) {
  const current = ++sourceRevision;
  try {
    const data = await request('/' + match.id + '/source/' + run.id + (hash ? '?hash=' + encodeURIComponent(hash) : ''));
    if (current !== sourceRevision) return;
    el('source-title').textContent = versionLabel(match, run) + ' · ' + data.hash.slice(0, 8);
    el('code').textContent = data.source;
    linkBlob(el('save-source'), data.source, game + '-' + run.version + '-' + data.hash.slice(0, 8) + '.js');
    el('source').showModal();
  } catch (error) { notice(error.message); }
}

export function challengeLink(match, run) {
  if (archive) return document.createDocumentFragment();
  const link = node('a', 'pill-link', '亲自挑战 ↗');
  link.href = game + '.html?match=' + encodeURIComponent(match.id) + '&bot=' + encodeURIComponent(run.version);
  return link;
}

/** 训练记录按草稿和地图逐局展开，一次点击即可看到该版本当时的实战录像。 */
function trainingTable(match, run, train, review) {
  const rows = run.tests.map(test => {
    const seat = test.seat, s = test.stats[seat];
    const opponents = test.versions.flatMap((v, i) => test.teams[i] === test.teams[seat] ? [] : [v]);
    const named = opponents.filter(v => v !== 'system');
    const system = opponents.length - named.length;
    if (system) named.push('系统 × ' + system);
    const place = teamPlacements(test, match.stages[run.stage].placementPoints).get(test.teams[seat]);
    const origin = test.repeatOf === undefined ? '' : ' · 对照 T' + (test.repeatOf + 1);
    const clip = button('▶ T' + (test.index + 1) + origin, () => train(run, test), 'text-link');
    const label = test.botFailures['seat-' + (seat + 1)] ? '运行失败' : '#' + place.rank + ' · ' + place.points + ' 分';
    return [clip, test.hash.slice(0, 7), maps[test.map], named.join(' / '), label, s.kills, tank ? s.shots : s.beans, s.survival,
      ending(test, seat, from => review({ replayId: test.replayId, seat: seat + 1, from }))];
  });
  return table(['训练局', '草稿', '地图', '陪练版本', '结果', '击杀', tank ? '开火' : '吃豆', '存活' + unit, '终局片段'], rows);
}

export function playerWork(match, stage, player, choose, train, review) {
  const area = el('bots');
  const tabs = block('player-tabs');
  for (const [index, p] of match.entrants.entries()) {
    const item = button(p.name, () => choose(index), 'chip');
    item.setAttribute('aria-pressed', String(index === player));
    tabs.append(item);
  }
  const expanded = new Set([...area.querySelectorAll('details[open]')].map(d => d.dataset.id));
  area.replaceChildren(tabs);
  const target = match.runs.filter(r => r.player === player && (stage === null || r.stage === stage));
  if (!target.length) area.append(node('p', 'arena-box hint', '该选手未参加所选阶段或尚未轮到编程。'));
  for (const r of target.slice().reverse()) {
    const banner = block('section-heading', node('h3', '', versionLabel(match, r)),
      node('span', 'tag', r.status === 'finished' ? sealedLabel(r) : stateLabel[r.status]));
    const card = block('arena-box work-card', banner, node('p', 'hint', [r.model || '排队中', r.version,
      '用时 ' + clock(r.limitSeconds * 1000 - (r.remainingMs ?? r.limitSeconds * 1000)), '模拟停表 ' + clock(r.pausedMs ?? 0)].join(' · ')));
    if (r.error) card.append(node('p', 'invalid', r.error));
    const actions = block('line');
    if (r.hash && r.status === 'finished') actions.append(button('查看 Bot · ' + r.hash.slice(0, 8), () => showSource(match, r)), challengeLink(match, r));
    if (r.tests.length) actions.append(button('训练录像（' + r.tests.length + '）', () => train(r)));
    card.append(actions);
    const row = match.tables[r.stage]?.rows.find(entry => entry.players.includes(player));
    if (row?.played && r.status === 'finished') card.append(node('p', 'hint', '阶段第 ' + row.rank + ' 名 · ' + row.points + ' 分 · '
      + row.wins + ' 胜 ' + row.draws + ' 平 ' + row.losses + ' 负' + (r.inherited ? r.hash === r.inherited ? ' · 沿用上轮' : ' · 已更新 Bot' : '')));
    if (row?.played && r.status === 'finished') {
      const official = match.games.filter(g => g.versions[g.players.indexOf(player)] === r.version);
      const rows = official.map(g => {
        const seat = g.players.indexOf(player);
        const jump = from => review({ replayId: g.replayId, seat: seat + 1, from });
        const place = teamPlacements(g, match.stages[r.stage].placementPoints).get(g.teams[seat]);
        return [button('▶ G' + (g.index + 1), () => jump(1), 'text-link'), maps[g.map], seat + 1, '#' + place.rank + ' · ' + place.points + ' 分',
          g.stats[seat].kills, g.stats[seat].survival, moment(g, seat, jump), ending(g, seat, jump)];
      });
      card.append(table(['正式局', '地图', '座位', '结果', '击杀', '存活' + unit, tank ? '首发帧' : '末次吃豆', '终局片段'], rows, 'official-moments'));
    }
    const final = r.actions.findLast(a => a.type === 'final');
    if (final && !r.error) card.append(node('p', 'summary-text', final.text));
    if (r.tests.length) {
      const key = r.id + '-tests';
      const count = r.tests.filter(t => t.winnerTeam === t.teams[t.seat]).length;
      const box = detail('逐局训练 · ' + r.tests.length + ' 局 · ' + count + ' 胜', trainingTable(match, r, train, review), expanded.has(key));
      box.dataset.id = key;
      card.append(box);
    }
    const entries = block('work-entries');
    for (const a of r.actions) {
      const row = block('event-entry', node('time', 'dim', dateText(a.time).split(' ').at(-1)),
        node('b', '', actionText[a.type] || a.type), node('span', '', Object.hasOwn(toolNames, a.text) ? toolNames[a.text] : a.text));
      if (a.replayId) row.append(button('▶ ' + (a.from ? '第 ' + a.from + ' ' + unit : '终局前'), () => review(a), 'text-link'));
      if (a.type === 'submission' && r.status === 'finished' && a.hash) {
        row.append(button(a.hash.slice(0, 8), () => showSource(match, r, a.hash), 'text-link'));
      }
      entries.append(row);
    }
    const timeline = detail('编程记录 · ' + r.actions.length, entries, expanded.has(r.id));
    timeline.dataset.id = r.id;
    card.append(timeline);
    if (r.status === 'failed' && target.findLast(other => other.stage === r.stage) !== r) {
      const key = r.id + '-earlier';
      const attempt = detail('第 ' + (r.stage + 1) + ' 阶段 · 先前中断记录 · ' + dateText(r.finishedAt || r.startedAt || match.createdAt),
        card, expanded.has(key));
      attempt.dataset.id = key;
      area.append(attempt);
    } else area.append(card);
  }
}

/** 自由对战只复用封存 Bot，不消耗任何模型调用。 */
export function exhibition(match, refresh) {
  const area = el('play');
  const runs = match.runs.filter(r => r.status === 'finished' && r.hash);
  const list = block('arena-box', node('h3', '', '亲自挑战参赛 Bot'), node('p', 'hint', '在本地游戏中选择地图和规则，参赛 Bot 由服务器沙箱控制。'));
  for (const r of runs) list.append(block('section-heading bot-row', node('span', '', versionLabel(match, r)), challengeLink(match, r)));
  if (match.status !== 'finished') {
    area.replaceChildren(block('arena-box', node('p', 'hint', '整届结束后可自由组合多个阶段的 Bot 对战。')), list);
    return;
  }
  const versions = Object.fromEntries(runs.map(r => [r.version, versionLabel(match, r)]));
  versions.system = '系统 Bot';
  const fields = block('arena-fields');
  const stage = select(Object.fromEntries(match.stages.map((s, i) => [i, s.name ?? '第 ' + (i + 1) + ' 阶段'])), match.stage);
  const map = node('select');
  const update = () => map.replaceChildren(...match.stages[Number(stage.value)].maps.map(m => new Option(maps[m], m)));
  stage.onchange = update;
  update();
  const size = select({ 1: '单人', 2: '双人', 3: '三人', ...(!tank && { 4: '四人' }) }, 1);
  const seed = input('', () => {}, 0, MAX_MATCH_SEED, '留空随机');
  seed.required = false;
  const basis = select({ custom: '自选阵容' }, 'custom', null, '载入正式赛');
  for (const g of match.games) basis.add(new Option('G' + (g.index + 1) + ' · S' + (g.stageIndex + 1) + ' · ' + maps[g.map], g.index));
  basis.onchange = () => {
    if (basis.value === 'custom') { seed.value = ''; return; }
    const g = match.games[Number(basis.value)];
    stage.value = g.stageIndex;
    update();
    map.value = g.map;
    size.value = g.teams.filter(t => t === g.teams[0]).length;
    seed.value = g.seed;
    lineup.replaceChildren();
    g.versions.forEach(addSlot);
  };
  fields.append(labelFor('载入正式赛', basis), labelFor('随机种子', seed));
  fields.append(labelFor('规则阶段', stage), labelFor('地图', map));
  fields.append(labelFor('连续席位组队', size));
  const lineup = block('lineup');
  function addSlot(id) {
    const picker = select(versions, id, undefined, '自由对战席位');
    const item = block('line', picker, button('移除', () => item.remove(), 'light'));
    lineup.append(item);
  }
  runs.slice(-2).forEach(r => addSlot(r.version));
  const start = button('开始对战', async () => {
    if (!seed.reportValidity()) return;
    const bots = [...lineup.querySelectorAll('select')].map(s => s.value);
    if (bots.length < 2 || bots.length > capacity || bots.length <= Number(size.value) || bots.length % Number(size.value)) {
      return notice('请选择 2 至 ' + capacity + ' 个席位，至少两队并且每队人数相等。');
    }
    start.disabled = true;
    start.textContent = '对战中…';
    notice();
    try {
      const result = await request('/' + match.id + '/exhibitions', {
        stage: Number(stage.value), map: map.value, versions: bots, teamSize: Number(size.value),
        seed: seed.value === '' ? undefined : seed.valueAsNumber,
      });
      await refresh(match.id, result);
    } catch (error) { notice(error.message); }
    finally { start.disabled = false; start.textContent = '开始对战'; }
  }, 'action');
  const add = button('＋ 添加席位', () => { if (lineup.children.length < capacity) addSlot('system'); });
  area.replaceChildren(block('arena-box', node('h3', '', '用参赛作品对战'), node('p', 'hint', '载入一局正式赛后，替换想比较的版本，保留其他条件即可按座位对照原局。自由对战不调用模型，不影响积分。'),
    fields, lineup, block('section-heading', add, start)), list);
}

function labelFor(name, field) {
  const item = node('label');
  item.append(node('span', '', name), field);
  return item;
}

el('close-source').onclick = () => el('source').close();
el('source').onclose = () => {
  sourceRevision++;
  el('code').textContent = '';
  URL.revokeObjectURL(el('save-source').href);
};
