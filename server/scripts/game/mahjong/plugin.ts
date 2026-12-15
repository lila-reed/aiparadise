import type { Plugin } from '../../platform/plugin_host.js';
import { IMMUTABLE_CACHE } from '../../../lilanode/server/scripts/contracts/http_response.js';
import { MAHJONG_SOCKET_PATH } from '../../../resources/scripts/common/games/mahjong/mahjong_online_protocol.js';

/** Mahjong 的协议地址与服务端房间装配。 */
export const MAHJONG: Plugin = {
  id: 'mahjong',
  room: {
    path: MAHJONG_SOCKET_PATH,
    create(server) {
      const { MahjongRooms }: typeof import('./mahjong_rooms.js') = require('./mahjong_rooms.ts');
      return new MahjongRooms(server, { attachUpgrade: false });
    },
  },
  /** 牌面、语音和麻将头像使用版本化缓存。 */
  resource(path) {
    if (/^(image|audio)\/mahjong\/.+\.(png|wav)$/.test(path) || /^image\/ai\/[^/]+\/game\/mahjong\.png$/.test(path)) {
      return { versionedCache: IMMUTABLE_CACHE };
    }
  },
};
