#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CONNECTOR = ['@ra2remake/aiparadise-connector', 'mods/aiparadise_connector'];
const REQUIRED_PACKAGES = [
  ['@ra2remake/engine', 'engine'],
  ['@ra2remake/server', 'server'],
  ['@ra2remake/client', 'client'],
  ['@ra2remake/mechanics', 'mods/mechanics'],
  ['@ra2remake/ra2', 'mods/ra2'],
  ['@ra2remake/bots', 'mods/bots'],
  ['@ra2remake/official-maps', 'mods/official-maps'],
  ['@noble/hashes', 'node_modules/@noble/hashes'],
  ['ws', 'node_modules/ws'],
  ['node-sqlite3-wasm', 'node_modules/node-sqlite3-wasm'],
];
function fail(message) {
  throw new Error(message);
}

/** 只在暂存目录内打包和安装，不触发任何包的构建钩子。 */
function runNpm(args, cwd) {
  const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const command = fs.existsSync(npmCli) ? process.execPath : (process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const commandArgs = command === process.execPath ? [npmCli, ...args] : args;
  const result = spawnSync(command, commandArgs, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) fail(`无法运行 npm ${args[0]}: ${result.error.message}`);
  if (result.status !== 0) {
    fail(`npm ${args[0]} 失败（退出码 ${result.status}）\n${result.stdout || ''}${result.stderr || ''}`);
  }
  return result.stdout.trim();
}

function copyFile(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

/** 不沿目录链接回到开发仓库中的其他工作区。 */
function copyDirectoryFiles(source, destination, includeFile) {
  if (!fs.existsSync(source)) fail(`缺少已构建目录: ${source}`);
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) copyDirectoryFiles(from, to, includeFile);
    else if (entry.isFile() && includeFile(entry.name, from)) copyFile(from, to);
  }
}

/** 复制已完成构建的包及运行数据，不复制开发目录和测试素材。 */
function copyPackage(sourceRoot, packageName, relativePath, destination) {
  const source = path.join(sourceRoot, ...relativePath.split('/'));
  const sourceManifest = path.join(source, 'package.json');
  if (!fs.existsSync(sourceManifest)) fail(`缺少包清单: ${sourceManifest}`);
  const manifest = JSON.parse(fs.readFileSync(sourceManifest, 'utf8'));
  if (manifest.name !== packageName || !manifest.version) fail(`包清单与预期不符: ${packageName}`);
  copyFile(sourceManifest, path.join(destination, 'package.json'));

  if (packageName === CONNECTOR[0]) {
    // 仅收取经过审核的包入口。绝不把工作区、选手稿件或测试目录打入 npm 包。
    for (const file of ['index.mjs', 'provider.mjs', 'LICENSE', 'README.md']) {
      if (fs.existsSync(path.join(source, file))) copyFile(path.join(source, file), path.join(destination, file));
    }
  } else if (packageName === '@noble/hashes') {
    // 同时保留根目录中的 CommonJS 与 esm/ 下的 ESM 入口。
    copyDirectoryFiles(source, destination, (name, file) =>
      file.endsWith('.js') && (path.dirname(file) === source || path.dirname(file) === path.join(source, 'esm')));
  } else if (packageName === 'ws') {
    for (const relativeFile of ['browser.js', 'index.js', 'wrapper.mjs']) {
      copyFile(path.join(source, relativeFile), path.join(destination, relativeFile));
    }
    copyDirectoryFiles(path.join(source, 'lib'), path.join(destination, 'lib'), (name) => name.endsWith('.js'));
  } else if (packageName === 'node-sqlite3-wasm') {
    for (const relativeFile of ['dist/node-sqlite3-wasm.js', 'dist/node-sqlite3-wasm.wasm', 'node-sqlite3-wasm.d.ts']) {
      copyFile(path.join(source, relativeFile), path.join(destination, relativeFile));
    }
  } else {
    const compiled = path.join(source, 'dist');
    if (fs.existsSync(compiled) || REQUIRED_PACKAGES.some(([name]) => name === packageName)) {
      copyDirectoryFiles(compiled, path.join(destination, 'dist'), () => true);
    }
    if (packageName === '@ra2remake/server') {
      copyDirectoryFiles(path.join(source, 'scripts'), path.join(destination, 'scripts'), () => true);
    }
    for (const relativeFile of ['README.md', 'mod.json', 'simulation.json', 'maps/index.json']) {
      const from = path.join(source, ...relativeFile.split('/'));
      if (fs.existsSync(from) && fs.statSync(from).isFile()) copyFile(from, path.join(destination, relativeFile));
    }
  }
  return manifest;
}

/** 按游戏工作区的优先顺序收集声明式 MOD 与本地依赖，不执行包入口。 */
function discoverModPackages(sourceRoot) {
  const found = new Map();
  const roots = [sourceRoot, path.join(sourceRoot, 'mods'), path.join(sourceRoot, 'node_modules', '@ra2remake')];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const directory = path.join(root, entry.name);
      const manifestPath = path.join(directory, 'package.json');
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (/^@ra2remake\/[a-z0-9][a-z0-9._-]*$/.test(manifest.name) && !found.has(manifest.name)) {
          const mod = manifest.ra2remake?.mod || ['simulation.json', 'mod.json'].some(file => fs.existsSync(path.join(directory, file)));
          found.set(manifest.name, { manifest, directory, mod });
        }
      } catch { /* 跳过没有有效清单的非游戏目录。 */ }
    }
  }
  const included = new Map();
  function include(name) {
    if (included.has(name)) return;
    const item = found.get(name);
    if (!item) return;
    included.set(name, item);
    for (const dependency of Object.keys(item.manifest.dependencies ?? {})) {
      if (dependency.startsWith('@ra2remake/')) include(dependency);
    }
  }
  for (const [name, item] of found) if (item.mod) include(name);
  return [...included].map(([name, item]) => [name, path.relative(sourceRoot, item.directory).split(path.sep).join('/')]);
}

/** 对尚未创建的目标解析已有父目录的实际路径，避免通过盘符大小写或目录联接写回源树。 */
function resolvedTarget(directory) {
  const parts = [];
  let current = directory;
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) fail(`目标路径不可用: ${directory}`);
    parts.unshift(path.basename(current));
    current = parent;
  }
  return path.join(fs.realpathSync(current), ...parts);
}

function contains(parent, child) {
  const relative = path.relative(parent, child);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

/** 成功后原子移入空目标。失败时仅回收本次创建的临时目录。 */
function main() {
  if (process.argv.length < 3 || process.argv.length > 4) {
    fail('用法: node scripts/prepare_ra2.cjs <绝对路径 dev> [隔离目标目录]');
  }
  const source = path.resolve(process.argv[2]);
  if (!path.isAbsolute(process.argv[2])) fail('dev 路径必须是绝对路径');
  if (!fs.statSync(source, { throwIfNoEntry: false })?.isDirectory()) {
    fail(`dev 目录不存在: ${source}`);
  }
  const sourceRoot = fs.realpathSync(source);
  const target = resolvedTarget(path.resolve(process.argv[3] || path.join(__dirname, '..', '.bin', 'ra2remake')));
  if (contains(sourceRoot, target) || contains(target, sourceRoot)) {
    fail('源目录和隔离目标目录不能相同或互相包含');
  }
  if (fs.existsSync(target)) fail(`隔离目标已存在，为保护已有安装而停止: ${target}`);

  const temporaryRoot = fs.realpathSync(os.tmpdir());
  if (contains(sourceRoot, temporaryRoot)) fail('临时目录不能位于源目录内');
  const stage = fs.mkdtempSync(path.join(temporaryRoot, 'aiparadise-ra2-'));
  const packagesDir = path.join(stage, 'packages');
  const tarballsDir = path.join(stage, 'tarballs');
  const targetParent = path.dirname(target);
  let installDirectory;
  let installMoved = false;
  try {
    fs.mkdirSync(targetParent, { recursive: true });
    installDirectory = fs.mkdtempSync(path.join(targetParent, '.ra2remake.prepare-'));
    fs.mkdirSync(packagesDir, { recursive: true });
    fs.mkdirSync(tarballsDir, { recursive: true });
    const manifests = [];
    const stagedPackages = new Map();
    const packages = [...REQUIRED_PACKAGES];
    for (const entry of discoverModPackages(sourceRoot)) {
      if (!packages.some(([name]) => name === entry[0])) packages.push(entry);
    }
    for (const [name, sourceRelativePath] of packages) {
      const packageDirectory = path.join(packagesDir, name.replaceAll('/', '__'));
      manifests.push(copyPackage(sourceRoot, name, sourceRelativePath, packageDirectory));
      stagedPackages.set(name, packageDirectory);
    }

    const logicFiles = [];
    for (const [name, packagePath] of packages) {
      const indexFile = path.join(sourceRoot, ...packagePath.split('/'), 'maps', 'index.json');
      if (!fs.existsSync(indexFile)) continue;
      const packageName = name.split('/').at(-1);
      const sourceDirectory = path.join(sourceRoot, 'assets', packageName, 'logic');
      if (!fs.statSync(sourceDirectory, { throwIfNoEntry: false })?.isDirectory()) continue;
      const entries = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
      if (!Array.isArray(entries)) fail(`地图索引格式无效: ${indexFile}`);
      for (const entry of entries) {
        // 实际能否使用由联机双方的地图哈希、规则包和房间约束决定。
        if (typeof entry.path !== 'string' || !/^[a-f0-9]{64}\.json\.gz$/i.test(entry.path)) continue;
        const sourceFile = path.join(sourceDirectory, entry.path);
        if (!fs.statSync(sourceFile, { throwIfNoEntry: false })?.isFile()) continue;
        logicFiles.push([`assets/${packageName}/logic`, entry.path]);
      }
    }
    if (logicFiles.length === 0) fail('没有找到可用的 hash.json.gz 地图逻辑文件');

    const tarballs = [];
    for (const [name] of packages) {
      const packageDirectory = stagedPackages.get(name);
      const output = runNpm(['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', tarballsDir], packageDirectory);
      const packed = JSON.parse(output);
      // npm pack --json 可能返回单元素数组，也可能返回以包名为键的对象。
      const entry = Array.isArray(packed) ? packed[0] : packed?.[name];
      const filename = entry?.filename;
      if (typeof filename !== 'string' || Object.keys(packed).length !== 1 ||
          !filename.endsWith('.tgz') || path.basename(filename) !== filename) {
        fail(`npm pack 未返回预期结果: ${name}`);
      }
      tarballs.push(path.join(tarballsDir, filename));
    }

    const dependencies = Object.fromEntries(manifests.map((manifest) => [manifest.name, manifest.version]));
    fs.writeFileSync(path.join(installDirectory, 'package.json'), `${JSON.stringify({
      name: 'aiparadise-ra2remake-isolated',
      private: true,
      type: 'module',
      dependencies,
    }, null, 2)}\n`);
    runNpm([
      'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--no-save',
      '--package-lock=false', ...tarballs,
    ], installDirectory);

    for (const [relativeDirectory, name] of logicFiles) {
      const sourceFile = path.join(sourceRoot, ...relativeDirectory.split('/'), name);
      const targetDirectory = path.join(installDirectory, ...relativeDirectory.split('/'));
      fs.mkdirSync(targetDirectory, { recursive: true });
      fs.copyFileSync(sourceFile, path.join(targetDirectory, name));
    }
    if (fs.existsSync(target)) fail(`隔离目标在准备期间已创建，未覆盖: ${target}`);
    fs.renameSync(installDirectory, target);
    installMoved = true;
    console.log(`隔离安装完成: ${target}`);
    console.log(`已安装 ${packages.length} 个包，并复制 ${logicFiles.length} 个压缩地图逻辑文件。`);
  } finally {
    if (installDirectory && !installMoved) fs.rmSync(installDirectory, { recursive: true, force: true });
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(error.message || String(error));
  process.exitCode = 1;
}
