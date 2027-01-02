import { playerAvatar, playerLabel } from '../../shared/player_card.js';
import { drawHistory } from './ra2_draw.js';
import { AGENT_EVENT as EVENT, AGENT_LAB_API as API } from '../../../common/agent_lab_protocol.js';
import { RA2_COUNTRIES, RA2_REPLAY_EXTENSION } from '../../../common/games/ra2/ra2_protocol.js';
import { RA2_FORMATS, RA2_SERIES } from '../../../common/games/ra2/ra2_tournament.js';
import { teamPlacements } from '../../../common/games/ra2/ra2_melee.js';
import { button, choose, clock, dateTime, element, node, readRunReview, request, ROOT, RUN_STATUS, table, teamBadge } from './ra2_ui.js';
import { playRecording } from './ra2_game.js';
import { scoreboard } from './ra2_scoreboard.js';
import { SYSTEMS, modName } from './ra2_stage_editor.js';
import { renderRa2Review } from './ra2_review.js';
import { timeoutReport } from './ra2_rule_editor.js';
import { PARTNER_LABELS, TIMEOUT_LABELS, ra2Version } from '../../../common/games/ra2/ra2_rules.js';
import { ra2ModeName } from '../../../common/games/ra2/ra2_modes.js';

const TOOL_NAMES = {
  read_ra2_replay: '读取对局录像', search_ra2_knowledge: '检索基础知识库', get_game_spec: '查看规则与接口',
  read_bot: '检查代码', save_bot: '保存候选代码', edit_bot: '修改候选代码', test_bot: '运行训练赛',
  list_ra2_games: '查看历史对战', set_ra2_training: '选择训练地图与陪练',
  submit_bot: '提交 Bot', rollback_submission: '回滚提交', finalize_bot: '确认交卷', get_remaining_time: '检查剩余时间',
};
const work = element('work');
const review = element('review');
const content = element('work-content');
const tabs = element('tabs');
let revision = 0, reviewRevision = 0, logTimer;

function reason(game) {
  if (game.reason === 'time-limit') return timeoutReport(game);
  if (game.reason === 'bot-error') return 'Bot 运行故障';
  return game.winnerTeam == null ? '未分胜负' : '淘汰对手';
}

function assignment(slot) {
  const country = RA2_COUNTRIES[slot.country] || slot.country;
  return country + ' · ' + (slot.position < 0 ? '随机位' : (slot.position + 1) + ' 号位');
}

/** 原始回放独立下载。复盘页只读取经服务器校验过的采样和事件。 */
function replayLinks(path, names) {
  const links = node('div', 'links');
  const download = node('a', 'link', '下载录像 ↓');
  download.href = ROOT + path;
  download.download = 'ra2-' + path.split('/').at(-1) + RA2_REPLAY_EXTENSION;
  links.append(button('播放录像', () => playRecording(request, path, names.join(' · '), names), 'link play-film'), button('查看复盘', () => openReview(() => request(path + '?review=1'), names)), download);
  return links;
}

/** 训练候选固定在首席，其余陪练按局内队号标记。 */
function practiceNames(roster, name, opponents, players) {
  let rival = 0;
  return roster.map((seat, i) => {
    if (!i) return name;
    if (seat.team === roster[0].team) return '搭档 · 强力 Bot ' + (i + 1);
    const version = opponents?.[rival++];
    const index = Number(/^P(\d+)-/.exec(version)?.[1]) - 1;
    return players?.[index] ? players[index].name + ' · ' + version : '强力 Bot ' + (i + 1);
  });
}

export function openLabReview(run, replay) {
  return openReview(() => readRunReview(run, replay));
}

async function openReview(read, names) {
  const token = ++reviewRevision;
  const host = element('review-content');
  host.textContent = '正在读取战报…';
  element('review-title').textContent = '录像复盘';
  review.showModal();
  try {
    const report = await read();
    if (token !== reviewRevision) return;
    names ??= report.players?.map(p => p.nickname) ?? practiceNames(report.summary.roster, '参赛 Bot');
    element('review-title').textContent = report.summary.title + ' · ' + reason(report.summary);
    renderRa2Review(host, names, report);
  } catch (error) { if (token === reviewRevision) host.textContent = error.message; }
}

/** 选手详情滚动拉取工作记录，游标按原始事件前进，过滤掉的流式片段不会重复读取。 */
export function inspectPlayer(match, player, initialTab) {
  const path = '/' + match.id + '/' + API.players + '/' + player.runId;
  element('work-title').textContent = player.name + ' · ' + RUN_STATUS[player.status];
  tabs.replaceChildren();
  work.showModal();
  const choices = [['tests', '训练录像'], ['log', '编程记录'], ['source', '已交代码']];
  for (const [key, name] of choices) {
    const item = button(name, () => load(key), '');
    item.dataset.value = key;
    item.disabled = key === 'source' && player.status !== 'completed';
    tabs.append(item);
  }
  async function load(tab) {
    const token = ++revision;
    clearTimeout(logTimer);
    choose(tabs, tab);
    content.textContent = '正在读取…';
    if (tab === 'source') {
      try {
        const data = await request(path + '/' + API.source);
        if (revision === token) content.replaceChildren(node('pre', '', data.source));
      } catch (error) { if (revision === token) content.textContent = error.message; }
      return;
    }
    let after = 0, batches = 0, textBlock, hasContent = false;
    const practice = [], totals = node('div');
    const shown = new Set(), headings = new Map();
    function add(item) {
      if (!hasContent) content.replaceChildren();
      hasContent = true;
      content.append(item);
    }
    function appendEvent(event) {
      if (tab === 'tests') {
        if (!event.matches?.length) return;
        // 新赛事逐局推送，旧档只保存批次。收到批次总结时不重复列出同一录像。
        const matches = event.matches.filter(g => !shown.has(g.replayId));
        if (!matches.length) return;
        for (const g of matches) shown.add(g.replayId);
        for (const g of matches) {
          if (g.teams && g.ranks && g.stats?.length === g.teams.length) {
            practice.push({ ...g, players: g.teams.map((_, i) => i === 0 ? 0 : -1) });
          } else if (g.stats?.length === 2) {
            const winnerTeam = g.result === '胜' ? 1 : g.result === '负' ? 2 : null;
            practice.push({ ...g, winnerTeam, players: [0, -1], teams: [1, 2],
              ranks: [winnerTeam === 2 ? 2 : 1, winnerTeam === 1 ? 2 : 1] });
          }
        }
        const batch = event.batch ?? batches + 1;
        batches = Math.max(batch, batches);
        if (!headings.has(batch)) {
          const header = node('h3');
          add(header);
          headings.set(batch, { header, games: [] });
        }
        const { header, games } = headings.get(batch);
        games.push(...matches);
        const count = label => games.filter(g => g.result === label).length;
        header.textContent = '第 ' + batch + ' 批 · ' + count('胜') + ' 胜 ' + count('平') + ' 平 ' + count('负') + ' 负';
        for (const game of matches) {
          const card = node('div', 'game');
          const names = practiceNames(game.roster, player.name, game.opponents, match.players);
          const place = game.teamRank ? ' · 第 ' + game.teamRank + ' / ' + new Set(game.teams).size + ' 名 · ' + game.points + ' 分' : '';
          card.append(node('strong', '', game.result + place + ' · ' + game.map + ' · ' + game.tick + ' 帧'),
            node('p', 'minor', assignment(game.roster[0]) + ' · ' + reason(game)),
            node('p', 'minor', '陪练 ' + names.slice(1).join('、')),
            replayLinks(path + '/' + API.tests + '/' + game.replayId, names));
          if (game.stage || game.mods?.length) card.append(node('p', 'minor',
            [game.stage && '第 ' + (game.stageIndex + 1) + ' 阶段 · ' + game.stage, game.mods?.map(modName).join('、') || '原版'].filter(Boolean).join(' · ')));
          if (game.stats?.length) {
            const own = game.stats[0];
            card.append(node('p', 'minor', '击杀 ' + own.kills + ' · 损失 ' + own.losses + ' · 建造 ' + (own.structures ?? '—') +
              ' · 生产 ' + (own.units ?? '—') + ' · 收入 ' + own.income));
          }
          if (game.failure) card.append(node('p', 'bad', game.failure));
          add(card);
        }
        return;
      }
      if (event.type === EVENT.textDelta || event.type === EVENT.reasoningDelta) {
        if (!textBlock) { textBlock = node('p', 'log-text'); add(textBlock); }
        textBlock.append(document.createTextNode(event.text));
      } else {
        const message = event.toolName ? TOOL_NAMES[event.toolName] || event.toolName : event.text;
        if (!message) return;
        textBlock = null;
        add(node('div', 'log-event', message));
      }
    }
    async function poll() {
      try {
        let page;
        do {
          page = await request(path + '?' + API.afterParam + '=' + after);
          if (token !== revision) return;
          for (const event of page.events) appendEvent(event);
          after = page.nextAfter;
        } while (page.hasMore);
        if (practice.length && totals.dataset.count !== String(practice.length)) {
          totals.dataset.count = String(practice.length);
          totals.replaceChildren(scoreboard('训练赛个人统计', practice, [player.name], request,
            g => path + '/' + API.tests + '/' + g.replayId));
          content.prepend(totals);
        }
        const active = ['running', 'queued'].includes(page.status);
        if (!hasContent) content.textContent = active ? '等待选手完成测试…' : '没有可查看的记录。';
        element('work-title').textContent = player.name + ' · ' + RUN_STATUS[page.status];
        tabs.lastElementChild.disabled = page.status !== 'completed';
        if (active) logTimer = setTimeout(poll, 3000);
      } catch (error) { if (token === revision) add(node('p', 'bad', error.message)); }
    }
    await poll();
  }
  void load(initialTab);
}

/** 按轮归集所有分场和系列小局，尚未出场不记作零分。 */
function placementHistory(rows, label) {
  const rounds = Math.max(0, ...rows.flatMap(row => (row.placements ?? []).map(p => p.round)));
  if (rounds < 2 && !rows.some(row => row.placements?.length > 1)) return null;
  const details = node('details', 'placement-rounds');
  const wrap = node('div', 'scroll');
  const columns = Array.from({ length: rounds }, (_, i) => '第 ' + (i + 1) + ' 轮');
  wrap.append(table(['排名', '参赛者', '总分', ...columns], rows.map(row => {
    const matches = new Map();
    for (const entry of row.placements ?? []) {
      if (!matches.has(entry.round)) matches.set(entry.round, []);
      matches.get(entry.round).push(entry);
    }
    return [row.rank, label(row), row.points, ...columns.map((_, i) => {
      const item = matches.get(i + 1);
      if (!item) return '—';
      if (item.length === 1) return '第 ' + item[0].rank + ' 名 · ' + item[0].points + ' 分';
      return item.length + ' 局 · ' + item.reduce((n, p) => n + p.points, 0) + ' 分（' + item.map(p => '#' + p.rank).join('、') + '）';
    })];
  })));
  details.append(node('summary', '', '逐轮名次与得分'), wrap);
  return details;
}

/** 单局名次关联报名席，局内队号在下一轮可能已经换队。 */
function placementLine(game, name, scale, showPoints) {
  const line = node('div', 'placement-line');
  const placed = [...teamPlacements(game, scale).values()].sort((a, b) => a.rank - b.rank);
  for (const row of placed) {
    const names = game.players.filter((_, i) => game.teams[i] === row.team).map(name);
    const tied = placed.some(other => other !== row && other.rank === row.rank);
    const item = node('span');
    item.append(node('b', '', (tied ? '并列 ' : '') + '#' + row.rank), document.createTextNode(names.join(' / ')));
    if (showPoints) item.append(node('strong', '', '+' + row.points + ' 分'));
    line.append(item);
  }
  return line;
}

/** 当前赛程使用局内队号，报名顺序由 fixture.players 还原。 */
export function renderSeries(match, simulation, later) {
  element('results').hidden = !simulation?.summary;
  if (!simulation?.summary) return;
  const { rules, standings, games, stages } = simulation.summary;
  const name = i => (i + 1) + ' 席 ' + match.players[i].name;
  const versions = new Map(match.players.map((p, i) => [ra2Version(i, 0), p]));
  if (simulation.id === match.revisions?.simulationId) {
    for (const run of match.revisions.runs) {
      if (run.status === 'completed') versions.set(ra2Version(run.player, run.after), { ...match.players[run.player], ...run });
    }
  }
  element('older').disabled = !simulation.previousId;
  element('newer').disabled = !later;
  element('series-info').textContent = [dateTime(simulation.createdAt), rules.stages ? rules.stages.length + ' 个阶段'
    : RA2_FORMATS[rules.format].name + RA2_SERIES[rules.series], '种子 ' + simulation.seed, games.length + ' 局' + (simulation.incomplete ? ' · 暂列' : '')].join(' · ');
  const picker = element('phase-picker');
  if (picker.dataset.series !== simulation.id) {
    picker.dataset.series = simulation.id;
    picker.dataset.phase = '';
  }
  const phase = picker.dataset.phase;
  const selected = phase === '' ? undefined : Number(phase);
  picker.replaceChildren();
  if (stages) {
    for (const [key, caption] of [['', '全赛程'], ...rules.stages.map((s, i) => [String(i), (i + 1) + ' · ' + s.name])]) {
      const tab = button(caption, () => { picker.dataset.phase = key; renderSeries(match, simulation, later); }, '');
      tab.dataset.value = key;
      picker.append(tab);
    }
    choose(picker, phase);
  }
  const visible = selected === undefined ? games : games.filter(g => g.stageIndex === selected);
  drawHistory(visible, match.players);
  const details = element('phase-detail');
  details.replaceChildren();
  const active = stages?.[selected ?? (stages.length - 1)];
  const config = rules.stages?.[selected ?? active?.stageIndex] ?? rules;
  const settings = [ra2ModeName(config.gameMode ?? rules.gameMode ?? 'standard'),
    (config.maxTicks ?? rules.maxTicks ?? match.maxTurns) + ' 帧上限',
    TIMEOUT_LABELS[config.timeoutRule ?? rules.timeoutRule ?? 'draw']];
  if (stages) {
    const text = [config.name, config.name !== SYSTEMS[config.system] && SYSTEMS[config.system], config.teamSize + ' 人一队',
      config.gamesPerRound && '每轮 ' + config.gamesPerRound + ' 场', config.balancedMaps && '伪随机选图',
      config.sampleTeams ? '每场抽 ' + config.sampleTeams + ' 队' : config.teamsPerGame ? '每局 ' + config.teamsPerGame + ' 队' : config.melee ? '混战' : '两队对阵',
      config.teamSize > 1 && PARTNER_LABELS[config.partnerMode ?? 'fixed'], ...settings,
      config.mods.map(modName).join('、') || '原版', config.maps.length + ' 张地图',
      config.advance ? '晋级 ' + config.advance + ' 人' : '', !active ? '尚未开始' : active.complete ? '已结束' : '进行中'].filter(Boolean);
    details.append(node('p', 'hint', (selected == null ? '排名取自 ' : '') + text.join(' · ')));
    if (selected != null && active) {
      const participants = node('div', 'run-links');
      for (const id of active.rows.flatMap(r => r.players)) {
        const revision = simulation.id === match.revisions?.simulationId && match.revisions.runs.findLast(r =>
          r.player === id && r.stageIndex <= selected && r.status === 'completed');
        const player = revision ? { ...match.players[id], ...revision } : match.players[id];
        const links = node('div', 'links');
        links.append(node('strong', '', player.name), button('交卷', () => inspectPlayer(match, player, 'source')),
          button('训练', () => inspectPlayer(match, player, 'tests')));
        participants.append(links);
      }
      details.append(node('p', 'minor', '本阶段各选手最后交卷与训练记录'), participants);
    }
  } else details.append(node('p', 'hint', [...settings, rules.mods?.map(modName).join('、') || '原版'].join(' · ')));
  const melee = stages ? config.melee && !['single', 'double'].includes(config.system)
    : ['melee', 'pairs'].includes(rules.format) && rules.series === 'league';
  if (melee) details.append(node('p', 'hint', (config.placementPoints
    ? '各名次积分从高到低为 ' + config.placementPoints.join(' / ') + '，并列取所占名次最低分。'
    : '每领先一队得 1 分。') + (config?.swissWinsRequired ? '每桌按系列赛总分取前半记胜，后半记负。' : '同分依次比胜场、击杀。')));
  const rows = stages ? active?.rows ?? [] : standings.filter((s, i, list) => list.findIndex(other => s.team === other.team) === i);
  const label = row => (row.groupRank ? row.group + ' 组 · ' : '') +
    (row.players ?? standings.filter(s => s.team === row.team).map(s => s.player)).map(name).join(' / ');
  if (config?.swissWinsRequired) details.append(node('p', 'hint', config.swissWinsRequired + ' 胜晋级，' + config.swissWinsRequired + ' 负淘汰。晋级者负场越少名次越高，同负场并列。'));
  const swiss = rows.some(row => row.swissWins != null);
  const byes = rows.some(r => r.byes);
  const members = row => {
    const group = node('div', 'pc-team');
    if (row.groupRank) group.append(node('small', 'minor', row.group + ' 组'));
    for (const id of row.players ?? standings.filter(s => s.team === row.team).map(s => s.player)) {
      group.append(playerLabel(match.players[id], 'ra2', name(id)));
    }
    return group;
  };
  const grid = table(['名次', '参赛者', ...(swiss ? ['大场胜负'] : []), '积分', '局数', '胜 / 平 / 负', '击杀', ...(byes ? ['轮空'] : []), ...(active ? ['晋级'] : [])],
    rows.map(row => {
      const status = config?.swissWinsRequired ? row.qualified ? '晋级' : row.swissLosses >= config.swissWinsRequired ? '淘汰' : '待定'
        : !active || !active.complete ? '待定' : active.stageIndex === rules.stages.length - 1
        ? row.rank === 1 ? '冠军' : '—' : row.qualified ? '晋级' : '淘汰';
      return [row.rank, members(row), ...(swiss ? [row.swissWins + '-' + row.swissLosses] : []), rules.series === 'cup' ? '—' : row.points, row.played, [row.wins, row.draws, row.losses].join(' / '),
        row.score, ...(byes ? [row.byes] : []), ...(active ? [status] : [])];
    }));
  grid.tHead.rows[0].cells[1].className = 'names';
  for (const [i, row] of Array.from(grid.tBodies[0].rows).entries()) {
    row.cells[1].className = 'names';
    if (rows[i].rank === 1) row.className = 'leader';
  }
  const history = melee && placementHistory(rows, label);
  element('standings').replaceChildren(...(rows.length ? [grid] : []), ...(history ? [history] : []));
  element('totals').replaceChildren(scoreboard(selected !== undefined ? '阶段统计' : simulation.incomplete ? '累计统计' : '全届最终统计',
    visible, match.players.map(p => p.name), request, game => '/' + match.id + '/' + API.replays + '/' + simulation.id + '/' + game.replayId,
    id => selected === undefined || visible.some(g => g.players.includes(id)), match.players));
  element('games').replaceChildren(...visible.map(game => {
    const card = node('article', 'game');
    const head = node('div', 'game-head');
    const winners = game.players.filter((_, i) => game.teams[i] === game.winnerTeam).map(name);
    const part = { upper: game.draw?.system === 'single' ? '单败' : '胜者组', lower: '败者组', final: '决赛', reset: '决胜局' }[game.bracket];
    head.append(node('strong', '', [(game.index + 1), game.stage, game.group && game.group + ' 组', part,
      stages && '第 ' + game.round + ' 轮', game.table && '第 ' + game.table + ' 场',
      game.bracket && game.seriesIndex && '第 ' + game.seriesIndex + ' 场', game.swissRecord && game.swissRecord + ' 组',
      game.bestOf && 'BO' + game.bestOf + ' 第 ' + game.gameInSeries + ' 局', game.title].filter(Boolean).join(' · ')),
      node('strong', 'ok', winners.length ? winners.join(' / ') + ' 胜' : '平局'));
    card.append(head, node('p', 'minor', [game.map, game.gameMode && ra2ModeName(game.gameMode),
      reason(game), game.tick + ' 帧', '种子 ' + game.seed].filter(Boolean).join(' · ')));
    if (new Set(game.teams).size > 2) {
      const phase = rules.stages?.[game.stageIndex];
      card.append(placementLine(game, name, phase?.placementPoints ?? rules.placementPoints,
        phase ? !['single', 'double'].includes(phase.system) : rules.series !== 'cup'));
    }
    const report = node('details');
    report.append(node('summary', '', '查看阵容与战损'));
    const wrap = node('div', 'scroll');
    const lineup = table(['选手', '队', '国家与位置', '名次', '击杀', '损失', '建造', '生产', '收入',
      ...(game.timeoutScores ? ['判分价值'] : []), ...(game.versions ? ['上场版本'] : [])], game.players.map((id, i) => {
      const stats = game.stats[i];
      return [playerLabel(match.players[id], 'ra2', name(id)), game.teams[i], assignment(game.roster[i]), game.ranks[i], stats.kills, stats.losses, stats.structures ?? '—', stats.units ?? '—', stats.income,
        ...(game.timeoutScores ? [game.timeoutScores[i]] : []), ...(game.versions ? [game.versions[i]] : [])];
    }));
    // 由本局封存的版本定位交卷。比赛进行新一轮改稿后，旧对局仍打开原来的代码和训练。
    game.versions?.forEach((version, i) => {
      const player = versions.get(version);
      if (!player || player.status !== 'completed') return;
      const links = node('div', 'links');
      const code = button(version, () => inspectPlayer(match, player, 'source'));
      code.title = '查看' + player.name + '本局使用的代码';
      links.append(code, button('训练', () => inspectPlayer(match, player, 'tests')));
      lineup.tBodies[0].rows[i].lastElementChild.replaceChildren(links);
    });
    wrap.append(lineup);
    report.append(wrap);
    for (const [index, message] of Object.entries(game.botFailures)) {
      report.append(node('p', 'bad', name(game.players[index]) + ' · ' + message));
    }
    const path = '/' + match.id + '/' + API.replays + '/' + simulation.id + '/' + game.replayId;
    card.append(report, replayLinks(path, game.players.map(i => match.players[i].name)));
    return card;
  }));
}

/** 仅更新已有席位的状态，轮询时保留焦点和用户正在展开的战报。 */
export function renderPlayers(match) {
  renderRevisions(match);
  const players = element('players');
  const { rules } = match;
  if (players.dataset.match !== match.id) {
    players.dataset.match = match.id;
    players.replaceChildren(...match.players.map((p, i) => {
      const row = node('li', 'player');
      const identity = node('div', 'identity');
      identity.append(node('strong', '', p.name + ' · ' + assignment(rules.slots[i])),
        node('p', 'minor', [p.runtime === 'codex' ? 'Codex' : 'Mastra', p.subscription ? '订阅' : '', p.model].filter(Boolean).join(' · ')));
      const first = rules.stages?.[0];
      const size = ['game', 'round'].includes(first?.partnerMode) ? 1 : first?.teamSize ?? RA2_FORMATS[rules.format].teamSize;
      const profile = node('div', 'pc-field');
      profile.append(playerAvatar(p, 'ra2', 'md'), identity);
      row.append(teamBadge(first?.partners?.indexOf(i) ?? i, size), profile, node('span', 'minor'), node('div', 'links'));
      return row;
    }));
  }
  for (const [index, p] of match.players.entries()) {
    const row = players.children[index];
    const clockLabel = p.status === 'running' && p.countdown ?
      ' · ' + clock(p.countdown.remainingMs / 1000) + (p.countdown.paused ? ' 暂停计时' : '') : '';
    row.children[2].textContent = RUN_STATUS[p.status] + clockLabel;
    if (row.dataset.status === p.status) continue;
    row.dataset.status = p.status;
    const links = row.lastElementChild;
    links.replaceChildren(button('记录', () => inspectPlayer(match, p, 'log')), button('训练录像', () => inspectPlayer(match, p, 'tests')));
    if (p.status === 'completed') links.append(button('代码', () => inspectPlayer(match, p, 'source')));
  }
}

/** 每个窗口的代码、日志与训练回放保留独立入口。 */
function renderRevisions(match) {
  const host = element('revision-list');
  const runs = match.revisions?.runs ?? [];
  const current = match.progress?.editingAfter;
  const key = JSON.stringify([match.id, current, runs.map(r => [r.id, r.status, r.finishedAt, r.countdown?.remainingMs, r.countdown?.paused])]);
  if (host.dataset.key === key) return;
  host.dataset.key = key;
  const expanded = new Set([...host.querySelectorAll('details[open]')].map(el => el.dataset.after));
  host.replaceChildren();
  const windows = new Map();
  for (const run of runs) {
    if (!windows.has(run.after)) windows.set(run.after, []);
    windows.get(run.after).push(run);
  }
  for (const [after, rows] of [...windows].reverse()) {
    const details = node('details', 'program-editor');
    details.dataset.after = String(after);
    details.open = current === after || expanded.has(String(after));
    const first = rows[0];
    const label = '第 ' + (first.stageIndex + 1) + ' 阶段 · ' + (first.stageRounds ? '第 ' + first.stageRounds + ' 轮后' : first.stageGames ? '第 ' + first.stageGames + ' 局后' : '阶段开始前');
    details.append(node('summary', '', label + ' · 复盘改稿 · ' + rows.length + ' 人'));
    for (const run of rows.sort((a, b) => a.player - b.player)) {
      const p = { ...match.players[run.player], ...run };
      const row = node('div', 'revision-row');
      const timer = run.countdown ? ' · ' + clock(run.countdown.remainingMs / 1000) + (run.countdown.paused ? ' 停表' : '') : '';
      const usage = run.finishedAt ? ' · 训练 ' + (run.trainingUsed ?? 0) + ' 批 · 检索 ' + (run.knowledgeUsed ?? 0) +
        ' 次 · 录像 ' + (run.reviewsUsed ?? 0) + ' 次' : '';
      row.append(playerLabel(match.players[run.player], 'ra2', p.name + ' · ' + ra2Version(run.player, after)),
        node('span', 'minor', RUN_STATUS[p.status] + timer + (p.hash && p.hash === p.inherited ? ' · 沿用' : '') + usage),
        button('记录', () => inspectPlayer(match, p, 'log')), button('训练录像', () => inspectPlayer(match, p, 'tests')));
      if (p.status === 'completed') row.append(button('代码', () => inspectPlayer(match, p, 'source')));
      details.append(row);
    }
    host.append(details);
  }
}

work.onclose = () => { revision++; clearTimeout(logTimer); content.replaceChildren(); };
review.onclose = () => {
  reviewRevision++;
  element('review-content').replaceChildren();
  const url = new URL(location.href);
  if (url.searchParams.has('replay')) {
    url.searchParams.delete('run');
    url.searchParams.delete('replay');
    history.replaceState(null, '', url);
  }
};
for (const close of document.querySelectorAll('[data-close]')) close.onclick = () => close.closest('dialog').close();
