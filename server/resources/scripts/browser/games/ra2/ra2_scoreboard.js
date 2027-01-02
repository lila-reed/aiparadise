import { playerLabel } from '../../shared/player_card.js';
import { aggregateStats } from '../../../common/games/ra2/ra2_stats.js';
import { node, table } from './ra2_ui.js';

const metrics = new Map();
const number = value => Number.isFinite(value) ? value.toLocaleString('zh-CN') : '—';

/** 内置电脑席不向其他玩家公开私有经济。进行中的比赛只列授权席位的汇总数。 */
export function liveTable(stats, names, profiles = []) {
  const host = node('div', 'scroll live-data');
  const rows = Object.values(stats ?? {}).sort((a, b) => a.player - b.player);
  if (rows.length) host.append(table(['选手', '采样帧', '击杀', '建造', '生产', '合计', '收入', '资金'],
    rows.map(r => [playerLabel(profiles[r.player - 1], 'ra2', names[r.player - 1]), r.tick, r.kills, number(r.structures), number(r.units), r.total, number(r.income), number(r.credits)])));
  return host;
}

/** 旧档有事件但未分开统计生产和建造。只为当前显示的场次补查，不将录像本体留在页面。 */
export function scoreboard(title, games, names, request, path, include = () => true, profiles = []) {
  const box = node('div', 'totals');
  if (!games.length) return box;
  const header = node('div', 'row');
  const caption = node('span', 'minor', games.length + ' 局');
  const heading = node('h3', '', title);
  header.append(heading, caption);
  const host = node('div', 'scroll');
  box.append(header);
  let through = games.length;
  // 只回看筛选结果内的个人统计，赛程晋级和正式名次不随进度条改变。
  if (games.length > 1) {
    const label = node('label', 'score-history');
    const position = node('span');
    const range = node('input');
    range.type = 'range';
    range.min = '1';
    range.max = String(games.length);
    range.value = range.max;
    range.setAttribute('aria-label', '查看前几局的个人统计');
    const reset = node('button', 'link', '全部');
    reset.type = 'button';
    function update() {
      through = range.valueAsNumber;
      position.textContent = '累计前 ' + through + ' 局';
      heading.textContent = through === games.length ? title : '个人统计回顾';
      reset.disabled = through === games.length;
      draw();
    }
    range.oninput = update;
    reset.onclick = () => { range.value = range.max; update(); };
    label.append(position, range);
    const controls = node('div', 'links');
    controls.append(label, reset);
    box.append(controls);
    position.textContent = '累计前 ' + through + ' 局';
    reset.disabled = true;
  }
  box.append(host);
  function draw() {
    const data = aggregateStats(games.slice(0, through).map(g => ({ ...g, stats: metrics.get(g.replayId) ?? g.stats })), names.length);
    host.replaceChildren(table(['选手', '局数', '胜 / 平 / 负', '击杀', '损失', '建造', '生产', '收入'],
      data.filter(r => include(r.player)).map(r => [playerLabel(profiles[r.player], 'ra2', names[r.player]), r.played, [r.wins, r.draws, r.losses].join(' / '),
        number(r.kills), number(r.lossesUnits), number(r.built), number(r.produced), number(r.income)])));
  }
  draw();
  const missing = games.filter(g => !metrics.has(g.replayId) && g.stats.some(s => s.units == null || s.structures == null));
  if (missing.length) queueMicrotask(async () => {
    let failed = false;
    for (const g of missing) {
      if (!box.isConnected) return;
      caption.textContent = '正在核对历史建造与生产记录…';
      try {
        const { stats } = await request(path(g) + '?metrics=1');
        if (metrics.size >= 512) metrics.delete(metrics.keys().next().value);
        metrics.set(g.replayId, stats);
      } catch { failed = true; }
    }
    if (!box.isConnected) return;
    caption.textContent = games.length + ' 局' + (failed ? ' · 部分旧录像缺少分项' : '');
    draw();
  });
  return box;
}
