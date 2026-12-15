// F5 优先使用原服务端口和数据。已有实例时隔离数据库，避免两个进程同时管理任务。
const { createServer } = require('node:net');
const config = require('../server/config/main.json');
const DEBUG_ROOT = '../../.bin/vscode-debug';
const port = Number(process.env.PORT ?? config.port);
const probe = createServer();

probe.once('error', function startIsolated(error) {
  if (error.code !== 'EADDRINUSE') throw error;
  console.warn(`端口 ${port} 已占用，改用系统分配的端口和独立调试数据库 .bin/vscode-debug`);
  process.env.PORT = '0';
  // main.js 在同一进程读取此配置对象，不修改磁盘文件。
  Object.assign(config, {
    databaseRoot: DEBUG_ROOT,
    uploadRoot: DEBUG_ROOT + '/uploads',
    logRoot: DEBUG_ROOT + '/logs',
  });
  require('../server/scripts/main.js');
});
probe.listen(port, '0.0.0.0', function startNormal() {
  probe.close(() => require('../server/scripts/main.js'));
});
