import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
export const DATABASE_FILENAME = 'auth-test.sqlite';
const STARTUP_TIMEOUT_MS = 20_000;
const SERVER_BOOTSTRAP = `
  const [databaseRoot, administrators, disabled] = process.argv.slice(1);
  const mainConfig = require('./server/config/main.json');
  Object.assign(mainConfig, { databaseRoot, logRoot: databaseRoot, uploadRoot: databaseRoot, databaseFileName: '${DATABASE_FILENAME}' });
  mainConfig.disabledPlugins = JSON.parse(disabled);
  const authConfig = require('./server/config/auth.json');
  authConfig.superAdministrators = JSON.parse(administrators);
  require('./server/scripts/main.js');
`;

/** 启动使用临时数据库的真实 HTTP 服务器。 */
export async function startTestServer(directory: string, administrators: Array<{ username: string; password: string }>,
  disabled: string[] = []) {
  const child = spawn(process.execPath, ['-e', SERVER_BOOTSTRAP, directory, JSON.stringify(administrators), JSON.stringify(disabled)], {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { diagnostics += chunk; });

  /** 结束测试服务器进程，释放 SQLite 文件。 */
  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const base = await new Promise<string>((resolve, reject) => {
      const lines = createInterface({ input: child.stdout });
      timer = setTimeout(() => reject(new Error(`服务器启动超时 ${diagnostics}`)), STARTUP_TIMEOUT_MS);
      lines.on('line', (line) => {
        const ready = line.match(/^SERVER_READY: http:\/\/localhost:(\d+)$/);
        if (ready) resolve(`http://127.0.0.1:${ready[1]}`);
      });
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`服务器提前退出 (${code}) ${diagnostics}`)));
    });
    return { base, stop, child };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
