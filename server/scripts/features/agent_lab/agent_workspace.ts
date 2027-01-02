import { setTimeout as delay } from 'node:timers/promises';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import toolFeedback from '../../../lilanode/server/config/agents/tool_feedback.json' with { type: 'json' };
import { REPLAY_FILE_EXTENSION, SNAKE01_MATCH } from '../../../resources/scripts/common/agent_lab_protocol.js';
import { AGENT_ID_PATTERN, FILE_NOT_FOUND, SOURCE_HASH_PATTERN, UTF8_ENCODING } from '../../../lilanode/server/scripts/agent_tools/mastra/agent_constants.js';

const BIN_DIRECTORY = fileURLToPath(new URL('../../../../.bin', import.meta.url));
const UUID_PATTERN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const DRAFT_FILE = SNAKE01_MATCH.botFile;
const FINAL_FILE = 'final_bot.js';
const TEMP_EXTENSION = '.tmp';
const MAX_REPLAY_BYTES = 12 * 1024 * 1024;
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
const MAX_ARENA_BYTES = 64 * 1024 * 1024;
const WORK_LOG_FILE = 'events.jsonl';
const HASH_ALGORITHM = 'sha256';
const HASH_ENCODING = 'hex';
const CREATE_FILE_EXCLUSIVELY = 'wx';
const REGULAR_FILE_LINK_COUNT = 1;
const INVALID_REPLAY_ID = '对局 ID 无效';
const REPLAY_VERSION_FIELD = 'formatVersion';

/** 比赛组和单局模拟使用的固定元数据文件名。 */
type MatchMetadataFile = 'match.json' | 'latest_simulation.json' | 'simulation.json' | 'arena.json' | 'index.json' | 'revisions.json';
const LARGE_FILES = new Set<MatchMetadataFile>(['match.json', 'arena.json', 'latest_simulation.json', 'simulation.json', 'revisions.json']);

/** 一批模拟中单局回放的保存参数。 */
interface ReplayArtifact {
  /** 由服务端分配的回放 ID。 */
  id: string;
  /** 引擎导出的根级回放数据。 */
  replay: object;
}

/** 校验服务器生成的工作区和对局 ID。 */
function isArtifactId(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/** 计算源码指纹，用于约束测试和提交针对同一个版本。 */
function hashSource(source: string): string {
  return createHash(HASH_ALGORITHM).update(source).digest(HASH_ENCODING);
}

/** 在已读取的版本中做一次无歧义的字面替换，防止旧编辑覆盖新稿。 */
export function editDraftSource(source: string, hash: string, before: string, after: string): string {
  if (hashSource(source) !== hash) throw new Error('草稿版本已变化，请重新读取');
  const index = source.indexOf(before);
  if (!before || index < 0 || source.lastIndexOf(before) !== index) {
    throw new Error('待替换原文必须在草稿中恰好出现一次');
  }
  return source.slice(0, index) + after + source.slice(index + before.length);
}

/** 仅管理隔离目录内几个固定名称的文件，工具不上收路径参数。 */
class AgentWorkspace {
  /** 创建指向已验证目录的工作区。 */
  private constructor(private readonly directory: string, private readonly maxSourceBytes: number) {}

  /** 只遍历指定宿主目录下的真实 UUID 子目录，不跟随目录链接。 */
  public static async list(directoryName: string) {
    if (!AGENT_ID_PATTERN.test(directoryName)) throw new Error('工作区标识无效');
    try {
      const base = await this.requireDirectory(BIN_DIRECTORY);
      const root = await this.requireDirectory(join(base, directoryName), base);
      return (await readdir(root, { withFileTypes: true })).filter(item => item.isDirectory() && isArtifactId(item.name))
        .map(item => item.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === FILE_NOT_FOUND) return [];
      throw error;
    }
  }

  /** 创建 `.bin` 下的私有任务目录，或安全地重新打开已有目录。 */
  public static async open(directoryName: string, runId: string, maxSourceBytes: number, create = false): Promise<AgentWorkspace> {
    if (!isArtifactId(runId) || !AGENT_ID_PATTERN.test(directoryName)) throw new Error('工作区标识无效');
    if (create) await mkdir(BIN_DIRECTORY, { recursive: true });
    const base = await this.requireDirectory(BIN_DIRECTORY);
    const root = join(base, directoryName);
    if (create) await mkdir(root, { recursive: true });
    const safeRoot = await this.requireDirectory(root, base);
    const directory = join(safeRoot, runId);
    if (create) await mkdir(directory);
    return new AgentWorkspace(await this.requireDirectory(directory, safeRoot), maxSourceBytes);
  }

  /** 拒绝符号链接、挂接点以及解析到预期父目录以外的目录。 */
  private static async requireDirectory(path: string, parent?: string): Promise<string> {
    if (!(await lstat(path)).isDirectory()) throw new Error('工作区必须是实际目录');
    const canonical = await realpath(path);
    if (parent !== undefined && dirname(canonical) !== parent) throw new Error('工作区目录超出允许范围');
    return canonical;
  }

  /** 打开比赛内由服务端分配的参赛者或模拟目录。 */
  public async openChild(id: string, create = false): Promise<AgentWorkspace> {
    if (!isArtifactId(id)) throw new Error('比赛产物标识无效');
    const directory = join(this.directory, id);
    if (create) await mkdir(directory);
    return new AgentWorkspace(await AgentWorkspace.requireDirectory(directory, this.directory), this.maxSourceBytes);
  }

  /** 仅删除已验证的红警赛事根目录。先隔离目录，索引事务失败时原位恢复。 */
  public async removeCompetition(id: string, collection: 'ra2_matches' | 'ra2_cups', removeIndex: () => void) {
    const base = await AgentWorkspace.requireDirectory(BIN_DIRECTORY);
    const parent = await AgentWorkspace.requireDirectory(join(base, collection), base);
    if (!isArtifactId(id) || basename(this.directory) !== id ||
      await AgentWorkspace.requireDirectory(this.directory, parent) !== this.directory) throw new Error('比赛归档路径不匹配');
    const retired = join(parent, '.deleting-' + randomUUID());
    await rename(this.directory, retired);
    try { removeIndex(); }
    catch (error) { await rename(retired, this.directory); throw error; }
    await rm(retired, { recursive: true, maxRetries: 3 });
  }

  /** 保存可独立查阅的比赛元数据。 */
  public writeMetadata(name: MatchMetadataFile, value: object): Promise<void> {
    const json = LARGE_FILES.has(name) ? JSON.stringify(value) : JSON.stringify(value, null, 2);
    if (Buffer.byteLength(json) > (LARGE_FILES.has(name) ? MAX_ARENA_BYTES : MAX_METADATA_BYTES)) throw new Error('赛事档案超过容量限制');
    return this.writeArtifact(name, json);
  }

  /** 读取并解码固定名称的比赛元数据。 */
  public async readMetadata<T>(name: MatchMetadataFile): Promise<T> {
    return JSON.parse(await this.readArtifact(name, LARGE_FILES.has(name) ? MAX_ARENA_BYTES : MAX_METADATA_BYTES)) as T;
  }

  /** 将可分页查询的工作记录同步归档为逐行 JSON。 */
  public appendWorkEvent(event: object): Promise<void> {
    return appendFile(join(this.directory, WORK_LOG_FILE), `${JSON.stringify(event)}\n`, UTF8_ENCODING);
  }

  /** 读取当前候选内容。 */
  public readDraft(): Promise<string> { return this.readArtifact(DRAFT_FILE, this.maxSourceBytes); }

  /** 将候选原子地保存到工作区，再返回实际写入版本的哈希。 */
  public async writeDraft(source: string): Promise<string> {
    if (!source.trim() || Buffer.byteLength(source) > this.maxSourceBytes) throw new Error(toolFeedback.workspace.invalidSource);
    await this.writeArtifact(DRAFT_FILE, source);
    return hashSource(source);
  }

  /** 保存按哈希定位的提交，并更新工作区里的最新提交。 */
  public async writeFinal(source: string): Promise<void> {
    await this.writeArtifact(`submission_${hashSource(source)}.js`, source);
    await this.writeArtifact(FINAL_FILE, source);
  }

  /** 验证成品与最后提交时的内容一致。 */
  public async readFinal(expectedHash: string): Promise<string> {
    if (!SOURCE_HASH_PATTERN.test(expectedHash)) throw new Error('提交哈希无效');
    let source;
    try { source = await this.readArtifact(`submission_${expectedHash}.js`, this.maxSourceBytes); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== FILE_NOT_FOUND) throw error;
      source = await this.readArtifact(FINAL_FILE, this.maxSourceBytes);
    }
    if (hashSource(source) !== expectedHash) throw new Error('已提交源码校验失败');
    return source;
  }

  /** 使用各游戏回放入口所需的根级数据集保存录像。 */
  public async writeReplay(id: string, dataset: object): Promise<void> {
    if (!isArtifactId(id)) throw new Error(INVALID_REPLAY_ID);
    await this.writeArtifact(`${id}${REPLAY_FILE_EXTENSION}`, JSON.stringify(dataset));
  }

  /** 保存一批新回放，写入失败时清理由本批已创建的文件。 */
  public async writeReplayBatch(matches: ReplayArtifact[]): Promise<void> {
    const written: string[] = [];
    try {
      for (const { id, replay } of matches) {
        await this.writeReplay(id, replay);
        written.push(id);
      }
    } catch (error) {
      await Promise.allSettled(written.map((id) => unlink(join(this.directory, `${id}${REPLAY_FILE_EXTENSION}`))));
      throw error;
    }
  }

  /** 读取根级录像数据集，兼容早期保存的模拟响应包。 */
  public async readReplay(id: string, maxBytes = MAX_REPLAY_BYTES): Promise<string> {
    if (!isArtifactId(id)) throw new Error(INVALID_REPLAY_ID);
    const json = await this.readArtifact(`${id}${REPLAY_FILE_EXTENSION}`, maxBytes);
    const stored = JSON.parse(json) as { formatVersion?: unknown; replay?: object } | null;
    if (stored && !Object.hasOwn(stored, REPLAY_VERSION_FIELD) && stored.replay) {
      return JSON.stringify(stored.replay);
    }
    return json;
  }

  /** 确保读入的是工作区内的普通文件。 */
  private async readArtifact(name: string, maxBytes: number): Promise<string> {
    const filename = join(this.directory, name);
    const stats = await lstat(filename);
    if (!stats.isFile() || stats.nlink !== REGULAR_FILE_LINK_COUNT || stats.size > maxBytes || await realpath(filename) !== filename) {
      throw new Error(toolFeedback.workspace.unreadableFile);
    }
    return readFile(filename, UTF8_ENCODING);
  }

  /** 写入由服务端选择的临时文件，再替换固定目标。 */
  private async writeArtifact(name: string, contents: string): Promise<void> {
    const temp = join(this.directory, `${randomUUID()}${TEMP_EXTENSION}`);
    await writeFile(temp, contents, { encoding: UTF8_ENCODING, flag: CREATE_FILE_EXCLUSIVELY });
    try {
      // Windows 文件扫描短暂占用目标时，保留原子替换并有限重试。
      const retryMs = [25, 75, 200];
      for (let attempt = 0; ; attempt++) {
        try { await rename(temp, join(this.directory, name)); break; }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (process.platform !== 'win32' || attempt >= retryMs.length || (code !== 'EPERM' && code !== 'EBUSY')) throw error;
          await delay(retryMs[attempt]);
        }
      }
    } finally {
      await unlink(temp).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== FILE_NOT_FOUND) throw error;
      });
    }
  }
}

export { AgentWorkspace, hashSource, isArtifactId };
