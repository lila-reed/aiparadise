import { AIBaseGroup, AIBaseInfo, AIUserConfig } from "./ai_user.config.js"
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const SERVER_RESOURCE_ROOT = resolve(__dirname, '../../resources');

/* 定义 AI User 行为的类型 */
class AIUserBase {
  group: AIBaseGroup;
  base: AIBaseInfo;

  public constructor(group: AIBaseGroup, base: AIBaseInfo) {
    this.group = group;
    this.base = base;
  }

  /**
   * 目标图片路径转换为可访问的相对路径
   * @param commonPrefixPath 公共路径
   * @param relativePath 图片相对路径
   */
  public getImagePath(commonPrefixPath: string, relativePath: string) {
    const prefix = commonPrefixPath.trim();
    const relative = relativePath.trim();
    const baseImagePath = join(prefix, this.group.imageDirectoryName?.trim() ?? "", this.base.imageDirectoryName?.trim() ?? "", relative);

    if (existsSync(join(SERVER_RESOURCE_ROOT, baseImagePath))) {
      return baseImagePath;
    }

    return join(prefix, this.group.imageDirectoryName?.trim() ?? "", relative);
  }
}

class AIUser {

}

export { AIUserBase, AIUser }
