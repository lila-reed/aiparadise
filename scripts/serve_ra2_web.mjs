import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** 复用已构建的游戏 Web，不复制资源。仅在独立游戏源增加回放入口。 */
export async function replayWeb(root, { serverUrl, parentOrigin }) {
  if (!parentOrigin || !/^https?:/.test(parentOrigin) || new URL(parentOrigin).origin !== parentOrigin) {
    throw new Error('WEB_PARENT_ORIGIN 必须是 AP 站点的完整来源');
  }
  const { createWebHandler } = await import(pathToFileURL(resolve(root, 'scripts/library.mjs')).href);
  const game = createWebHandler({ allowEditing: false, serverUrl, parentOrigin });
  const markup = await readFile(resolve(root, 'apps/battle/index.html'), 'utf8');
  const player = await readFile(new URL('./ra2_replay_frame.mjs', import.meta.url));
  const main = '/dist/apps/battle/main.js';
  if (!markup.includes(main)) throw new Error('游戏 Web 版本不兼容，请检查回放入口');
  const page = markup.replace(main, '/embed/ap-replay.mjs').replace('</head>', () =>
    '<meta name="spectator-parent" content="' + parentOrigin + '">' +
    '<style>#front,#menu,#again,#files,#config,#treeButton,#networkChat,#serverSave,#help,#resultFilm{display:none!important}</style></head>');
  return (req, res) => {
    if (req.method !== 'GET' || !['/embed/replay', '/embed/ap-replay.mjs'].includes(req.url)) return game(req, res);
    const html = req.url === '/embed/replay';
    res.writeHead(200, {
      'Content-Type': (html ? 'text/html' : 'text/javascript') + '; charset=utf-8',
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'frame-ancestors ' + parentOrigin + "; object-src 'none'; base-uri 'none'",
    });
    res.end(html ? page : player);
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const root = process.argv[2] || process.env.RA2_WEB_ROOT;
  if (!root) throw new Error('需要指定 ra2remake 的 web 目录');
  const handle = await replayWeb(root, { serverUrl: process.env.WEB_SERVER_URL, parentOrigin: process.env.WEB_PARENT_ORIGIN });
  const port = Number(process.env.PORT || 3121);
  const hosts = new Set(['127.0.0.1:' + port, 'localhost:' + port, process.env.WEB_PUBLIC_HOST?.trim().toLowerCase()].filter(Boolean));
  const server = createServer((req, res) => {
    if (!hosts.has(req.headers.host?.toLowerCase())) return res.writeHead(403).end();
    handle(req, res);
  });
  server.listen(port, '127.0.0.1', () => console.log('游戏 Web http://127.0.0.1:' + port + '/battle'));
}
