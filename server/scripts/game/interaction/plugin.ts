import type { Plugin } from '../../platform/plugin_host.js';
import { INTERACTION_SOCKET_PATH } from '../../../resources/scripts/common/games/interaction/interaction_online_protocol.js';

/** Interaction 的协议地址与服务端房间装配。 */
export const INTERACTION: Plugin = {
  id: 'interaction',
  room: {
    path: INTERACTION_SOCKET_PATH,
    create(server) {
      const { InteractionRooms }: typeof import('./interaction_rooms.js') = require('./interaction_rooms.ts');
      return new InteractionRooms(server, { attachUpgrade: false });
    },
  },
};
