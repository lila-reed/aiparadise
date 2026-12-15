import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import mainConfig from '../../config/main.json';
import { getLogManager } from '../../lilanode/server/scripts/utility/log_manager.js';

interface UploadedAvatar {
  relativePath: string;
  absolutePath: string;
}

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const LOG_SOURCE_FILE = 'upload_manager.ts';
const UPLOAD_URL_PREFIX = mainConfig.uploadUrlPrefix;
const MULTIPART_PREFIX = 'multipart/form-data; boundary=';
const JPEG_TYPE = 'image/jpeg';
const PNG_TYPE = 'image/png';
const WEBP_TYPE = 'image/webp';
const IMAGE_EXTENSIONS: Record<string, string> = { [JPEG_TYPE]: '.jpg', [PNG_TYPE]: '.png', [WEBP_TYPE]: '.webp' };
const FILE_FIELD_PREFIX = 'name="avatar"; filename="';

/** 接收并保存用户上传的头像文件。 */
class UploadManager {
  private readonly uploadRoot: string;

  /** 使用服务器指定的上传目录创建实例。 */
  public constructor(uploadRoot: string) { this.uploadRoot = uploadRoot; }

  /** 将头像文件按用户名保存，返回公开路径和本地路径。 */
  public async saveAvatar(request: IncomingMessage, username: string): Promise<UploadedAvatar> {
    const logManager = getLogManager();
    const contentType = request.headers['content-type'] || '';
    if (!contentType.startsWith(MULTIPART_PREFIX)) {
      logManager.warn(LOG_SOURCE_FILE, '头像上传请求格式不正确');
      throw new Error('上传请求格式不正确');
    }
    const boundary = `--${contentType.slice(MULTIPART_PREFIX.length)}`;
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const value of request) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      totalBytes += chunk.length;
      if (totalBytes > MAX_UPLOAD_BYTES) {
        logManager.warn(LOG_SOURCE_FILE, '头像上传超过大小上限', { receivedBytes: totalBytes, maxBytes: MAX_UPLOAD_BYTES });
        throw new Error('头像文件不能超过 5MB');
      }
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    const bodyText = body.toString('latin1');
    const partStart = bodyText.indexOf(FILE_FIELD_PREFIX);
    if (partStart < 0) {
      logManager.warn(LOG_SOURCE_FILE, '上传请求缺少头像文件', { receivedBytes: totalBytes });
      throw new Error('没有收到头像文件');
    }
    const headerEnd = bodyText.indexOf('\r\n\r\n', partStart);
    const dataStart = headerEnd + 4;
    const dataEnd = bodyText.indexOf(`\r\n${boundary}`, dataStart);
    const headers = bodyText.slice(partStart, headerEnd);
    const mimeType = headers.match(/Content-Type:\s*([^\r\n]+)/i)?.[1]?.trim() || '';
    const extension = IMAGE_EXTENSIONS[mimeType];
    if (extension === undefined || dataEnd < 0) {
      logManager.warn(LOG_SOURCE_FILE, '头像格式或文件边界无效', { receivedBytes: totalBytes });
      throw new Error('头像格式仅支持 JPEG、PNG 或 WebP');
    }
    const safeUserDirectory = Buffer.from(username).toString('hex');
    const userDirectory = path.join(this.uploadRoot, safeUserDirectory);
    const fileName = `${randomUUID()}${extension}`;
    const absolutePath = path.join(userDirectory, fileName);
    const file = body.subarray(dataStart, dataEnd);
    try {
      await mkdir(userDirectory, { recursive: true });
      await writeFile(absolutePath, file);
    } catch (error) {
      logManager.error(LOG_SOURCE_FILE, '写入头像文件失败', { fileName, sizeBytes: file.length, error });
      throw error;
    }
    logManager.info(LOG_SOURCE_FILE, '头像上传文件已保存', { fileName, mimeType, sizeBytes: file.length });
    return { absolutePath, relativePath: `${UPLOAD_URL_PREFIX}${safeUserDirectory}/${fileName}` };
  }

  /** 删除指定的上传文件，并安全地限制在上传目录内。 */
  public async deleteAvatar(relativePath: string): Promise<void> {
    const absolutePath = this.resolvePublicPath(relativePath);
    if (absolutePath === undefined) return;
    const fileName = path.basename(absolutePath);
    try {
      await rm(absolutePath, { force: true });
    } catch (error) {
      getLogManager().error(LOG_SOURCE_FILE, '清理上传头像失败', { fileName, error });
      throw error;
    }
    getLogManager().info(LOG_SOURCE_FILE, '上传头像清理操作已完成', { fileName });
  }

  /** 将公开头像路径解析为本地文件路径。 */
  public resolvePublicPath(relativePath: string): string | undefined {
    if (!relativePath.startsWith(UPLOAD_URL_PREFIX)) return undefined;
    const absolutePath = path.resolve(this.uploadRoot, relativePath.slice(UPLOAD_URL_PREFIX.length));
    return absolutePath.startsWith(this.uploadRoot + path.sep) ? absolutePath : undefined;
  }
}

let uploadManager: UploadManager | undefined;

/** 初始化唯一上传管理器。 */
function initializeUploadManager(uploadRoot: string): void {
  if (uploadManager !== undefined) throw new Error('UploadManager has already been initialized');
  uploadManager = new UploadManager(uploadRoot);
  getLogManager().info(LOG_SOURCE_FILE, '上传管理器已就绪', { uploadRoot, maxAvatarBytes: MAX_UPLOAD_BYTES });
}

/** 获取已初始化的唯一上传管理器。 */
function getUploadManager(): UploadManager {
  if (uploadManager === undefined) throw new Error('UploadManager has not been initialized');
  return uploadManager;
}

export { initializeUploadManager, getUploadManager };
