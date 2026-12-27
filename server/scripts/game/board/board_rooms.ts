import { randomInt, randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket, WebSocketServer } from 'ws';
import type { LoginSessionRow } from '../../../lilanode/server/scripts/sqlite/user.data.js';
import { getLogManager } from '../../../lilanode/server/scripts/utility/log_manager.js';
import { getLoginManager } from '../../login/login_manager.js';
import { closeExpiredRoomSession, isSpectator, roomPlayerName, SpectatorPresence } from '../room_presence.js';
import { BoardGame } from '../../../resources/scripts/common/games/board/board_game.js';
import { BOARD_SEATS, DEFAULT_LEVEL, MIN_BOT_MOVE_MS, getBoardVariant, getBoardLevel, getBoardOptions } from '../../../resources/scripts/common/games/board/board_rules.js';
import {
  BOARD_EVENT as Event, BOARD_PHASE as Phase, BOARD_REQUEST as Request, BOARD_SOCKET_PATH,
} from '../../../resources/scripts/common/games/board/board_online_protocol.js';
import { BoardBotQueue } from './board_bot_queue.js';

const HEARTBEAT_MS = 10_000;
const MAX_MESSAGE_BYTES = 8 * 1024;
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
const RANDOM_RANGE = 2 ** 32;
const ORIGINS = new Set(['http:', 'https:']);
type Frame = Record<string, unknown>;
type Move = Parameters<BoardGame['submitAction']>[1];

/** 连接只保存服务端校验过的会话和当前绑定。 */
interface Client {
  request: IncomingMessage;
  socket: WebSocket;
  account?: LoginSessionRow;
  alive: boolean;
  membership?: { room: Room; seat: string };
}

/** 房主身份独立于先后手。Bot 不占用房间的真人席位。 */
interface Room {
  id: string;
  hostId: number;
  variant: string;
  level: string;
  playerCount: number;
  botSeats: Set<number>;
  forbidden: boolean;
  warnThree: boolean;
  warnFour: boolean;
  members: Map<string, Client>;
  match?: BoardGame;
  matchId?: string;
  /** 已同意下一局的真人座位。 */
  ready: Set<number>;
  /** 取消正在排队或运行的这一手。 */
  search?: AbortController;
}

/** 拒绝数组及非对象消息。 */
function frame(data: unknown): Frame {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new TypeError('无效的棋馆请求。');
  return data as Frame;
}

/** 非玩家任何时候都只能读取观众视角。 */
function seatIndex(key: string): number | null {
  return isSpectator(key) ? null : BOARD_SEATS.indexOf(key);
}

/** 棋馆的权威裁判，处理同源连接、席位续用、观战、走棋和回放。 */
export class BoardRooms {
  private readonly clients = new Set<Client>();
  private readonly rooms = new Map<string, Room>();
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  private readonly queue = new BoardBotQueue();
  private readonly presence = new SpectatorPresence<Room, Client>(room => this.end(room, '房间长期无人在线，已自动解散。'));
  private readonly heartbeat: NodeJS.Timeout;
  private readonly unbind: () => void;
  private closed = false;

  constructor(server: Server, options: { attachUpgrade?: boolean } = {}) {
    if (options.attachUpgrade !== false) server.on('upgrade', this.upgrade);
    this.heartbeat = setInterval(() => this.checkConnections(), HEARTBEAT_MS);
    this.heartbeat.unref();
    this.unbind = this.presence.bindAccountLifecycle(this.rooms, this.clients,
      room => this.end(room, '有成员的账号已删除，房间已关闭。'), client => this.disconnect(client));
    server.once('close', () => { server.off('upgrade', this.upgrade); this.close(); });
  }

  /** 独立测试和宿主插件使用同一套升级检查。 */
  public handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): boolean => {
    if (request.url?.split('?', 1)[0] !== BOARD_SOCKET_PATH) return false;
    if (this.closed) { socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'); return true; }
    try {
      const origin = new URL(request.headers.origin ?? '');
      if (!ORIGINS.has(origin.protocol) || origin.host !== request.headers.host?.toLowerCase()) throw new Error();
    } catch {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return true;
    }
    this.sockets.handleUpgrade(request, socket, head, websocket => this.connect(request, websocket));
    return true;
  };

  /** 停机时不等待正在计算的棋局。 */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    this.unbind();
    for (const room of this.rooms.values()) this.end(room, '棋馆已停止服务。');
    for (const client of this.clients) client.socket.terminate();
    this.sockets.close();
  }

  private upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (!this.handleUpgrade(request, socket, head)) socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
  };

  private connect(request: IncomingMessage, socket: WebSocket): void {
    const client: Client = { request, socket, alive: true, account: getLoginManager().getAuthenticatedUser(request) };
    this.clients.add(client);
    socket.on('pong', () => { client.alive = true; });
    socket.once('close', () => this.disconnect(client));
    socket.on('error', () => socket.terminate());
    socket.on('message', (raw, binary) => {
      if (this.closed || !this.clients.has(client)) return;
      try {
        let message: unknown;
        if (!binary) {
          try { message = JSON.parse(raw.toString()); } catch { /* 由 frame 统一拒绝 */ }
        }
        this.receive(client, frame(message));
      } catch (error) {
        this.send(client, { type: Event.Error, message: error instanceof Error ? error.message : '棋馆操作失败。' });
      }
    });
    this.lobby(client);
  }

  /** 每次请求重新认证，房间号、局号、版本及行动方均由服务端验证。 */
  private receive(client: Client, message: Frame): void {
    client.account = getLoginManager().getAuthenticatedUser(client.request);
    if (!client.account) {
      if (client.membership) { this.disconnect(client); closeExpiredRoomSession(client.socket); return; }
      throw new Error('请先登录，再创建或加入房间。');
    }
    const { type, roomId, matchId } = message;
    if (type === Request.Create || type === Request.Join || type === Request.Watch) {
      if (client.membership && (type === Request.Create || client.membership.room.id !== roomId)) {
        throw new Error('请先离开当前房间。');
      }
      this.enter(client, message);
      return;
    }
    const member = client.membership;
    if (!member || member.room.id !== roomId) throw new Error('请先加入对应的棋馆房间。');
    const { room } = member;
    if (type === Request.Leave) { this.leave(client); return; }
    if (type === Request.Start || type === Request.Close || type === Request.Configure) {
      if (!this.presence.isHost(room, client)) throw new Error('只有房主可以执行此操作。');
      if (type === Request.Close) this.end(room, '房主已解散房间。');
      else if (type === Request.Configure) this.configure(room, message);
      else {
        if (room.match) throw new Error('该房间已经开局。');
        this.start(room);
      }
      return;
    }
    const game = room.match;
    if (!game || room.matchId !== matchId) throw new Error('请确认当前棋局。');
    if (type === Request.Export) {
      if (!game.finished) throw new Error('本局结束后才能导出棋谱。');
      this.send(client, { type: Event.Replay, roomId, matchId, dataset: game.exportReplay() });
      return;
    }
    if (type === Request.Rematch) {
      if (!game.finished) throw new Error('本局尚未结束。');
      if (room.botSeats.size === room.playerCount) {
        if (!this.presence.isHost(room, client)) throw new Error('只有房主可以开始全 Bot 房的下一局。');
        this.start(room);
        return;
      }
      const readySeat = seatIndex(member.seat);
      if (readySeat === null) throw new Error('观战席不能同意再来一局。');
      room.ready.add(readySeat);
      if (this.canRestart(room)) this.start(room);
      else this.publishRoom(room);
      return;
    }
    const seat = seatIndex(member.seat);
    if (seat === null) throw new Error('观战席不能参与对局操作。');
    if (message.revision !== game.revision) throw new Error('棋步已过期，请根据最新局面重试。');
    if (type === Request.Move) game.submitAction(seat, frame(message.decision) as Move);
    else if (type === Request.Resign) {
      game.resign(seat);
      this.cancelSearch(room);
    } else throw new Error('未知的棋馆操作。');
    this.afterMove(room);
  }

  /** 只能恢复自己的席位，旁观者即使知道房间号也不能占用预留席。 */
  private enter(client: Client, message: Frame): void {
    let room: Room;
    if (message.type === Request.Create) {
      const { humanCount, seat = 0, level = DEFAULT_LEVEL } = message;
      if (typeof message.variant !== 'string' || typeof level !== 'string') throw new TypeError('请选择玩法和棋力。');
      const options = getBoardOptions(message.variant, message);
      const botSeats = this.botSeats(message.botSeats, options.playerCount, humanCount, seat);
      room = {
        id: randomUUID(), variant: getBoardVariant(message.variant).id, level: getBoardLevel(level).id,
        hostId: client.account!.user_id, playerCount: options.playerCount, botSeats,
        forbidden: options.forbidden, warnThree: options.warnThree, warnFour: options.warnFour,
        members: new Map(), ready: new Set(),
      };
      const initialSeat = typeof seat === 'number' ? seat : 0;
      const key = message.spectator === true ? this.presence.watchKey(client) : BOARD_SEATS[initialSeat];
      if (message.spectator !== true && (typeof seat !== 'number' || !Number.isInteger(initialSeat)
        || initialSeat < 0 || initialSeat >= options.playerCount || botSeats.has(initialSeat))) {
        throw new RangeError('请选择有效的座位。');
      }
      this.presence.attach(room, key, client, this.clients);
      this.rooms.set(room.id, room);
    } else {
      const existing = typeof message.roomId === 'string' && this.rooms.get(message.roomId);
      if (!existing) throw new Error('房间不存在或已解散。');
      room = existing;
      this.presence.enter(room, client, this.clients, message.type === Request.Watch || message.spectator === true, !!room.match, () => {
        const players = this.presence.players(room);
        if (message.seat !== undefined && (typeof message.seat !== 'number' || !Number.isInteger(message.seat))) {
          throw new RangeError('请选择有效的座位。');
        }
        const requested = typeof message.seat === 'number' ? message.seat : undefined;
        const key = requested === undefined
          ? BOARD_SEATS.find((seat, i) => i < room.playerCount && !room.botSeats.has(i) && !players.has(seat))
          : requested >= 0 && requested < room.playerCount && !room.botSeats.has(requested) && !players.has(BOARD_SEATS[requested])
            ? BOARD_SEATS[requested] : undefined;
        if (!key) throw new Error('棋桌已满，可选择观战。');
        return key;
      });
    }
    if (this.canRestart(room)) { this.start(room); return; }
    this.publishRoom(room);
    if (room.match) {
      this.publishState(room, client);
      this.schedule(room);
    }
  }

  private canRestart(room: Room): boolean {
    return !!room.match?.finished && room.botSeats.size < room.playerCount
      && BOARD_SEATS.slice(0, room.playerCount).every((key, i) => room.botSeats.has(i)
      || (room.ready.has(i) && room.members.has(key)));
  }

  /** 兼容旧的单人对 Bot 建房格式，并校验显式 Bot 座位。 */
  private botSeats(value: unknown, playerCount: number, humanCount: unknown, seat: unknown): Set<number> {
    let seats: unknown[];
    if (value === undefined) {
      if (humanCount === 1 && playerCount === 2 && Number.isInteger(seat) && (seat === 0 || seat === 1)) {
        seats = [1 - (seat as number)];
      } else if (humanCount !== playerCount && humanCount !== undefined) {
        throw new RangeError('请选择有效的座位。');
      } else seats = [];
    } else {
      if (!Array.isArray(value)) throw new TypeError('Bot 座位设置无效。');
      seats = value;
    }
    const result = new Set<number>();
    for (const item of seats) {
      if (!Number.isInteger(item) || (item as number) < 0 || (item as number) >= playerCount || result.has(item as number)) {
        throw new RangeError('Bot 座位设置无效。');
      }
      result.add(item as number);
    }
    return result;
  }

  /** 房主可在开局前调整桌规，但不能移除已经坐下的真人。 */
  private configure(room: Room, message: Frame): void {
    if (room.match) throw new Error('开局后不能修改棋桌设置。');
    const variant = typeof message.variant === 'string' ? getBoardVariant(message.variant).id : room.variant;
    const options = getBoardOptions(variant, message);
    const level = typeof message.level === 'string' ? getBoardLevel(message.level).id : room.level;
    const botSeats = this.botSeats(message.botSeats, options.playerCount, undefined, undefined);
    for (const [key] of this.presence.players(room)) {
      const index = BOARD_SEATS.indexOf(key);
      if (index >= options.playerCount || botSeats.has(index)) throw new Error('设置必须保留已入座的真人玩家。');
    }
    room.variant = variant;
    room.level = level;
    room.playerCount = options.playerCount;
    room.botSeats = botSeats;
    room.forbidden = options.forbidden;
    room.warnThree = options.warnThree;
    room.warnFour = options.warnFour;
    room.ready.clear();
    this.publishRoom(room);
  }

  /** 只有真人全部在线且仍然登录时才能开局。 */
  private start(room: Room): void {
    for (const [index, seat] of BOARD_SEATS.entries()) {
      if (index >= room.playerCount || room.botSeats.has(index)) continue;
      const client = room.members.get(seat);
      if (!client || client.socket.readyState !== WebSocket.OPEN || !getLoginManager().getAuthenticatedUser(client.request)) {
        throw new Error('请等待所有真人玩家入座并上线。');
      }
    }
    room.ready.clear();
    room.matchId = randomUUID();
    room.match = new BoardGame({ variant: room.variant, random: () => randomInt(RANDOM_RANGE) / RANDOM_RANGE,
      ...getBoardOptions(room.variant, room) });
    this.publishRoom(room);
    this.afterMove(room);
  }

  /** 大厅不发送棋局和登录资料。 */
  private summary(room: Room, client: Client) {
    const capacity = room.playerCount - room.botSeats.size;
    return {
      id: room.id, variant: room.variant, host: this.presence.hostName(room), level: room.level, capacity,
      playerCount: room.playerCount, botSeats: [...room.botSeats], forbidden: room.forbidden,
      warnThree: room.warnThree, warnFour: room.warnFour,
      botSeat: room.botSeats.size === 1 ? [...room.botSeats][0] : null,
      players: this.presence.players(room).size, ...this.presence.lobbyDetails(room, client),
      phase: !room.match ? Phase.Waiting : room.match.finished ? Phase.Finished : Phase.Playing,
    };
  }

  private lobby(client: Client): void {
    const rooms = [...this.rooms.values()].filter(room => this.presence.visibleTo(room, client))
      .map(room => this.summary(room, client));
    this.send(client, { type: Event.Lobby, authenticated: !!client.account, rooms });
  }

  private broadcastLobby(): void {
    if (!this.closed) for (const client of this.clients) if (!client.membership) this.lobby(client);
  }

  /** 向在场成员公布入座和在线状态，观众使用空座位表示。 */
  private publishRoom(room: Room): void {
    const players = this.presence.players(room);
    const seats = BOARD_SEATS.slice(0, room.playerCount);
    const names = seats.map((key, i) => room.botSeats.has(i) ? getBoardLevel(room.level).name + ' Bot'
      : players.has(key) ? roomPlayerName(players.get(key)) : null);
    const online = seats.map((key, i) => room.botSeats.has(i) || room.members.has(key));
    for (const [key, client] of room.members) {
      this.send(client, { type: Event.Room, room: {
        ...this.summary(room, client), seat: seatIndex(key), isHost: this.presence.isHost(room, client),
        names, online, matchId: room.matchId ?? null, readySeats: [...room.ready],
      } });
    }
    this.broadcastLobby();
  }

  private publishState(room: Room, target?: Client): void {
    const game = room.match!;
    for (const [key, client] of room.members) {
      if (target && client !== target) continue;
      this.send(client, { type: Event.State, roomId: room.id, matchId: room.matchId,
        revision: game.revision, state: game.getState(seatIndex(key)) });
    }
  }

  private afterMove(room: Room): void {
    if (room.match?.finished) {
      this.cancelSearch(room);
      this.publishRoom(room);
    }
    this.publishState(room);
    this.schedule(room);
  }

  /** 认输和离线都要释放当前搜索标记，以便续局或回房时能重新调度。 */
  private cancelSearch(room: Room): void {
    room.search?.abort();
    room.search = undefined;
  }

  /** Bot 与玩家使用同一裁判入口。停着时允许同一方连续思考，迟到响应不能写入新局。 */
  private schedule(room: Room): void {
    const game = room.match;
    const seat = game?.turn;
    if (!game || game.finished || seat === undefined || !room.botSeats.has(seat) || room.search) return;
    if (!this.hasOnlineSearchAudience(room)) return;
    const revision = game.revision;
    const job = new AbortController();
    room.search = job;
    const position = game.getState(seat).position;
    const started = performance.now();
    this.queue.search({ variant: room.variant, position, level: room.level }, job.signal).then(async move => {
      const remaining = MIN_BOT_MOVE_MS - (performance.now() - started);
      if (move && remaining > 0) await delay(remaining, undefined, { signal: job.signal });
      if (job.signal.aborted || room.search !== job || room.match !== game || game.revision !== revision) return;
      if (!move) throw new Error('Bot 没有返回走法。');
      game.submitAction(seat, move);
      room.search = undefined;
      this.afterMove(room);
    }).catch(error => {
      if (job.signal.aborted) return;
      getLogManager().error('BoardRooms', '棋局搜索失败', { roomId: room.id, error });
      this.end(room, '棋局搜索意外中止，请重新开局。');
    });
  }

  /** 断线保留玩家席位和房主身份。没有在线成员时释放搜索资源。 */
  private leave(client: Client): void {
    const room = this.presence.detach(client);
    if (!room) return;
    if (!this.hasOnlineSearchAudience(room)) this.cancelSearch(room);
    this.send(client, { type: Event.Left, roomId: room.id });
    this.publishRoom(room);
  }

  /** 真人全员离线时暂停。余下参赛者都是 Bot 时，有在线观众即可继续。 */
  private hasOnlineSearchAudience(room: Room): boolean {
    if (!room.members.size) return false;
    const humans = BOARD_SEATS.slice(0, room.playerCount)
      .filter((_, i) => !room.botSeats.has(i) && !room.match?.hasResigned(i));
    return !humans.length || humans.some(key => room.members.has(key));
  }

  private end(room: Room, message: string): void {
    this.rooms.delete(room.id);
    this.presence.clear(room);
    this.cancelSearch(room);
    for (const client of room.members.values()) {
      delete client.membership;
      this.send(client, { type: Event.Ended, roomId: room.id, message });
    }
    room.members.clear();
    this.broadcastLobby();
  }

  private disconnect(client: Client): void {
    if (this.clients.delete(client)) this.leave(client);
  }

  private checkConnections(): void {
    for (const client of this.clients) {
      if (!client.alive) { this.disconnect(client); client.socket.terminate(); }
      else if (client.membership && !getLoginManager().getAuthenticatedUser(client.request)) {
        this.disconnect(client);
        closeExpiredRoomSession(client.socket);
      } else {
        client.alive = false;
        if (client.socket.readyState === WebSocket.OPEN) client.socket.ping();
      }
    }
  }

  private send(client: Client, message: object): void {
    if (!this.clients.has(client) || client.socket.readyState !== WebSocket.OPEN) return;
    if (client.socket.bufferedAmount > MAX_BUFFERED_BYTES) client.socket.terminate();
    else client.socket.send(JSON.stringify(message));
  }
}
