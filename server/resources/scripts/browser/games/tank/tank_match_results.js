import { playerLabel } from '../../shared/player_card.js';
import { AGENT_LAB_API as API, AGENT_EVENT } from '../../../common/agent_lab_protocol.js';
import { TANK_ARENAS } from '../../../common/games/tank/tank_protocol.js';
import { tankReplayGames } from '../../../common/games/tank/tank_match.js';
import { TANK_FORMATS } from '../../../common/games/tank/tank_tournament.js';
import { TankStage } from './tank_stage.js';
import { clockText, element, icon, node, selectChoice, TEAMS } from './tank_ui.js';

export const MATCH_ROOT = API.root + '/' + API.tankMatches;
const LOG_INTERVAL = 1600;

/** 同源 Cookie 鉴权。只展示服务端返回的错误文案。 */
export async function request(path = '', body) {
  const response = await fetch(MATCH_ROOT + path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || '暂时无法读取比赛，请稍后重试。');
  return data;
}

const games = element('games');
const work = element('work');
const tabs = element('tabs');
const content = element('work-content');
const stageHost = element('stage');
let stage;
let seriesPath;
let playbackRevision = 0;
let workPath;
let logTimer;
let logRevision = 0;

/** 切换选手和标签时，迟到的旧响应不得覆盖当前窗口。 */
function stopLog() {
  clearTimeout(logTimer);
  logRevision++;
}

async function showWork(tab) {
  stopLog();
  const revision = logRevision;
  selectChoice(tabs, tab);
  content.textContent = '读取中…';
  let after = 0;
  let text = '';
  let lastType;
  const read = async () => {
    try {
      const data = await request(workPath + (tab === 'source' ? '/' + API.source : '?' + API.afterParam + '=' + after));
      if (revision !== logRevision) return;
      if (tab === 'source') {
        content.textContent = data.source;
        content.scrollTop = 0;
        return;
      }
      tabs.lastElementChild.disabled = data.status !== 'completed';
      const follow = !after || content.scrollHeight - content.clientHeight - content.scrollTop < 24;
      for (const event of data.events) {
        const delta = [AGENT_EVENT.textDelta, AGENT_EVENT.reasoningDelta].includes(event.type);
        if (text && (!delta || lastType !== event.type)) text += '\n';
        text += event.toolName ? '› ' + event.toolName + '()' : event.text;
        lastType = event.type;
      }
      after = data.nextAfter;
      content.textContent = text || '等待选手开始工作…';
      if (follow) content.scrollTop = content.scrollHeight;
      if (data.hasMore || ['queued', 'running'].includes(data.status)) logTimer = setTimeout(read, data.hasMore ? 0 : LOG_INTERVAL);
    } catch (error) {
      if (revision === logRevision) content.textContent = error.message;
    }
  };
  await read();
}

work.addEventListener('close', stopLog);
for (const button of tabs.children) button.onclick = () => showWork(button.dataset.value);

/** 只通过发起人可读的比赛接口获取记录，不把提交的 JS 注入页面。 */
export function inspectPlayer(id, player) {
  workPath = '/' + id + '/' + API.players + '/' + player.runId;
  element('work-title').textContent = player.name + ' · 选手记录';
  tabs.lastElementChild.disabled = player.status !== 'completed';
  work.showModal();
  void showWork('log');
}

/** 切换比赛时停止上一套录像，正在下载的数据也随之失效。 */
export function clearResult(closeWork = true) {
  if (closeWork && work.open) work.close();
  stage?.stopClock();
  playbackRevision++;
  seriesPath = undefined;
  stageHost.hidden = true;
  element('result').hidden = true;
  element('replay-status').textContent = '';
}

async function watch(index) {
  const path = seriesPath;
  const revision = ++playbackRevision;
  const status = element('replay-status');
  try {
    stage ??= new TankStage(stageHost, { onSelect: i => selectChoice(games, i) });
    if (stage.path !== path) {
      status.textContent = '正在读取录像…';
      const data = await request(path);
      if (revision !== playbackRevision) return;
      stage.showReplays(tankReplayGames(data), index);
      stage.path = path;
    } else stage.playGame(index);
    status.textContent = '';
    stageHost.hidden = false;
    stageHost.scrollIntoView({ block: 'nearest' });
  } catch (error) {
    if (revision === playbackRevision) status.textContent = error.message;
  }
}

/** 展示所选模拟，换边后由出生位映射找到实际获胜选手。 */
export function renderResult(match, simulation) {
  const { id, players } = match;
  const { summary, seed } = simulation;
  const { rules } = summary;
  clearResult(false);
  seriesPath = '/' + id + '/' + API.replays + '/' + simulation.id;
  element('result').hidden = false;
  element('download').href = MATCH_ROOT + seriesPath;
  element('download').download = 'tank-' + rules.format + '-' + seed + '.json';
  element('series-info').textContent = [TANK_FORMATS[rules.format].name, TANK_ARENAS[rules.arena],
    rules.rounds + ' 轮共 ' + summary.games.length + ' 局', '种子 ' + seed].join(' · ');
  element('standings').replaceChildren(...summary.standings.map(row => {
    const tr = node('tr');
    const name = node('td');
    name.append(playerLabel(players[row.player], 'tank'));
    if (row.team !== null) {
      const team = node('span', 'team-label', TEAMS[row.team].name);
      team.style.color = TEAMS[row.team].color;
      name.prepend(team);
    }
    tr.dataset.rank = row.rank;
    tr.append(node('td', '', row.rank), name, ...[row.wins, row.draws, row.losses, row.kills, row.points].map(value => node('td', '', value)));
    return tr;
  }));
  games.replaceChildren(...summary.games.map((game, index) => {
    const li = node('li');
    const button = node('button', 'fixture');
    const name = seat => players[seat]?.name ?? '系统 Bot';
    const lineup = rules.format === 'team' ? '红队 vs 蓝队' : game.players.map(name).join(game.players.length > 2 ? '、' : ' vs ');
    const winner = game.winnerTeam === null ? '平局'
      : (rules.format === 'team' ? TEAMS[game.winnerTeam].name : name(game.players[game.teams.indexOf(game.winnerTeam)])) + '胜';
    button.dataset.value = index;
    button.append(icon('play'), node('span', 'game-round', '第 ' + game.round + ' 轮'), node('span', 'lineup', lineup),
      node('strong', '', winner), node('span', 'duration', clockText(game.tick)));
    button.onclick = () => watch(index);
    li.append(button);
    for (const [runId, error] of Object.entries(game.botFailures)) {
      const player = players.find(item => item.runId === runId);
      li.append(node('p', 'failure', (player?.name ?? '系统 Bot') + ' 弃权，' + error));
    }
    return li;
  }));
}
