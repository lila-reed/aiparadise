import type { Plugin } from '../../platform/plugin_host.js';
import { IMMUTABLE_CACHE } from '../../../lilanode/server/scripts/contracts/http_response.js';
import { BOARD_SOCKET_PATH } from '../../../resources/scripts/common/games/board/board_online_protocol.js';

/** 棋馆使用宿主统一分发的同源 WebSocket 地址。 */
export const BOARD: Plugin = {
  id: 'board',
  room: {
    path: BOARD_SOCKET_PATH,
    create(server) {
      const { BoardRooms }: typeof import('./board_rooms.js') = require('./board_rooms.ts');
      return new BoardRooms(server, { attachUpgrade: false });
    },
  },
  /** 山水底图使用版本化缓存，停用时不发布本插件的专属静态资源。 */
  resource(path) {
    if (path.startsWith('image/board/')) return { versionedCache: IMMUTABLE_CACHE };
    if (path === 'css/board.css' || path === 'config/board_rules.json'
      || /^scripts\/(browser|common)\/games\/board\//.test(path)) return {};
  },
};
