import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import {
  INTERACTION_EVENT,
  INTERACTION_REQUEST,
  INTERACTION_SEAT_TYPE,
  INTERACTION_SOCKET_PATH,
} from '../../../resources/scripts/common/games/interaction/interaction_online_protocol.js';
import { createInteractionPlayerIds } from '../../../resources/scripts/common/games/interaction/interaction_rules.js';
import { getLoginManager } from '../../login/login_manager';
import { INTERACTION_AUDIO } from '../../../resources/scripts/common/games/interaction/interaction_audio.js';
import { playerProfile } from '../game_players.js';
import type { GameSpeech } from './interaction_voice.js';
import type { PlayerProfile } from './interaction_prompt.js';
import type { LoginSessionRow } from '../../../lilanode/server/scripts/sqlite/user.data';
import { getLogManager } from '../../../lilanode/server/scripts/utility/log_manager';
import { closeExpiredRoomSession, isSpectator, SpectatorPresence } from '../room_presence';
import type { InteractionAgents } from './interaction_agents.js';
import {
  InteractionMatch,
  parseRoomSettings,
  readObject,
  type InteractionRoomSettings,
} from './interaction_match';

const HOST_SEAT = 'player-1';
const HEARTBEAT_MS = 10_000;
const MAX_MESSAGE_BYTES = 16 * 1024;
const MAX_VOICE_BYTES = Math.ceil(INTERACTION_AUDIO.maxClipBytes / 3) * 4 + MAX_MESSAGE_BYTES;
// 多人回答同时公开时允许一局内的音频连续发送。
const MAX_BUFFERED_BYTES = Math.ceil(INTERACTION_AUDIO.maxMatchBytes / 3) * 4 + 2 * 1024 * 1024;
const ORIGIN_SCHEMES = new Set(['http:', 'https:']);
const LOG_SOURCE = 'interaction_rooms.ts';

/** 等待大厅或已分配到互动社交游戏座位的一条连接。 */
interface Client {
  /** 同源登录 Cookie 所属的升级请求。 */
  request: IncomingMessage;
  /** 向该玩家推送私有状态的 WebSocket。 */
  socket: WebSocket;
  /** 已校验的登录账户，未登录游客只能浏览房间列表。 */
  account?: LoginSessionRow;
  /** 最近一次心跳是否得到回应。 */
  alive: boolean;
  /** 当前加入的房间和分配到的座位。 */
  membership?: { room: Room; seat: string };
}

/** 房间的规则、成员、累计积分与运行中的对局。 */
interface Room {
  /** 房间唯一标识。 */
  id: string;
  /** 房主账号与参赛座位分开保存。 */
  hostId: number;
  /** 当前等待/生效中的规则配置。 */
  settings: InteractionRoomSettings;
  /** 经过校验的 AI 座位公开资料，不占用真人重连名额。 */
  aiPlayers: Map<number, ReturnType<InteractionAgents['requirePlayer']>>;
  /** 在线真人成员按座位 ID 索引。 */
  members: Map<string, Client>;
  /** 房间内各座位累计积分。 */
  scores: Record<string, number>;
  /** 最近一次完赛本局得分。 */
  lastMatchScores: Record<string, number>;
  /** 已完赛局数。 */
  matchCount: number;
  /** 正在异步加载词库开局的标记，防止并发重复开局。 */
  starting: boolean;
  /** 正在运行或刚结束的权威对局。 */
  match?: InteractionMatch;
  /** 本局是否已进入终局。 */
  finished: boolean;
  /** 本局是否已将积分计入房间累计分数。 */
  matchSettled: boolean;
}

/** 初始化或同步各座位累计积分映射。 */
function syncRoomScores(previous: Record<string, number>, playerCount: number): Record<string, number> {
  const seatIds = createInteractionPlayerIds(playerCount);
  return Object.fromEntries(seatIds.map((seatId) => [seatId, previous[seatId] ?? 0]));
}

/** 提供互动社交游戏房间大厅、登录鉴权、座位分配和私有快照推送。 */
export class InteractionRooms {
  /** 所有已连接的大厅及房间客户端。 */
  private readonly clients = new Set<Client>();
  /** 当前开放中的房间集合。 */
  private readonly rooms = new Map<string, Room>();
  /** 不直接监听端口的 WebSocket 服务端。 */
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_VOICE_BYTES });
  /** 定时清理断线和失效会话的连接。 */
  private readonly heartbeat: NodeJS.Timeout;
  /** 停机与 close 回调互斥标记。 */
  private closed = false;
  private readonly presence = new SpectatorPresence<Room, Client>((room) => this.closeRoom(room, '房间长期无人在线，已自动解散。'));
  private readonly unbindAccountLifecycle: () => void;
  /** 未启用 AI 用户时只提供真人和普通 Bot。 */
  private readonly agents?: InteractionAgents;
  private readonly speech?: GameSpeech;

  constructor(server: Server, options: { attachUpgrade?: boolean; agents?: InteractionAgents; speech?: GameSpeech } = {}) {
    this.agents = options.agents;
    this.speech = options.speech;
    if (options.attachUpgrade !== false) {
      server.on('upgrade', this.upgrade);
    }
    this.heartbeat = setInterval(() => this.checkConnections(), HEARTBEAT_MS);
    this.unbindAccountLifecycle = this.presence.bindAccountLifecycle(this.rooms, this.clients,
      room => this.closeRoom(room, '房间成员的账号已删除，房间已关闭。'), client => this.disconnect(client));
    this.heartbeat.unref();
    server.once('close', () => {
      server.off('upgrade', this.upgrade);
      this.close();
    });
  }

  /** 服务停机时通知成员并断开长连接。 */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unbindAccountLifecycle();
    clearInterval(this.heartbeat);
    for (const room of this.rooms.values()) {
      this.closeRoom(room, '服务器已停止，联机对局结束。');
    }
    for (const { socket } of this.clients) {
      socket.terminate();
    }
    this.sockets.close();
  }

  /** 按路径接管同源 WebSocket 升级请求；非本服务路径返回 false。 */
  public handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): boolean => {
    const requestPath = request.url?.split('?', 1)[0];
    if (requestPath !== INTERACTION_SOCKET_PATH) {
      return false;
    }
    if (this.closed) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return true;
    }
    try {
      const origin = new URL(request.headers.origin ?? '');
      if (!ORIGIN_SCHEMES.has(origin.protocol) || origin.host !== request.headers.host?.toLowerCase()) {
        throw new Error();
      }
    } catch {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return true;
    }
    this.sockets.handleUpgrade(request, socket, head, (websocket) => this.connect(request, websocket));
    return true;
  };

  /** 独立挂载时对未知路径返回 404。 */
  private upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (!this.handleUpgrade(request, socket, head)) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    }
  };

  /** 初始化连接监听并推送大厅状态。 */
  private connect(request: IncomingMessage, socket: WebSocket): void {
    const client: Client = { request, socket, alive: true, account: getLoginManager().getAuthenticatedUser(request) };
    this.clients.add(client);
    socket.on('pong', () => { client.alive = true; });
    socket.on('error', () => socket.terminate());
    socket.once('close', () => this.disconnect(client));
    socket.on('message', (data, binary) => {
      void this.handleMessage(client, data, binary);
    });
    this.sendLobby(client);
  }

  /** 解析客户端 JSON 指令并捕获所有异常返回可读错误。 */
  private async handleMessage(client: Client, data: unknown, binary: boolean): Promise<void> {
    try {
      let message: unknown;
      if (!binary && (typeof data === 'string' || Buffer.isBuffer(data))) {
        try {
          message = JSON.parse(data.toString());
        } catch {
          // 交由 readObject 统一报错。
        }
      }
      const command = readObject(message);
      if (command.type !== INTERACTION_REQUEST.Voice && (typeof data === 'string' || Buffer.isBuffer(data))
        && Buffer.byteLength(data) > MAX_MESSAGE_BYTES) throw new Error('房间指令过长。');
      await this.receive(client, command);
    } catch (error) {
      this.send(client, {
        type: INTERACTION_EVENT.Error,
        message: error instanceof Error ? error.message : '互动游戏房间操作失败。',
      });
    }
  }

  /** 心跳保活并清理登录已失效的成员。 */
  private checkConnections(): void {
    for (const client of this.clients) {
      if (!client.alive) {
        this.disconnect(client);
        client.socket.terminate();
        continue;
      }
      if (client.membership && !getLoginManager().getAuthenticatedUser(client.request)) {
        this.disconnect(client);
        closeExpiredRoomSession(client.socket);
        continue;
      }
      client.alive = false;
      client.socket.ping();
    }
  }

  /** 鉴权并分发房间指令。 */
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
      throw new Error('请登录后使用联机房间。');
    }
    client.account = account;

    if (message.type === INTERACTION_REQUEST.AIUsers) {
      const users = (this.agents?.list() ?? []).map(user =>
        this.speech?.hasGameVoice(user.id) ? { ...user, hasVoice: true } : user);
      this.send(client, { type: INTERACTION_EVENT.AIUsers, users, asrEntries: this.speech?.listGameASR() ?? [] });
      return;
    }

    if (message.type === INTERACTION_REQUEST.Create || message.type === INTERACTION_REQUEST.Join || message.type === INTERACTION_REQUEST.Watch) {
      this.enter(client, message);
      return;
    }

    const membership = client.membership;
    if (!membership || message.roomId !== membership.room.id) {
      throw new Error('请先加入房间。');
    }
    const { room, seat } = membership;

    switch (message.type) {
      case INTERACTION_REQUEST.Leave:
        this.depart(client);
        break;
      case INTERACTION_REQUEST.Configure:
        this.configure(room, client, message.settings);
        break;
      case INTERACTION_REQUEST.Start:
        await this.start(room, client);
        break;
      case INTERACTION_REQUEST.Restart:
        await this.restart(room, client);
        break;
      case INTERACTION_REQUEST.ReturnSetup:
        this.returnSetup(room, client);
        break;
      case INTERACTION_REQUEST.Move:
      case INTERACTION_REQUEST.Voice:
      case INTERACTION_REQUEST.ReplayVoice:
      case INTERACTION_REQUEST.Export: {
        if (isSpectator(seat) && message.type !== INTERACTION_REQUEST.ReplayVoice) throw new Error('观战席只能查看公共信息。');
        const { match } = room;
        if (!match || message.matchId !== match.id) {
          throw new Error('当前联机对局已变更。');
        }
        if (message.type === INTERACTION_REQUEST.Move) {
          match.move(seat, message);
        } else if (message.type === INTERACTION_REQUEST.Voice) {
          await match.voiceMove(seat, message);
        } else if (message.type === INTERACTION_REQUEST.ReplayVoice) {
          this.send(client, {
            type: INTERACTION_EVENT.Voice, roomId: room.id, matchId: match.id,
            clip: match.replayAudio(message.clipId), manual: true,
          });
        } else {
          this.send(client, {
            type: INTERACTION_EVENT.Replay,
            roomId: room.id,
            matchId: match.id,
            dataset: match.exportDataset(),
          });
        }
        break;
      }
      default:
        throw new Error('未知的互动房间操作。');
    }
  }

  /** 只从座位配置读取账号编号，模型和连接信息始终由服务端解析。 */
  private resolveAIPlayers(settings: InteractionRoomSettings): Room['aiPlayers'] {
    const players: Room['aiPlayers'] = new Map();
    if (settings.asrId && !this.speech?.listGameASR().some(entry => entry.id === settings.asrId)) {
      throw new Error('语音识别连接已不可用，请重新选择。');
    }
    settings.aiUserIds?.forEach((id, index) => {
      if (id === null) return;
      if (!this.agents) throw new Error('当前未启用 AI 用户。');
      players.set(index, this.agents.requirePlayer(id, settings.mode));
    });
    return players;
  }

  /** 创建房间或加入指定空余真人座位。 */
  private enter(client: Client, message: Record<string, unknown>): void {
    if (message.type === INTERACTION_REQUEST.Create) {
      const watch = message.spectator === true;
      const settings = parseRoomSettings(message.settings, watch);
      const room: Room = {
        id: randomUUID(),
        hostId: client.account!.user_id,
        settings,
        aiPlayers: this.resolveAIPlayers(settings),
        members: new Map(),
        scores: syncRoomScores({}, settings.playerCount),
        lastMatchScores: {},
        matchCount: 0,
        starting: false,
        finished: false,
        matchSettled: false,
      };
      this.presence.attach(room, watch ? this.presence.watchKey(client) : HOST_SEAT, client, this.clients);
      this.rooms.set(room.id, room);
      this.publishRoom(room);
      return;
    }
    const room = typeof message.roomId === 'string' ? this.rooms.get(message.roomId) : undefined;
    if (!room) throw new Error('该房间已关闭。');
    const resumed = this.presence.seatOf(room, client);
    const previous = resumed && room.members.get(resumed);
    this.presence.enter(room, client, this.clients, message.type === INTERACTION_REQUEST.Watch, Boolean(room.match || room.starting), () => {
      const open = this.openSeats(room);
      const seat = typeof message.seat === 'string' ? open.find(id => id === message.seat) : open[0];
      if (!seat) throw new Error(open.length ? '此座位已不可加入。' : '房间已满。');
      return seat;
    });
    if (resumed && previous !== client && !isSpectator(resumed)) room.match?.cancelVoice(resumed);
    room.match?.resume();
    this.publishRoom(room);
    this.publishMatch(room, client);
  }

  /** 房主在等待期间修改玩法、规则与座位类型，保留已入座玩家。 */
  private configure(room: Room, client: Client, input: unknown): void {
    if (!this.presence.isHost(room, client) || room.match || room.starting) {
      throw new Error('仅房主可在开局前配置房间。');
    }
    const settings = parseRoomSettings(input, client.membership?.seat !== HOST_SEAT);
    const seatIds = createInteractionPlayerIds(settings.playerCount);
    for (const seat of this.presence.players(room).keys()) {
      const index = seatIds.indexOf(seat);
      if (index === -1 || settings.types[index] !== INTERACTION_SEAT_TYPE.Human) {
        throw new Error('请保留已有人加入的座位。');
      }
    }
    room.aiPlayers = this.resolveAIPlayers(settings);
    room.settings = settings;
    room.scores = syncRoomScores(room.scores, settings.playerCount);
    this.publishRoom(room);
  }

  /** 检查成员就座状态并启动新的一局。 */
  private async start(room: Room, client: Client): Promise<void> {
    if (!this.presence.isHost(room, client) || room.match || room.starting) {
      throw new Error('仅房主可为等待中的房间开局。');
    }
    await this.launchMatch(room);
  }

  /** 完赛后在同一房间内再来一局，并累计积分记录。 */
  private async restart(room: Room, client: Client): Promise<void> {
    if (!this.presence.isHost(room, client) || !room.match || !room.finished || room.starting) {
      throw new Error('当前局结束后才可由房主重新开始。');
    }
    await this.launchMatch(room);
  }

  /** 完赛后返回等待配置阶段以便修改人数或玩法。 */
  private returnSetup(room: Room, client: Client): void {
    if (!this.presence.isHost(room, client) || !room.match || !room.finished || room.starting) {
      throw new Error('当前局结束后才可返回房间设置。');
    }
    room.match.stop();
    room.match = undefined;
    room.finished = false;
    room.matchSettled = false;
    this.publishRoom(room);
  }

  /** 开局时仅复制参赛账号允许提供给 Agent 的四个字段。 */
  private buildProfiles(room: Room): PlayerProfile[] {
    const seats = this.presence.seats(room);
    return createInteractionPlayerIds(room.settings.playerCount).map((playerId, index) => {
      const id = seats.get(playerId)?.user_id ?? room.aiPlayers.get(index)?.id;
      return playerProfile(playerId, index, id);
    });
  }

  /** 校验在座真人的实时连接，加载词库并开启服务端权威引擎。 */
  private async launchMatch(room: Room): Promise<void> {
    if (this.openSeats(room).length > 0) {
      throw new Error('请等待真人座位坐满，或将空位设为普通 Bot 或 AI 用户。');
    }
    if (room.members.size - this.presence.spectators(room) !== this.presence.players(room).size) throw new Error('请等待已占座的玩家重新连接。');
    for (const [key, member] of room.members) {
      if (isSpectator(key)) continue;
      if (member.socket.readyState !== WebSocket.OPEN || !getLoginManager().getAuthenticatedUser(member.request)) {
        this.disconnect(member);
        closeExpiredRoomSession(member.socket);
        throw new Error('有玩家已断线或登录失效，请确认房间座位。');
      }
    }
    room.aiPlayers = this.resolveAIPlayers(room.settings);
    room.starting = true;
    try {
      const match = await InteractionMatch.create(
        room.settings,
        () => this.publishMatch(room),
        (error) => {
          getLogManager().error(LOG_SOURCE, '联机互动对局运行失败', { roomId: room.id, error });
          this.closeRoom(room, '服务器无法继续运行这场对局，对局已结束。');
        },
        this.agents,
        { speech: this.speech, profiles: this.buildProfiles(room) },
      );
      if (this.closed || !this.rooms.has(room.id) || !room.starting) {
        match.stop();
        return;
      }
      room.match?.stop();
      room.match = match;
      room.finished = false;
      room.matchSettled = false;
      room.lastMatchScores = {};
      this.publishRoom(room);
      this.publishMatch(room);
      if (room.members.size) match.schedule();
      else match.pause();
    } finally {
      room.starting = false;
    }
  }

  /** 为每位真人发送经过视角隔离的私有状态帧。 */
  private publishMatch(room: Room, target?: Client): void {
    const match = room.match;
    if (!match) return;
    if (!target && match.finished && !room.matchSettled) {
      room.matchSettled = true;
      room.finished = true;
      const matchScores = match.getMatchScores();
      room.lastMatchScores = matchScores;
      room.matchCount += 1;
      for (const [seatId, delta] of Object.entries(matchScores)) {
        room.scores[seatId] = (room.scores[seatId] ?? 0) + delta;
      }
      this.publishRoom(room);
    }
    let shared: ReturnType<typeof match.spectatorSnapshot> | undefined;
    const clips = target ? [] : match.releaseAudio();
    for (const [seat, client] of room.members) {
      if (target && client !== target) continue;
      this.send(client, {
        type: INTERACTION_EVENT.State,
        roomId: room.id,
        matchId: match.id,
        spectator: isSpectator(seat),
        ...(isSpectator(seat) ? shared ??= match.spectatorSnapshot() : match.snapshot(seat)),
      });
      for (const clip of clips) {
        if (clip.playerId !== seat) this.send(client, {
          type: INTERACTION_EVENT.Voice, roomId: room.id, matchId: match.id, clip,
        });
      }
    }
  }

  /** 列出尚可加入的真人席位。 */
  private openSeats(room: Room): string[] {
    const reservations = this.presence.seats(room);
    return createInteractionPlayerIds(room.settings.playerCount).filter(
      (seat, index) => room.settings.types[index] === INTERACTION_SEAT_TYPE.Human && !reservations.has(seat),
    );
  }

  /** 同步当前房间成员、配置和累计积分，并广播大厅更新。 */
  private publishRoom(room: Room): void {
    const seatIds = createInteractionPlayerIds(room.settings.playerCount);
    const reservations = this.presence.seats(room);
    const hostName = this.presence.hostName(room);
    const spectators = this.presence.spectators(room);
    const seats = seatIds.map((id, index) => {
      const reserved = reservations.get(id);
      const ai = room.aiPlayers.get(index);
      return {
        id,
        index,
        label: `${index + 1} 号座`,
        type: room.settings.types[index],
        occupied: Boolean(reserved),
        online: room.members.has(id),
        name: reserved?.nickname || reserved?.username || ai?.name || null,
        avatarPath: reserved?.avatar_path ?? ai?.avatarPath ?? null,
      };
    });
    for (const [seat, client] of room.members) {
      this.send(client, {
        type: INTERACTION_EVENT.Room,
        id: room.id,
        seat: isSpectator(seat) ? null : seat,
        spectator: isSpectator(seat), spectators,
        host: this.presence.isHost(room, client),
        hostName,
        settings: room.settings,
        seats,
        scores: room.scores,
        lastMatchScores: room.lastMatchScores,
        matchCount: room.matchCount,
        matchId: room.match?.id ?? null,
        finished: room.finished,
      });
    }
    this.broadcastLobby();
  }

  /** 向单个客户端推送大厅公开房间列表。 */
  private sendLobby(client: Client): void {
    this.send(client, {
      type: INTERACTION_EVENT.Lobby,
      authenticated: Boolean(client.account),
      aiEnabled: Boolean(this.agents && client.account),
      rooms: Array.from(this.rooms.values()).filter((room) => this.presence.visibleTo(room, client)).map((room) => ({
        id: room.id,
        hostName: this.presence.hostName(room),
        mode: room.settings.mode,
        playerCount: room.settings.playerCount,
        aiPlayers: room.aiPlayers.size,
        playing: Boolean(room.match),
        finished: room.finished,
        openSeats: room.match || room.starting ? [] : this.openSeats(room),
        players: this.presence.players(room).size,
        ...this.presence.lobbyDetails(room, client),
        humanSeats: room.settings.types.filter((type) => type === INTERACTION_SEAT_TYPE.Human).length,
      })),
    });
  }

  /** 广播大厅房间列表更新。 */
  private broadcastLobby(): void {
    for (const client of this.clients) {
      this.sendLobby(client);
    }
  }

  /** 处理断线离开。 */
  private disconnect(client: Client): void {
    if (this.clients.delete(client)) this.depart(client);
  }

  /** 保留离线者的座位，房间无人时暂停对局自动操作。 */
  private depart(client: Client): void {
    const seat = client.membership?.seat;
    const room = this.presence.detach(client);
    if (!room) return;
    if (seat && !isSpectator(seat)) {
      room.match?.cancelVoice(seat);
      if (!room.members.size) room.match?.pause();
    }
    this.send(client, { type: INTERACTION_EVENT.Left, roomId: room.id });
    this.publishRoom(room);
  }

  /** 停止房间内对局并通知成员房间已结束。 */
  private closeRoom(room: Room, message: string): void {
    this.rooms.delete(room.id);
    this.presence.clear(room);
    room.starting = false;
    room.match?.stop();
    const dataset = room.members.size && room.match?.canExport ? room.match.exportDataset() : undefined;
    for (const [key, client] of room.members) {
      delete client.membership;
      this.send(client, {
        type: INTERACTION_EVENT.Ended,
        roomId: room.id,
        matchId: room.match?.id,
        message,
        dataset: isSpectator(key) ? undefined : dataset,
      });
    }
    this.broadcastLobby();
  }

  /** 发送单条 JSON 帧并防止慢消费者堆积缓冲。 */
  private send(client: Client, message: object): void {
    if (!this.clients.has(client) || client.socket.readyState !== WebSocket.OPEN) return;
    if (client.socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      client.socket.terminate();
    } else {
      client.socket.send(JSON.stringify(message));
    }
  }
}

