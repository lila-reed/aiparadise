import { node } from './tournament_ui.js';

const BRACKETS = { upper: '胜者组', lower: '败者组', final: '决赛', reset: '决胜场' };

/** 从封存的局内席位还原每队成员，不根据当前排行榜重新分配。 */
function lineup(game) {
  const teams = [];
  game.players.forEach((p, i) => (teams[game.teams[i] - 1] ??= []).push(p));
  return teams;
}

export function drawCard(games, players, current) {
  const first = games[0];
  const { seed, tables, byes, partners, ranking, divisor } = first.draw;
  const name = id => (id + 1) + ' 席 ' + players[id].name;
  const teamName = team => team.map(name).join(' + ');
  const panel = node('section', 'round-draw');
  const final = ['final', 'reset'].includes(first.bracket);
  const fixed = first.draw.fixedBracket;
  const title = [first.stageIndex != null && first.stage, '第 ' + first.round + (fixed && first.round > 1 || final ? ' 轮对阵' : ' 轮抽签'),
    !final && (partners === 'game' ? '每场抽队友' : partners === 'round' && '每轮抽队友')].filter(Boolean).join(' · ');
  panel.append(node('strong', '', title));
  if (!final && (!fixed || first.round === 1)) panel.append(node('span', 'minor', '签号 ' + seed));
  if (ranking) {
    const n = ranking.length / divisor;
    const single = first.draw.system === 'single';
    const top = ranking.slice(0, n).map(name).join('、');
    const rest = (single ? ranking.slice(-n) : ranking.slice(n)).map(name).join('、');
    panel.append(node('p', 'hint', (single ? '前 1/' + divisor + ' · ' : '胜者组 · ') + top),
      node('p', 'hint', (single ? '对阵后 1/' + divisor + ' · ' : '败者组 · ') + rest));
  }
  const entries = tables ?? games.filter(g => !g.gameInSeries || g.gameInSeries === 1 || g === first)
    .map(game => ({ bracket: game.bracket, teams: lineup(game), group: game.group }));
  const currentLine = current && JSON.stringify(lineup(current));
  for (const [i, entry] of entries.entries()) {
    const isPlaying = current && JSON.stringify(entry.teams) === currentLine;
    const row = node('div', 'draw-pair' + (isPlaying ? ' playing' : ''));
    const label = [isPlaying && '进行中', entry.bracket && (entry.bracket === 'upper' && first.draw.system === 'single'
      ? '单败' : BRACKETS[entry.bracket]), entry.record && entry.record + ' 组', entry.group && entry.group + ' 组',
      '第 ' + (tables ? (first.bracket ? first.seriesIndex : 1) + i : games[i].table ?? games[i].seriesIndex ?? i + 1) + ' 场'].filter(Boolean).join(' · ');
    row.append(node('b', '', label), node('span', '', entry.teams.map(teamName).join('  对  ')));
    panel.append(row);
  }
  if (first.draw.routes?.length) {
    const routes = node('details', 'draw-routes');
    routes.append(node('summary', '', '完整晋级路线'));
    const slot = value => value.players ? teamName(value.players)
      : value.winner ? '第 ' + value.winner + ' 场胜者' : '第 ' + value.loser + ' 场败者';
    for (const route of first.draw.routes) {
      routes.append(node('p', 'hint', '第 ' + route.series + ' 场 · ' +
        (BRACKETS[route.bracket] ?? route.bracket) + (route.conditional ? '（如需重赛）' : '') +
        ' · ' + route.slots.map(slot).join(' 对 ')));
    }
    panel.append(routes);
  }
  if (byes?.length) panel.append(node('p', 'hint', '本轮轮空 · ' + byes.map(teamName).join('、')));
  return panel;
}

export function drawRounds(games) {
  const rounds = new Map();
  for (const game of games) {
    if (!game.draw || game.gameInSeries > 1) continue;
    const key = game.stageIndex + '/' + game.round;
    if (!rounds.has(key)) rounds.set(key, []);
    rounds.get(key).push(game);
  }
  return rounds;
}
