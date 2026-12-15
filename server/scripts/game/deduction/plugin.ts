import type { Plugin } from '../../platform/plugin_host.js';
import { DEDUCTION_SOCKET_PATH } from '../../../resources/scripts/common/games/deduction/deduction_online_protocol.js';

/** Deduction 的协议地址与服务端房间装配。 */
export const DEDUCTION: Plugin = {
  id: 'deduction',
  room: {
    path: DEDUCTION_SOCKET_PATH,
    create(server) {
      const { DeductionRooms }: typeof import('./deduction_rooms.js') = require('./deduction_rooms.ts');
      return new DeductionRooms(server, { attachUpgrade: false });
    },
  },
};
