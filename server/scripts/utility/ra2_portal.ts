import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import main from '../../config/main.json';
import { RA2_PORTAL } from '../../resources/scripts/common/portal.js';

const settingsPath = resolve(__dirname, '..', main.databaseRoot, 'ra2remake.url');
let currentUrl: string | undefined;

/** 只接受不含登录凭据的完整网页地址，保留路径、查询参数和锚点。 */
export function validExperienceUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > RA2_PORTAL.maxLength ||
    !/^https?:\/\/[^/\\?#]/i.test(value) || /[\s\\\x00-\x1f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

/** 首次访问时从部署数据目录加载，磁盘内容也要经过相同的校验。 */
export function experienceUrl(): string {
  if (currentUrl !== undefined) return currentUrl;
  try {
    const saved = readFileSync(settingsPath, 'utf8').trim();
    if (validExperienceUrl(saved)) return currentUrl = saved;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return currentUrl = RA2_PORTAL.defaultUrl;
}

/** 先原子替换文件，写入成功后才发布新地址。 */
export function saveExperienceUrl(url: string): void {
  const tempPath = settingsPath + '.tmp';
  writeFileSync(tempPath, url);
  renameSync(tempPath, settingsPath);
  currentUrl = url;
}
