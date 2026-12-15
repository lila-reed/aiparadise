import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import main from '../../config/main.json';
import type { HTTPResponse } from '../../lilanode/server/scripts/contracts/http_response.js';
import type { LLMConfig } from '../../lilanode/server/scripts/llm_apis/config.js';
import type { ShutdownLifecycleManager } from '../../lilanode/server/scripts/utility/shutdown_lifecycle_manager.js';

/** 插件可见的宿主能力。 */
interface PluginContext {
  /** 仅声明需要模型的插件可以读取目录。 */
  models: () => LLMConfig;
}

/** 每个 HTTP 模块拥有独立路径树，处理器负责业务鉴权。 */
interface HttpService {
  /** 接收原始请求和解析后的地址。 */
  handle(request: IncomingMessage, url: URL): HTTPResponse | Promise<HTTPResponse>;
  /** HTTP 连接全部结束后释放后台任务。 */
  stop?(): void | Promise<void>;
}

/** 由宿主统一分发长连接。 */
interface RoomService {
  /** 校验同源与身份，接收匹配的连接。 */
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  /** 在 HTTP 停止监听前断开存量连接。 */
  close(): void;
}

/** 静态文件匹配后附加的访问与缓存限制。 */
interface ResourcePolicy {
  /** 只允许超级管理员读取。 */
  adminOnly?: boolean;
  /** 已带版本参数的资源可使用的缓存策略。 */
  versionedCache?: string;
}

/** 轻量描述常驻，实际业务实现只在启用时加载。 */
export interface Plugin {
  /** 在主配置和门户中使用的稳定标识。 */
  id: string;
  /** 声明需要的最高层 AI 能力。 */
  needs?: 'models' | 'agents' | 'gameAgents';
  /** 挂载 HTTP 服务时声明完整的路径前缀。 */
  http?: {
    /** 精确匹配该路径及其以斜杠分隔的子路径。 */
    root: string;
    /** 启动一个服务实例。 */
    create(context: PluginContext): HttpService;
  };
  /** 挂载一个联机房间端点。 */
  room?: {
    /** 共用协议中定义的完整地址。 */
    path: string;
    /** 创建房间并由宿主接管升级请求。 */
    create(server: Server): RoomService;
  };
  /** 使用真实的、相对资源根的正斜杠小写路径，停用时仍执行保护。 */
  resource?(path: string): ResourcePolicy | undefined;
}

/** 请求路径必须在整个段上匹配。 */
function covers(root: string, path: string): boolean {
  return path === root || path.startsWith(root + '/');
}

/** 在加载实现、打开数据库之前检查全部清单，包括本次停用的模块。 */
export class PluginHost {
  /** 所有插件及其启用状态。 */
  private readonly enabled = new Map<string, boolean>();
  /** 已启动的 HTTP 处理器。 */
  private readonly handlers = new Map<string, HttpService>();
  /** 已启动的 WebSocket 房间。 */
  private readonly rooms = new Map<string, RoomService>();
  /** 只有启用的插件参与启动。 */
  readonly active: readonly Plugin[];

  /** 防止拼写错误、重复声明或相交路由被注册顺序掩盖。 */
  constructor(private readonly catalog: readonly Plugin[], disabled: string[] = [], reserved: readonly string[] = []) {
    if (!Array.isArray(disabled) || new Set(disabled).size !== disabled.length) throw new Error('disabledPlugins 必须为不重复的数组');
    const roots = [...reserved];
    for (const plugin of catalog) {
      if (!/^[a-z][a-z0-9_]*$/.test(plugin.id) || this.enabled.has(plugin.id)) throw new Error('插件名称无效或重复：' + plugin.id);
      this.enabled.set(plugin.id, !disabled.includes(plugin.id));
      for (const root of [plugin.http?.root, plugin.room?.path]) {
        if (root === undefined) continue;
        if (!/^\/api(?:\/[\w-]+)+$/.test(root) || roots.some(other => covers(root, other) || covers(other, root))) {
          throw new Error('插件路径无效或冲突：' + root);
        }
        roots.push(root);
      }
    }
    for (const id of disabled) this.isEnabled(id);
    this.active = catalog.filter(plugin => this.isEnabled(plugin.id));
  }

  /** 未登记的门户项不能悄悄变为公开页面。 */
  isEnabled(id: string): boolean {
    if (!this.enabled.has(id)) throw new Error('未登记的插件：' + id);
    return this.enabled.get(id)!;
  }

  /** 在构造后立即登记释放操作，以便中途失败时回收已创建的服务。 */
  mount(server: Server, models: LLMConfig | undefined, lifecycle: ShutdownLifecycleManager): void {
    for (const plugin of this.active) {
      if (plugin.http) {
        const service = plugin.http.create({
          models() {
            if (!plugin.needs || !models) throw new Error('插件未初始化模型目录：' + plugin.id);
            return models;
          },
        });
        this.handlers.set(plugin.http.root, service);
        if (service.stop) lifecycle.registerShutdownHandler(service.stop.bind(service));
      }
      if (plugin.room) this.rooms.set(plugin.room.path, plugin.room.create(server));
    }
    server.on('upgrade', (request, socket, head) => {
      const room = this.rooms.get(request.url?.split('?', 1)[0] ?? '');
      if (!room?.handleUpgrade(request, socket, head)) socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    });
  }

  /** 未命中时交给平台的资源处理器，已停用的 API 对所有方法返回 404。 */
  handle(request: IncomingMessage, url: URL): ReturnType<HttpService['handle']> | undefined {
    for (const { http } of this.catalog) {
      if (!http || !covers(http.root, url.pathname)) continue;
      const service = this.handlers.get(http.root);
      return service ? service.handle(request, url) : { statusCode: main.notFoundStatusCode, headers: {}, body: main.notFoundError };
    }
  }

  /** 资源策略独立于模块初始化，避免停用后丢失管理员限制。 */
  resource(path: string) {
    for (const plugin of this.catalog) {
      const policy = plugin.resource?.(path);
      if (policy) return { ...policy, disabled: !this.isEnabled(plugin.id) };
    }
  }

  /** 停机和启动失败共用，继续关闭其余房间并汇总失败。 */
  closeRooms(): void {
    const errors: unknown[] = [];
    for (const room of this.rooms.values()) {
      try { room.close(); } catch (error) { errors.push(error); }
    }
    this.rooms.clear();
    if (errors.length) throw new AggregateError(errors, '关闭联机房间失败');
  }
}
