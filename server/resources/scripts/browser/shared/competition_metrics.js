import { button, node } from './tournament_ui.js';
import { playerLabel } from './player_card.js';

const pages = ['选手总览', '编程与交卷', '工具调用', '训练与胜率', '决策耗时与录像'];
const fmt = n => n == null ? '—' : n.toLocaleString('zh-CN');
const time = value => value ? new Date(value).toLocaleString('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
}) : '—';
const rate = r => r.training ? (100 * r.wins / r.training).toFixed(1) + '%' : '—';
const calls = r => Object.values(r.tools).reduce((n, x) => n + x, 0);
const durations = t => t?.count ? [fmt(t.count), (t.totalUs / t.count / 1000).toFixed(4),
  (t.medianUs / 1000).toFixed(4), (t.maxUs / 1000).toFixed(4)] : ['—', '—', '—', '—'];
const timingColumns = ['决策帧数', '平均 ms', '中位 ms', '最长 ms'];
const chunk = 60;

function field(label, items, change) {
  const select = node('select');
  select.setAttribute('aria-label', label);
  items.forEach((v, i) => select.add(new Option(v, i - 1)));
  select.onchange = () => change(Number(select.value));
  return select;
}

/** 同一张表在窄屏保留选手列。长列表按页展示，避免数万场录像阻塞交互。 */
function grid(labels, rows) {
  const frame = node('div', 'cm-grid');
  const table = node('table');
  table.createTHead().insertRow().append(...labels.map(text => node('th', '', text)));
  const body = table.createTBody();
  for (const cells of rows) {
    const row = body.insertRow();
    for (const value of cells) row.insertCell().append(value ?? '—');
  }
  frame.append(table);
  if (!rows.length) frame.append(node('p', 'cm-note', '当前范围暂无记录。'));
  return frame;
}

function paint(dialog, data, view, game, replay) {
  let tab = 0, stage = -1, player = -1, kind = -1, page = 0;
  const title = node('div', 'cm-top');
  const heading = node('h2', '', '赛事统计');
  title.append(heading, button('关闭', () => dialog.close(), 'cm-close'));
  const tabs = node('nav', 'cm-tabs');
  tabs.setAttribute('aria-label', '统计分类');
  const filters = node('div', 'cm-filters');
  const scope = field('赛程范围', ['整届比赛', ...data.stages.map((s, i) => (i + 1) + ' · ' + s)], v => { stage = v; reset(); });
  const players = field('参赛选手', ['全部选手', ...view.players.map(p => p.name)], v => { player = v; reset(); });
  const type = field('对局类型', ['全部对局', '正式赛', '训练赛'], v => { kind = v; reset(); });
  filters.append(scope, players, type);
  const content = node('section', 'cm-content');
  const label = i => playerLabel(view.players[i], game, undefined, 'sm', !view.offline);
  function reset() { page = 0; render(); }
  function render() {
    type.hidden = tab !== 4;
    [...tabs.children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === tab)));
    const relevant = item => (stage < 0 || item.stage === stage) && (player < 0 || item.player === player);
    const selected = (stage < 0 ? data.overall : data.tables[stage]).filter(r => player < 0 || r.player === player);
    const sum = fn => selected.reduce((s, r) => s + (fn(r) ?? 0), 0);
    const tokens = selected.some(r => r.tokens != null) ? fmt(sum(r => r.tokens)) + (sum(r => r.missingTokens) ? '*' : '') : '—';
    const cards = node('div', 'cm-cards');
    for (const [name, value] of [['累计 Token', tokens], ['工具调用', fmt(sum(calls))], ['训练局数', fmt(sum(r => r.training))],
      ['有效提交', fmt(sum(r => r.submissions))]]) {
      const cell = node('div');
      cell.append(node('small', '', name), node('strong', '', value));
      cards.append(cell);
    }
    content.replaceChildren(cards);
    const note = text => content.append(node('p', 'cm-note', text));
    const show = (labels, rows, make) => {
      content.append(grid(labels, rows.slice(page * chunk, (page + 1) * chunk).map(make)));
      if (rows.length <= chunk) return;
      const pager = node('div', 'cm-pager');
      const previous = button('上一页', () => { page--; render(); });
      const next = button('下一页', () => { page++; render(); });
      previous.disabled = !page;
      next.disabled = (page + 1) * chunk >= rows.length;
      pager.append(previous, node('span', '', (page + 1) + ' / ' + Math.ceil(rows.length / chunk)), next);
      content.append(pager);
    };
    if (tab === 0) {
      show(['参赛选手', '代码行', 'Token', '工具', '提交', '训练局', '胜率', '正式局', ...timingColumns], selected, r =>
        [label(r.player), fmt(r.lines), fmt(r.tokens) + (r.missingTokens && r.tokens != null ? '*' : ''), fmt(calls(r)),
          fmt(r.submissions), fmt(r.training), rate(r), fmt(r.official), ...durations(r.timing)]);
      note('代码行数按每次编程最终采用的版本累计，跳过编程直接沿用的版本不重复计算。耗时按正式赛及本人发起的训练赛中实际执行的决策帧合并。');
    } else if (tab === 1) {
      show(['参赛选手', '阶段', '编程窗口', '代码行', '提交次数', 'Token', '开始时间', '交卷时间', '交卷方式'],
        data.programs.filter(relevant), r => [label(r.player), data.stages[r.stage],
          r.after ? '第 ' + r.after + ' 局后' : '阶段开始前', fmt(r.lines), fmt(r.submissions), fmt(r.tokens),
          time(r.startedAt), time(r.submittedAt), r.carried ? '沿用' : r.finalized ? '主动交卷' : r.submissions ? '最后有效稿' : r.lines != null ? '保底稿' : '未交卷']);
      note('提交只统计成功提交新稿的操作。自动继承和回滚不增加次数。时间按当前设备时区显示。');
    } else if (tab === 2) {
      const names = [...new Set(selected.flatMap(r => Object.keys(r.tools)))].sort();
      show(['工具名称', '合计', ...selected.map(r => view.players[r.player].name)], names, name =>
        [name, fmt(sum(r => r.tools[name])), ...selected.map(r => fmt(r.tools[name] ?? 0))]);
      note('按实际发起的工具调用计数，包含返回错误的调用。一次 test_bot 可以运行多局。');
    } else if (tab === 3) {
      show(['参赛选手', '模拟调用', '训练局', '胜', '平', '负', '胜率', '正式局'], selected, r =>
        [label(r.player), fmt(r.tools.test_bot ?? 0), fmt(r.training), fmt(r.wins), fmt(r.draws), fmt(r.losses), rate(r), fmt(r.official)]);
      note('胜率为胜局数除以已完成的本人训练局数。被选作陪练、基准 Bot 单独跑分及自由对战不计入。');
    } else {
      show(['参赛选手', '阶段', '场次', '地图', '训练结果', ...timingColumns, '录像'],
        data.games.filter(g => relevant(g) && (kind < 0 || (g.kind === 'official' ? 0 : 1) === kind)), g => [
          label(g.player), data.stages[g.stage], ({ training: '训练', baseline: '基准', official: '正式' })[g.kind] + ' ' + (g.index + 1),
          g.map || '—', g.result || '—', ...durations(g.timing),
          replay && (g.replayId || g.kind === 'official') ? button('播放', () => { dialog.close(); replay(g); }) : '—',
        ]);
      note('单位为毫秒。每局按 Bot 实际决策帧计时，不含联机等待。统计不影响裁判结果。');
    }
    note('— 表示未记录或不适用。* 表示部分编程窗口未提供 Token 用量，仅汇总已知值。');
  }
  tabs.append(...pages.map((text, i) => button(text, () => { tab = i; reset(); })));
  dialog.replaceChildren(title, filters, tabs, content);
  render();
}

/** 从发起人可见的比赛详情按需进入统计。恢复及重赛都由服务端再次核对开赛状态。 */
export function competitionMetrics(game, request, open, warn, play) {
  const box = node('div', 'cm-actions');
  document.getElementById('start-form').after(box);
  const dialog = node('dialog', 'cm-dialog');
  dialog.setAttribute('aria-label', '赛事统计');
  document.body.append(dialog);
  let current;
  async function change(action) {
    const view = current;
    if (!view) return;
    if (action === 'restart-opening' && !confirm('开局重赛会为全体选手创建新比赛，重置计时、工具额度和上下文，重新调用模型。原比赛及录像会保留。确定重赛？')) return;
    restart.disabled = resume.disabled = true;
    try {
      const { id } = await request('/' + view.id + '/' + action, {});
      if (current?.id === view.id) await open(id);
    } catch (error) { warn(error.message); }
    finally { restart.disabled = resume.disabled = false; }
  }
  const resume = button('继续开局编程', () => change('resume-opening'));
  const restart = button('开局重赛', () => change('restart-opening'));
  restart.id = 'restart-opening';
  const stats = button('赛事统计', async () => {
    const view = current;
    dialog.replaceChildren(node('p', 'cm-note', '正在汇总编程记录与逐帧决策耗时…'));
    dialog.showModal();
    try {
      const query = view.simulation ? '?simulation=' + encodeURIComponent(view.simulation) : '';
      const data = view.offline?.metrics ?? (view.offline ? null : await request('/' + view.id + '/metrics' + query));
      if (!data) throw new Error('该离线文件没有统计记录，请从原比赛重新导出。');
      if (dialog.open && current?.id === view.id) paint(dialog, data, view, game, play);
    } catch (error) {
      dialog.close();
      warn(error.message);
    }
  });
  stats.id = 'competition-stats';
  box.append(stats, resume, restart);
  box.hidden = true;
  return view => {
    if (current?.id !== view?.id || current?.simulation !== view?.simulation) dialog.close();
    current = view;
    stats.hidden = !view?.finished;
    resume.hidden = !view?.resume;
    restart.hidden = !view?.restart;
    box.hidden = stats.hidden && resume.hidden && restart.hidden;
  };
}
