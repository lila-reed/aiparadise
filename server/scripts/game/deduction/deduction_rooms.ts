import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { DEDUCTION_EVENT, DEDUCTION_REQUEST, DEDUCTION_SOCKET_PATH, deductionPlayerIds } from '../../../resources/scripts/common/games/deduction/deduction_online_protocol.js';
import { getLoginManager } from '../../login/login_manager';
import type { LoginSessionRow } from '../../../lilanode/server/scripts/sqlite/user.data';
import { DeductionMatch, parseRoomSettings, readObject, type RoomSettings } from './deduction_match';
import { closeExpiredRoomSession, roomPlayerName, RoomPresence } from '../room_presence';

const HOST_SEAT = 'player-1';
const HEARTBEAT_MS = 10_000;
const MAX_MESSAGE_BYTES = 16 * 1024;
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
const ORIGIN_SCHEMES = new Set(['http:', 'https:']);

/** 一条大厅 WebSocket 与它持有的座位。 */
interface Client {
  /** 读取原始登录 Cookie 的升级请求。 */
  request: IncomingMessage;
  /** 到浏览器的连接。 */
  socket: WebSocket;
  /** 服务端确认的登录账号，未登录时仍可浏览大厅。 */
  account?: LoginSessionRow;
  /** 自上次心跳以来是否有回应。 */
  alive: boolean;
  /** 已分配的房间及座位。 */
  membership?: { room: Room; seat: string };
}

/** 一个等待中或已开局的房间。 */
interface Room {
  /** 加入房间使用的标识。 */
  id: string;
  /** 开局前由房主管理的设置。 */
  settings: RoomSettings;
  /** 座位到实际连接的绑定。 */
  members: Map<string, Client>;
  /** 开局后由服务端运行的裁判。 */
  match?: DeductionMatch;
}

/** 管理推理房间及按座位发送的权限过滤状态。 */
export class DeductionRooms {
  private readonly presence = new RoomPresence<string, Room, Client>((room) => this.closeRoom(room, '房间长期无人在线，已自动解散。'));
  private readonly unbindLifecycle: () => void;
  /** 连接到推理大厅的客户端。 */
  private readonly clients = new Set<Client>();
  /** 仍可访问的房间。 */
  private readonly rooms = new Map<string, Room>();
  /** 共用 HTTP 服务的独立 WebSocket 路径。 */
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  /** 检测异常断网及登录撤销。 */
  private readonly heartbeat: NodeJS.Timeout;
  /** 停机处理幂等。 */
  private closed = false;

  constructor(server: Server, options: { attachUpgrade?: boolean } = {}) {
    this.unbindLifecycle = this.presence.bindAccountLifecycle(this.rooms, this.clients,
      room => this.closeRoom(room, '房间成员的账号已删除，房间已关闭。'), client => this.disconnect(client));
    if (options.attachUpgrade !== false) server.on('upgrade', this.upgrade);
    this.heartbeat = setInterval(() => this.checkConnections(), HEARTBEAT_MS);
    this.heartbeat.unref();
    server.once('close', () => {
      server.off('upgrade', this.upgrade);
      this.close();
    });
  }

  /** 将同源连接升级为推理房间长连接。 */
  public handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): boolean => {
    if (request.url?.split('?', 1)[0] !== DEDUCTION_SOCKET_PATH) return false;
    if (this.closed) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return true;
    }
    try {
      const origin = new URL(request.headers.origin ?? '');
      if (!ORIGIN_SCHEMES.has(origin.protocol) || origin.host !== request.headers.host?.toLowerCase()) throw new Error();
    } catch {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return true;
    }
    this.sockets.handleUpgrade(request, socket, head, (websocket) => this.connect(request, websocket));
    return true;
  };

  /** 独立挂载时，只响应推理房间路径。 */
  private upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (!this.handleUpgrade(request, socket, head)) socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
  };

  /** 停止所有推理对局并关闭长连接。 */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unbindLifecycle();
    clearInterval(this.heartbeat);
    for (const room of this.rooms.values()) this.closeRoom(room, '服务器已停止，房间已关闭。');
    for (const { socket } of this.clients) socket.terminate();
    this.sockets.close();
  }

  /** 初始化大厅连接及消息处理。 */
  private connect(request: IncomingMessage, socket: WebSocket): void {
    const client: Client = { request, socket, alive: true, account: getLoginManager().getAuthenticatedUser(request) };
    this.clients.add(client);
    socket.on('pong', () => { client.alive = true; });
    socket.on('error', () => socket.terminate());
    socket.once('close', () => this.disconnect(client));
    socket.on('message', (data, binary) => {
      try {
        let message: unknown;
        if (!binary) {
          try { message = JSON.parse(data.toString()); } catch { /* 由 readObject 报告无效消息。 */ }
        }
        this.receive(client, readObject(message));
      } catch (error) {
        this.send(client, { type: DEDUCTION_EVENT.Error, message: error instanceof Error ? error.message : '圆桌操作失败。' });
      }
    });
    this.sendLobby(client);
  }

  /** 定期检测未应答或登录失效的成员。 */
  private checkConnections(): void {
    for (const client of this.clients) {
      if (!client.alive) {
        this.disconnect(client);
        client.socket.terminate();
      } else if (client.membership && !getLoginManager().getAuthenticatedUser(client.request)) {
        this.disconnect(client);
        closeExpiredRoomSession(client.socket);
      } else if (client.socket.readyState === WebSocket.OPEN) {
        client.alive = false;
        client.socket.ping();
      }
    }
  }

  /** 根据登录和绑定关系处理每条客户端消息。 */
  private receive(client: Client, message: Record<string, unknown>): void {
    const account = getLoginManager().getAuthenticatedUser(client.request);
    if (!account) {
      if (client.membership) {
        this.disconnect(client);
        closeExpiredRoomSession(client.socket);
        return;
      }
      client.account = undefined;
      this.sendLobby(client);
      throw new Error('请登录后创建或加入联机房间。');
    }
    client.account = account;
    if (message.type === DEDUCTION_REQUEST.Create || message.type === DEDUCTION_REQUEST.Join) {
      this.enter(client, message);
      return;
    }
    const membership = client.membership;
    if (!membership || membership.room.id !== message.roomId) throw new Error('请先加入该房间。');
    const { room, seat } = membership;
    switch (message.type) {
      case DEDUCTION_REQUEST.Leave:
        this.depart(client);
        break;
      case DEDUCTION_REQUEST.Configure: {
        this.requireHost(room, client);
        const settings = parseRoomSettings(message.settings);
        const ids = deductionPlayerIds(settings.playerCount);
        if ([...this.presence.seats(room).keys()].some((id) => !ids.includes(id))) throw new Error('调整人数时须保留已入座的玩家。');
        room.settings = settings;
        this.publishRoom(room);
        break;
      }
      case DEDUCTION_REQUEST.Start:
        this.requireHost(room, client);
        if (room.members.size !== room.settings.playerCount) throw new Error('请等待所有玩家到齐再开局。');
        this.requireConnectedPlayers(room);
        room.match = new DeductionMatch(room.settings);
        this.publishRoom(room);
        this.publishMatch(room, room.match);
        break;
      case DEDUCTION_REQUEST.Move:
      case DEDUCTION_REQUEST.Export: {
        const { match } = room;
        if (!match || message.matchId !== match.id) throw new Error('当前联机对局已变更。');
        if (message.type === DEDUCTION_REQUEST.Export) {
          if (!match.finished) throw new Error('请在对局结束后导出回放。');
          this.send(client, { type: DEDUCTION_EVENT.Replay, roomId: room.id, matchId: match.id, dataset: match.exportDataset() });
        } else {
          match.move(seat, message);
          if (match.finished) this.publishRoom(room);
          this.publishMatch(room, match);
        }
        break;
      }
      default: throw new Error('未知的圆桌房间操作。');
    }
  }

  /** 创建房间或自动分配现有房间的首个空座。 */
  private enter(client: Client, message: Record<string, unknown>): void {
    let room: Room;
    if (message.type === DEDUCTION_REQUEST.Create) {
      room = { id: randomUUID(), settings: parseRoomSettings(message.settings), members: new Map() };
    } else {
      const target = typeof message.roomId === 'string' ? this.rooms.get(message.roomId) : undefined;
      if (!target) throw new Error('此房间已开局或关闭。');
      room = target;
      const reservedSeat = this.presence.seatOf(room, client);
      if (reservedSeat !== undefined) {
        this.presence.attach(room, reservedSeat, client, this.clients);
        this.publishRoom(room);
        if (room.match) this.publishMatch(room, room.match, client);
        return;
      }
    }
    const seat = deductionPlayerIds(room.settings.playerCount).find((id) => !this.presence.seats(room).has(id));
    if (!seat) throw new Error('房间已满。');
    if (message.type === DEDUCTION_REQUEST.Join) this.presence.requireAvailable(room);
    if (room.match) throw new Error('此房间已开局或关闭。');
    this.presence.attach(room, seat, client, this.clients);
    this.rooms.set(room.id, room);
    this.publishRoom(room);
  }

  /** 设置和开局权限归等待中的房主。 */
  private requireHost(room: Room, client: Client): void {
    if (client.membership?.seat !== HOST_SEAT || room.match) throw new Error('仅房主可在开局前管理房间。');
  }

  /** 开局前确认所有座位的连接仍有效。 */
  private requireConnectedPlayers(room: Room): void {
    for (const client of room.members.values()) {
      if (client.socket.readyState === WebSocket.OPEN && getLoginManager().getAuthenticatedUser(client.request)) continue;
      this.disconnect(client);
      closeExpiredRoomSession(client.socket);
      throw new Error('有玩家已断线或登录失效。');
    }
  }

  /** 只向持有座位的连接发送该座位的快照。 */
  private publishMatch(room: Room, match: DeductionMatch, target?: Client): void {
    for (const [seat, client] of room.members) {
      if (target && client !== target) continue;
      this.send(client, { type: DEDUCTION_EVENT.State, roomId: room.id, matchId: match.id, ...match.snapshot(seat) });
    }
  }

  /** 同步成员、人数设置和房主权限。 */
  private publishRoom(room: Room): void {
    const reservations = this.presence.seats(room);
    const hostName = roomPlayerName(reservations.get(HOST_SEAT));
    const seats = deductionPlayerIds(room.settings.playerCount).map((id) => {
      const reserved = reservations.get(id);
      return { id, name: reserved?.nickname || reserved?.username || null, online: room.members.has(id) };
    });
    for (const [seat, client] of room.members) {
      this.send(client, {
        type: DEDUCTION_EVENT.Room, id: room.id, seat, host: seat === HOST_SEAT, hostName,
        settings: room.settings, seats, matchId: room.match?.id ?? null, finished: room.match?.finished ?? false,
      });
    }
    this.broadcastLobby();
  }

  /** 向大厅发送公开房间索引。 */
  private sendLobby(client: Client): void {
    this.send(client, {
      type: DEDUCTION_EVENT.Lobby, authenticated: Boolean(client.account),
      rooms: [...this.rooms.values()].filter(room => this.presence.visibleTo(room, client)).map(room => ({
        id: room.id, hostName: roomPlayerName(this.presence.seats(room).get(HOST_SEAT)), mode: room.settings.mode,
        players: this.presence.seats(room).size, capacity: room.settings.playerCount, playing: Boolean(room.match), finished: room.match?.finished ?? false,
        ...this.presence.lobbyDetails(room, client),
      })),
    });
  }

  /** 将公开索引同步给大厅中的连接。 */
  private broadcastLobby(): void {
    for (const client of this.clients) this.sendLobby(client);
  }

  /** 断线通知只处理一次。 */
  private disconnect(client: Client): void {
    if (this.clients.delete(client)) this.depart(client);
  }

  /** 退回大厅，保留座位及对局。 */
  private depart(client: Client): void {
    const room = this.presence.detach(client);
    if (!room) return;
    this.send(client, { type: DEDUCTION_EVENT.Left, roomId: room.id });
    this.publishRoom(room);
  }

  /** 关闭房间后向仍登录的成员交付已结束对局的回放。 */
  private closeRoom(room: Room, message: string): void {
    this.rooms.delete(room.id);
    this.presence.clear(room);
    const dataset = room.members.size ? room.match?.exportDataset() : undefined;
    for (const client of room.members.values()) {
      delete client.membership;
      if (!this.clients.has(client) || !getLoginManager().getAuthenticatedUser(client.request)) continue;
      this.send(client, { type: DEDUCTION_EVENT.Ended, roomId: room.id, message, dataset });
    }
    this.broadcastLobby();
  }

  /** 异常积压的连接交给正常断线流程处理。 */
  private send(client: Client, message: object): void {
    if (!this.clients.has(client) || client.socket.readyState !== WebSocket.OPEN) return;
    if (client.socket.bufferedAmount > MAX_BUFFERED_BYTES) client.socket.terminate();
    else client.socket.send(JSON.stringify(message));
  }
}
