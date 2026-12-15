import type { Plugin } from '../../platform/plugin_host.js';
import { IMMUTABLE_CACHE } from '../../../lilanode/server/scripts/contracts/http_response.js';
import { POKER_SOCKET_PATH } from '../../../resources/scripts/common/games/poker/poker_online_protocol.js';

/** Poker 的协议地址与服务端房间装配。 */
export const POKER: Plugin = {
  id: 'poker',
  room: {
    path: POKER_SOCKET_PATH,
    create(server) {
      const { PokerRooms }: typeof import('./poker_rooms.js') = require('./poker_rooms.ts');
      return new PokerRooms(server, { attachUpgrade: false });
    },
  },
  /** 仅版本化牌面允许长期缓存。 */
  resource(path) {
    if (path.startsWith('image/poker/') && /\.(png|wav)$/.test(path)) return { versionedCache: IMMUTABLE_CACHE };
  },
};
