import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const PROJECT_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SETTINGS = join(PROJECT_ROOT, '.bin', 'ra2_service.json');
const DEFAULT_PORT = 3021;
const REQUIRED = ['@ra2remake/client', '@ra2remake/server', '@ra2remake/engine/apps/headless/packages.js'];
type Settings = { address: string; packageRoot?: string };
type Target = { root: string; port: number };
let testTarget: Target | undefined;

/** 只允许同机的对战服务。浏览器不能借配置接口访问任意内网地址。空值表示自动发现。 */
export function normalizeRa2Address(value: unknown): string {
  if (typeof value !== 'string') throw new Error('请输入本机红警服务地址');
  const text = value.trim();
  if (!text) return '';
  const match = /^(?:http:\/\/|ws:\/\/)?(?:localhost|127\.0\.0\.1):([0-9]{1,5})\/?$/i.exec(text);
  const port = match ? Number(match[1]) : 0;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('请输入本机地址，例如 http://127.0.0.1:3021');
  return 'http://127.0.0.1:' + port;
}

export function readRa2TargetSettings(file = SETTINGS): Settings {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error();
    const address = normalizeRa2Address(raw.address ?? '');
    const packageRoot = raw.packageRoot;
    if (packageRoot !== undefined && (typeof packageRoot !== 'string' || !isAbsolute(packageRoot))) throw new Error();
    return { address, ...(packageRoot && { packageRoot }) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { address: '' };
    throw new Error('红警本地服务配置 ra2_service.json 无效，请检查或恢复自动检测');
  }
}

/** 管理员只在网页设置端口；本地开发目录如需指定，使用服务器自己的文件。 */
export function saveRa2Address(address: unknown, file = SETTINGS) {
  const settings = { ...readRa2TargetSettings(file), address: normalizeRa2Address(address) };
  mkdirSync(dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx' });
  renameSync(temp, file);
  return settings;
}

/** 先验证正常 npm 解析，再尝试隔离安装和相邻源码工作区，绝不扫描整盘或自动下载包。 */
export function discoverRa2Packages(project = PROJECT_ROOT, settings: Settings = readRa2TargetSettings()): string | undefined {
  const candidates = [settings.packageRoot, project, join(project, '.bin', 'ra2remake'),
    resolve(project, '../ra2remake/dev'), resolve(project, '../../ra2remake/dev'),
    resolve(project, '../ra2remake'), resolve(project, '../../ra2remake')];
  for (const root of new Set(candidates.filter((value): value is string => Boolean(value)))) {
    try {
      const load = createRequire(join(root, 'package.json'));
      for (const name of REQUIRED) load.resolve(name);
      // 地图和 MOD 包的有效性继续由对战握手确认。
      return root;
    } catch { /* 下一个已安装的位置 */ }
  }
}

/** 单元测试与独立联机验证显式传入临时服务，不写入真实部署设置。 */
export function setRa2TestTarget(target?: Target) {
  const previous = testTarget;
  testTarget = target;
  return () => { testTarget = previous; };
}

export function ra2PackageRoot() {
  return testTarget?.root ?? discoverRa2Packages() ?? join(PROJECT_ROOT, '.bin', 'ra2remake');
}

export function ra2Target(): Target {
  if (testTarget) return testTarget;
  const settings = readRa2TargetSettings();
  const root = discoverRa2Packages(PROJECT_ROOT, settings);
  if (!root) throw new Error('未找到红警配套 npm 包；请先安装，或按部署说明指定本地开发目录');
  return { root, port: settings.address ? Number(new URL(settings.address).port || 80) : DEFAULT_PORT };
}

export function ra2TargetStatus() {
  const settings = readRa2TargetSettings();
  const root = discoverRa2Packages(PROJECT_ROOT, settings);
  return { address: settings.address, automaticAddress: 'http://127.0.0.1:' + DEFAULT_PORT, packageRoot: root ?? null };
}
