import { element, node } from './ra2_ui.js';
import { drawCard, drawRounds } from '../../shared/tournament_draw.js';

/** 正式房间运行时直接公布当前轮的签表，首局还未结算时读取实时进度。 */
export function showDraw(match) {
  const host = element('current-draw');
  const current = match.progress?.running && match.progress.current;
  host.hidden = !current?.draw;
  if (host.hidden) return;
  const games = match.simulation?.incomplete ? match.simulation.summary?.games ?? [] : [];
  const first = games.find(g => g.stageIndex === current.stageIndex && g.round === current.round && g.draw?.tables && g.draw.seed === current.draw.seed);
  host.replaceChildren(drawCard([first ?? current], match.players, current));
}

/** 按当前阶段筛选，系列赛只显示一次抽签。 */
export function drawHistory(games, players) {
  const host = element('draw-history');
  const rounds = drawRounds(games);
  host.hidden = !rounds.size;
  if (host.hidden) return;
  const box = node('details', 'program-editor');
  box.open = Boolean(host.firstChild?.open);
  box.append(node('summary', '', '抽签记录 · ' + rounds.size + ' 轮'));
  for (const group of rounds.values()) box.append(drawCard(group, players));
  host.replaceChildren(box);
}
