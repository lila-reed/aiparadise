import { WebSocket } from 'ws';
import authConfig from '../../config/auth.json';
import { ROOM_CONNECTION_CLOSE } from '../../resources/scripts/common/games/room_connection_protocol.js';
import { getSqliteManager } from '../../lilanode/server/scripts/sqlite/sqlite_manager.js';
import type { LoginSessionRow } from '../../lilanode/server/scripts/sqlite/user.data.js';
import {
  notifySessionRevoked, subscribeAccountLifecycle,
} from '../../lilanode/server/scripts/utility/account_lifecycle.js';

const DEFAULT_RETENTION_SECONDS = 1000;
const MILLISECONDS_PER_SECOND = 1000;
const MAX_TIMEOUT_MS = 2_147_483_647;
const SESSION_EXPIRED_REASON = 'Session expired';
const CONNECTION_REPLACED_REASON = 'Room connection replaced';

/** 从保留的用户资料读取公开显示名称。 */
export function roomPlayerName(account?: LoginSessionRow): string {
  return account?.nickname || account?.username || '玩家';
}

/** 以明确的关闭码告知浏览器重新登录。 */
export function closeExpiredRoomSession(socket: WebSocket): void {
  socket.close(ROOM_CONNECTION_CLOSE.SessionExpired, SESSION_EXPIRED_REASON);
}

/** 只记录真实在线连接的游戏房间。 */
interface OnlineRoom<Seat, Client> {
  /** 当前连接与各自的座位。 */
  members: Map<Seat, Client>;
}

/** 关联到一个座位的长连接。 */
interface RoomClient<Seat, Room> {
  /** 经过验证的登录会话。 */
  account?: LoginSessionRow;
  /** 当前连接所在房间。 */
  membership?: { room: Room; seat: Seat };
  /** 用于识别和断开会话接管前的连接。 */
  socket: WebSocket;
}

/** 与在线连接分开保存的房间资料。 */
interface Reservation<Seat> {
  /** 按座位保留最近一次合法入房的用户资料。 */
  seats: Map<Seat, LoginSessionRow>;
  /** 全员离开后才生效的解散定时器。 */
  expiration?: NodeJS.Timeout;
}

/** 让所有游戏按同一规则保留真人座位和处理会话接管。 */
export class RoomPresence<Seat, Room extends OnlineRoom<Seat, Client>, Client extends RoomClient<Seat, Room>> {
  /** 活跃和暂时空置的房间各自拥有独立保留记录。 */
  private readonly reservations = new WeakMap<Room, Reservation<Seat>>();
  /** 从服务器配置读取的空房间保留时间。 */
  private readonly retentionMs: number;

  /** @param expire 游戏回收房间及其对局资源的回调。 */
  constructor(private readonly expire: (room: Room) => void) {
    const seconds = authConfig.roomRetentionSeconds;
    const duration = Number.isFinite(seconds) && seconds >= 0 ? seconds : DEFAULT_RETENTION_SECONDS;
    this.retentionMs = Math.min(duration * MILLISECONDS_PER_SECOND, MAX_TIMEOUT_MS);
  }

  /** 启动和停机时按服务注册或解除账号变更监听。 */
  bindAccountLifecycle(
    rooms: ReadonlyMap<string, Room>, clients: ReadonlySet<Client>, closeRoom: (room: Room) => void, disconnect: (client: Client) => void,
  ): () => void {
    const closeSession = (client: Client): void => {
      disconnect(client);
      closeExpiredRoomSession(client.socket);
    };
    return subscribeAccountLifecycle({
      deleteUser: userId => {
        for (const client of clients) if (client.account?.user_id === userId) closeSession(client);
        for (const room of rooms.values()) {
          if ([...this.seats(room).values()].some(account => account.user_id === userId)) closeRoom(room);
        }
      },
      revokeSession: token => {
        for (const client of clients) if (client.account?.id === token) closeSession(client);
      },
    });
  }

  /** 返回包括离线用户在内的已保留座位。 */
  seats(room: Room): ReadonlyMap<Seat, LoginSessionRow> {
    return this.reservations.get(room)?.seats ?? new Map();
  }

  /** 使用账号 ID 查找座位；其他账号即使知道房间号也无法占用。 */
  seatOf(room: Room, client: Client): Seat | undefined {
    for (const [seat, account] of this.seats(room)) {
      if (account.user_id === client.account?.user_id) return seat;
    }
    return undefined;
  }

  /** 公开在线人数和当前登录用户自己的续玩资格。 */
  lobbyDetails(room: Room, client: Client): { canResume: boolean; onlinePlayers: number } {
    return { canResume: this.seatOf(room, client) !== undefined, onlinePlayers: room.members.size };
  }

  /** 全员离线时只对已占座的用户显示房间。 */
  visibleTo(room: Room, client: Client): boolean {
    return room.members.size > 0 || this.seatOf(room, client) !== undefined;
  }

  /** 没有保留座位的用户只能进入当前仍有成员在线的既有房间。 */
  requireAvailable(room: Room): void {
    if (!room.members.size) throw new Error('该房间暂时仅向原成员开放。');
  }

  /** 绑定或恢复座位，并同步撤销该座位被替换的旧会话。 */
  attach(room: Room, seat: Seat, client: Client, clients: Iterable<Client>): void {
    const { account } = client;
    if (!account || client.socket.readyState !== WebSocket.OPEN) throw new Error('联机连接已失效。');
    for (const other of clients) {
      if (other.membership && other.membership.room !== room && other.account?.user_id === account.user_id
        && other.socket.readyState === WebSocket.OPEN) {
        throw new Error('请先退出当前联机房间。');
      }
    }
    const reservation = this.reservations.get(room) ?? { seats: new Map<Seat, LoginSessionRow>() };
    const previous = reservation.seats.get(seat);
    if (previous && previous.user_id !== account.user_id) throw new Error('该座位已由其他玩家保留。');

    const revoked = previous && previous.id !== account.id
      ? getSqliteManager().revokeOlderRoomSession(account.user_id, previous.id, account.id)
      : undefined;
    if (revoked === account.id) {
      notifySessionRevoked(revoked);
      throw new Error('此登录会话已被更新的会话替代。');
    }

    const displaced = room.members.get(seat);
    if (displaced && displaced !== client) delete displaced.membership;
    room.members.set(seat, client);
    client.membership = { room, seat };
    reservation.seats.set(seat, account);
    clearTimeout(reservation.expiration);
    reservation.expiration = undefined;
    this.reservations.set(room, reservation);

    if (displaced && displaced !== client && (!revoked || displaced.account?.id !== revoked)) {
      if (displaced.account?.id === account.id) displaced.socket.close(ROOM_CONNECTION_CLOSE.Replaced, CONNECTION_REPLACED_REASON);
      else closeExpiredRoomSession(displaced.socket);
    }
    if (revoked) notifySessionRevoked(revoked);
  }

  /** 分离连接但保留座位，在最后一个成员离开后开始计时。 */
  detach(client: Client): Room | undefined {
    const membership = client.membership;
    if (!membership) return undefined;
    delete client.membership;
    const { room, seat } = membership;
    if (room.members.get(seat) !== client) return undefined;
    room.members.delete(seat);
    const reservation = this.reservations.get(room);
    if (reservation && !room.members.size && !reservation.expiration) {
      reservation.expiration = setTimeout(() => {
        if (this.reservations.get(room) === reservation && !room.members.size) this.expire(room);
      }, this.retentionMs);
      reservation.expiration.unref();
    }
    return room;
  }

  /** 真正关闭房间时释放保留座位和计时器。 */
  clear(room: Room): void {
    clearTimeout(this.reservations.get(room)?.expiration);
    this.reservations.delete(room);
  }
}
