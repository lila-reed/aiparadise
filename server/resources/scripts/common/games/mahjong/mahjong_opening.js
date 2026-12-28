import { MahjongAction as Action, MahjongPhase as Phase } from "./mahjong_constants.js";
import { MAHJONG_SUITS, tileSuit } from "./mahjong_tiles.js";
import { nextSeat, SEAT_COUNT, SET_SIZE, withoutTile } from "./mahjong_turn.js";

/** 开局的同时决策阶段不设当前行牌家。 */
export function isOpeningPhase(phase) {
  return phase === Phase.Exchange || phase === Phase.ChooseSuit;
}

/** 同面牌按实体参与选择，只为每个不同的同门组合生成一个升序选项。自定义牌组的字牌归在一起。 */
export function openingChoices(phase, hand) {
  if (phase === Phase.ChooseSuit) return MAHJONG_SUITS.map(suit => ({ type: Action.ChooseSuit, suit }));
  const sorted = [...hand].sort((a, b) => a - b);
  const choices = [];
  const selected = [];
  function visit(start) {
    if (selected.length === SET_SIZE) {
      choices.push({ type: Action.Exchange, tiles: [...selected] });
      return;
    }
    for (let i = start; i <= sorted.length - (SET_SIZE - selected.length); i++) {
      if (i > start && sorted[i] === sorted[i - 1]) continue;
      if (selected.length && tileSuit(sorted[i]) !== tileSuit(selected[0])) break;
      selected.push(sorted[i]);
      visit(i + 1);
      selected.pop();
    }
  }
  visit(0);
  return choices;
}

/** 四家全部确认后同时生效。收到的牌只加入本家手牌，不能在本轮再次送出。 */
export function applyOpeningChoices(phase, players, answers, exchangeOffset) {
  players.forEach((player, seat) => {
    const choice = answers.get(seat);
    if (phase === Phase.ChooseSuit) {
      player.missingSuit = choice.suit;
      return;
    }
    const sent = choice.tiles;
    const received = answers.get(nextSeat(seat, SEAT_COUNT - exchangeOffset)).tiles;
    for (const tile of sent) player.hand = withoutTile(player.hand, tile);
    player.hand.push(...received);
    player.exchange = { sent, received };
  });
}
