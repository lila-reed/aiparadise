import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const RESOURCE_ROOT = resolve(__dirname, '../../resources');

/** 配置文件中按 ID 引用的视频。 */
export interface AIVideo {
  id: string;
  name: string;
  url: string;
}

/** 同组角色共享视频和默认图片目录。 */
export interface AIBaseGroup {
  id: string;
  name: string;
  creatorName?: string;
  imageDirectoryName?: string;
  videos: string[];
}

/** 公开目录中的角色模板，按 sort 升序显示。 */
export interface AIBaseInfo {
  id: string;
  name: string;
  groupId: string;
  sort: number;
  nickname?: string;
  gender?: string;
  race?: string;
  description?: string;
  /** 组目录下的角色专属图片目录。 */
  imageDirectoryName?: string;
  videos: string[];
}

/** 已关联组别的角色，缺少专属图片时使用同组资源。 */
export class AIUserBase {
  constructor(readonly group: AIBaseGroup, readonly base: AIBaseInfo) {}

  /** 逐段编码文件名，在 Windows 和 POSIX 上生成相同的站内 URL。 */
  resourceUrl(root: string, relativePath: string): string {
    const group = join(root.trim(), this.group.imageDirectoryName?.trim() ?? '');
    const directory = this.base.imageDirectoryName?.trim();
    const file = relativePath.trim();
    const folder = directory && existsSync(join(RESOURCE_ROOT, group, directory, file))
      ? join(group, directory) : group;
    return '/' + join(folder, file).split(/[\\/]/).filter(Boolean).map(encodeURIComponent).join('/');
  }
}
