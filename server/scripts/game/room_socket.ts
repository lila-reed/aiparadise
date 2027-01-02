import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { WebSocket, WebSocketServer } from 'ws';

const ORIGIN_SCHEMES = new Set(['http:', 'https:']);

/** 仅升级指定房间路径的同源请求，避免其他网站借用登录 Cookie。 */
export function upgradeRoomSocket(
  request: IncomingMessage, socket: Duplex, head: Buffer, path: string, closed: boolean,
  sockets: WebSocketServer, connect: (socket: WebSocket) => void,
): boolean {
  if (request.url?.split('?', 1)[0] !== path) return false;
  if (closed) {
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
  sockets.handleUpgrade(request, socket, head, connect);
  return true;
}
