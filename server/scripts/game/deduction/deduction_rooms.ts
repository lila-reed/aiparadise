import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { DEDUCTION_EVENT, DEDUCTION_REQUEST, DEDUCTION_SOCKET_PATH, deductionPlayerIds } from '../../../resources/scripts/common/games/deduction/deduction_online_protocol.js';
import { getLoginManager } from '../../login/login_manager';
import type { LoginSessionRow } from '../../../lilanode/server/scripts/sqlite/user.data';
import { DeductionMatch, parseRoomSettings, readObject, type RoomSettings } from './deduction_match';
import { closeExpiredRoomSession, isSpectator, SpectatorPresence } from '../room_presence';
import { playerProfile } from '../game_players.js';
import type { DeductionAgents } from './deduction_agents.js';
import type { GameSpeech } from '../game_voice.js';
import { GAME_AUDIO } from '../../../resources/scripts/common/games/shared/game_audio.js';

const HOST_SEAT = 'player-1';
const HEARTBEAT_MS = 10_000;
const MAX_MESSAGE_BYTES = 16 * 1024;
const MAX_VOICE_BYTES = Math.ceil(GAME_AUDIO.maxClipBytes / 3) * 4 + MAX_MESSAGE_BYTES;
const MAX_BUFFERED_BYTES = Math.ceil(GAME_AUDIO.maxMatchBytes / 3) * 4 + 2 * 1024 * 1024;
const ORIGIN_SCHEMES = new Set(['http:', 'https:']);
type RoomAgents = Pick<DeductionAgents, 'list' | 'requirePlayer' | 'decide'>;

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
  /** 创建者的登录账号，和座位无关。 */
  hostId: number;
  /** 开局前由房主管理的设置。 */
  settings: RoomSettings;
  /** 座位到实际连接的绑定。 */
  members: Map<string, Client>;
  /** AI 不占真人登录会话，只有服务端可以控制这些座位。 */
  aiPlayers: Map<string, ReturnType<RoomAgents['requirePlayer']>>;
  /** 开局后由服务端运行的裁判。 */
  match?: DeductionMatch;
}

/** 管理推理房间及按座位发送的权限过滤状态。 */
export class DeductionRooms {
  private readonly presence = new SpectatorPresence<Room, Client>((room) => this.closeRoom(room, '房间长期无人在线，已自动解散。'));
  private readonly unbindLifecycle: () => void;
  /** 连接到推理大厅的客户端。 */
  private readonly clients = new Set<Client>();
  /** 仍可访问的房间。 */
  private readonly rooms = new Map<string, Room>();
  /** 共用 HTTP 服务的独立 WebSocket 路径。 */
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_VOICE_BYTES });
  /** 检测异常断网及登录撤销。 */
  private readonly heartbeat: NodeJS.Timeout;
  /** 停机处理幂等。 */
  private closed = false;

  private readonly agents?: RoomAgents;
  private readonly speech?: GameSpeech;

  constructor(server: Server, options: { attachUpgrade?: boolean; agents?: RoomAgents; speech?: GameSpeech } = {}) {
    this.agents = options.agents;
    this.speech = options.speech;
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
    socket.on('message', async (data, binary) => {
      try {
        let message: unknown;
        if (!binary) {
          try { message = JSON.parse(data.toString()); } catch { /* 由 readObject 报告无效消息。 */ }
        }
        const command = readObject(message);
        if (command.type !== DEDUCTION_REQUEST.Voice && Buffer.isBuffer(data) && data.length > MAX_MESSAGE_BYTES) {
          throw new Error('房间指令过长。');
        }
        await this.receive(client, command);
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
  private async receive(client: Client, message: Record<string, unknown>): Promise<void> {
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
    if (message.type === DEDUCTION_REQUEST.AIUsers) {
      const users = (this.agents?.list() ?? []).map(user =>
        this.speech?.hasGameVoice(user.id) ? { ...user, hasVoice: true } : user);
      this.send(client, { type: DEDUCTION_EVENT.AIUsers, users, asrEntries: this.speech?.listGameASR() ?? [] });
      return;
    }
    if (message.type === DEDUCTION_REQUEST.Create || message.type === DEDUCTION_REQUEST.Join || message.type === DEDUCTION_REQUEST.Watch) {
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
        const settings = parseRoomSettings(message.settings, seat !== HOST_SEAT);
        const ids = deductionPlayerIds(settings.playerCount);
        const reserved = this.presence.players(room);
        if ([...reserved.keys()].some(id => !ids.includes(id) || settings.aiUserIds?.[ids.indexOf(id)])) {
          throw new Error('调整设置时须保留已入座的真人玩家，包括离线座位。');
        }
        room.aiPlayers = this.resolveAIPlayers(settings);
        room.settings = settings;
        this.publishRoom(room);
        break;
      }
      case DEDUCTION_REQUEST.Start:
        this.requireHost(room, client);
        if (room.members.size - this.presence.spectators(room) + room.aiPlayers.size !== room.settings.playerCount) throw new Error('请等待所有玩家到齐再开局。');
        this.requireConnectedPlayers(room);
        room.aiPlayers = this.resolveAIPlayers(room.settings);
        room.match = new DeductionMatch(room.settings, this.agents && room.aiPlayers.size ? {
          agents: this.agents,
          speech: this.speech,
          profiles: deductionPlayerIds(room.settings.playerCount).map((id, index) =>
            playerProfile(id, index, room.aiPlayers.get(id)?.id ?? room.members.get(id)?.account?.user_id)),
          onChange: match => this.afterMove(room, match),
          onFailure: () => this.closeRoom(room, '裁判无法继续推理对局，房间已关闭。'),
        } : undefined);
        this.publishRoom(room);
        this.publishMatch(room, room.match);
        room.match.resume();
        break;
      case DEDUCTION_REQUEST.Move:
      case DEDUCTION_REQUEST.Voice:
      case DEDUCTION_REQUEST.ReplayVoice:
      case DEDUCTION_REQUEST.Export: {
        if (isSpectator(seat) && message.type !== DEDUCTION_REQUEST.ReplayVoice) throw new Error('观战席只能查看公共信息。');
        const { match } = room;
        if (!match || message.matchId !== match.id) throw new Error('当前联机对局已变更。');
        if (message.type === DEDUCTION_REQUEST.ReplayVoice) {
          const clip = match.replayAudio(isSpectator(seat) ? null : seat, message.clipId);
          this.send(client, { type: DEDUCTION_EVENT.Voice, roomId: room.id, matchId: match.id, clip, manual: true });
        } else if (message.type === DEDUCTION_REQUEST.Export) {
          if (!match.finished) throw new Error('请在对局结束后导出回放。');
          this.send(client, { type: DEDUCTION_EVENT.Replay, roomId: room.id, matchId: match.id, dataset: this.replay(room, match, seat) });
        } else {
          if (message.type === DEDUCTION_REQUEST.Voice) {
            if (!await match.voiceMove(seat, message)) return;
          } else match.move(seat, message);
          this.afterMove(room, match);
          match.resume();
        }
        break;
      }
      default: throw new Error('未知的圆桌房间操作。');
    }
  }

  /** 配置与开局均重新查询 AI 用户和当前玩法可用连接，不接受客户端传来的角色资料。 */
  private resolveAIPlayers(settings: RoomSettings): Room['aiPlayers'] {
    if (settings.asrId && !this.speech?.listGameASR().some(entry => entry.id === settings.asrId)) {
      throw new Error('语音识别连接已不可用，请重新选择。');
    }
    const players: Room['aiPlayers'] = new Map();
    const seats = deductionPlayerIds(settings.playerCount);
    settings.aiUserIds?.forEach((id, index) => {
      if (id === null) return;
      if (!this.agents) throw new Error('当前未启用 AI 用户。');
      players.set(seats[index], this.agents.requirePlayer(id, settings.mode));
    });
    return players;
  }

  /** 真人和 AI 同样逐步广播，完成最后一步时先更新房间状态。 */
  private afterMove(room: Room, match: DeductionMatch) {
    if (match.finished) this.publishRoom(room);
    this.publishMatch(room, match);
  }

  /** 回放只补充 AI 昵称，不写入账号、模型或人格配置。 */
  private replay(room: Room, match: DeductionMatch, seat: string) {
    const dataset = match.exportDataset(seat);
    if (!room.aiPlayers.size) return dataset;
    return { ...dataset, aiNames: Object.fromEntries([...room.aiPlayers].map(([seat, ai]) => [seat, ai.name])) };
  }

  /** 创建房间或自动分配现有房间的首个空座。 */
  private enter(client: Client, message: Record<string, unknown>): void {
    if (message.type === DEDUCTION_REQUEST.Create) {
      const watch = message.spectator === true;
      const settings = parseRoomSettings(message.settings, watch);
      const room: Room = { id: randomUUID(), hostId: client.account!.user_id, settings,
        members: new Map(), aiPlayers: this.resolveAIPlayers(settings) };
      this.presence.attach(room, watch ? this.presence.watchKey(client) : HOST_SEAT, client, this.clients);
      this.rooms.set(room.id, room);
      this.publishRoom(room);
      return;
    }
    const room = typeof message.roomId === 'string' ? this.rooms.get(message.roomId) : undefined;
    if (!room) throw new Error('此房间已关闭。');
    const existing = this.presence.seatOf(room, client);
    const replacing = existing && room.members.get(existing) !== client;
    this.presence.enter(room, client, this.clients, message.type === DEDUCTION_REQUEST.Watch, Boolean(room.match), () => {
      const seat = deductionPlayerIds(room.settings.playerCount).find(id => !room.aiPlayers.has(id) && !this.presence.seats(room).has(id));
      if (!seat) throw new Error('房间已满。');
      return seat;
    });
    this.publishRoom(room);
    if (room.match) {
      if (existing && replacing) room.match.cancelVoice(existing);
      this.publishMatch(room, room.match, client);
      room.match.resume();
    }
  }

  /** 设置和开局权限归等待中的房主。 */
  private requireHost(room: Room, client: Client): void {
    if (!this.presence.isHost(room, client) || room.match) throw new Error('仅房主可在开局前管理房间。');
  }

  /** 开局前确认所有座位的连接仍有效。 */
  private requireConnectedPlayers(room: Room): void {
    for (const [key, client] of room.members) {
      if (isSpectator(key)) continue;
      if (client.socket.readyState === WebSocket.OPEN && getLoginManager().getAuthenticatedUser(client.request)) continue;
      this.disconnect(client);
      closeExpiredRoomSession(client.socket);
      throw new Error('有玩家已断线或登录失效。');
    }
  }

  /** 只向持有座位的连接发送该座位的快照。 */
  private publishMatch(room: Room, match: DeductionMatch, target?: Client): void {
    let shared: ReturnType<typeof match.spectatorSnapshot> | undefined;
    for (const [seat, client] of room.members) {
      if (target && client !== target) continue;
      const spectator = isSpectator(seat);
      const frame = spectator ? shared ??= match.spectatorSnapshot() : match.snapshot(seat);
      this.send(client, { type: DEDUCTION_EVENT.State, roomId: room.id, matchId: match.id, spectator, ...frame });
      // 只取该接收者的可见气泡。入房、重连和发言者本人不自动播放上一段录音。
      const clip = !target && frame.lastSpeech?.playerId !== seat && match.liveAudio(frame.lastSpeech);
      if (clip) this.send(client, { type: DEDUCTION_EVENT.Voice, roomId: room.id, matchId: match.id, clip });
    }
  }

  /** 同步成员、人数设置和房主权限。 */
  private publishRoom(room: Room): void {
    const reservations = this.presence.seats(room);
    const hostName = this.presence.hostName(room);
    const spectators = this.presence.spectators(room);
    const seats = deductionPlayerIds(room.settings.playerCount).map((id) => {
      const ai = room.aiPlayers.get(id);
      if (ai) return { id, name: ai.name, avatarPath: ai.avatarPath, ai: true, online: true };
      const reserved = reservations.get(id);
      return { id, name: reserved?.nickname || reserved?.username || null, online: room.members.has(id) };
    });
    for (const [seat, client] of room.members) {
      this.send(client, {
        type: DEDUCTION_EVENT.Room, id: room.id, seat: isSpectator(seat) ? null : seat, spectator: isSpectator(seat),
        spectators, host: this.presence.isHost(room, client), hostName,
        settings: room.settings, seats, matchId: room.match?.id ?? null, finished: room.match?.finished ?? false,
      });
    }
    this.broadcastLobby();
  }

  /** 向大厅发送公开房间索引。 */
  private sendLobby(client: Client): void {
    this.send(client, {
      type: DEDUCTION_EVENT.Lobby, authenticated: Boolean(client.account),
      aiEnabled: Boolean(this.agents && client.account),
      rooms: [...this.rooms.values()].filter(room => this.presence.visibleTo(room, client)).map(room => ({
        id: room.id, hostName: this.presence.hostName(room), mode: room.settings.mode,
        players: this.presence.players(room).size + room.aiPlayers.size, aiCount: room.aiPlayers.size,
        capacity: room.settings.playerCount, playing: Boolean(room.match), finished: room.match?.finished ?? false,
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
    const seat = client.membership?.seat;
    const room = this.presence.detach(client);
    if (!room) return;
    if (seat && !isSpectator(seat)) {
      room.match?.cancelVoice(seat);
      if (!room.members.size) room.match?.pause();
    }
    this.send(client, { type: DEDUCTION_EVENT.Left, roomId: room.id });
    this.publishRoom(room);
  }

  /** 关闭房间后向仍登录的成员交付已结束对局的回放。 */
  private closeRoom(room: Room, message: string): void {
    room.match?.pause();
    this.rooms.delete(room.id);
    this.presence.clear(room);
    for (const [key, client] of room.members) {
      delete client.membership;
      if (!this.clients.has(client) || !getLoginManager().getAuthenticatedUser(client.request)) continue;
      const dataset = !isSpectator(key) && room.match?.finished ? this.replay(room, room.match, key) : undefined;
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
