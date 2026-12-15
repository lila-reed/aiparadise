"use strict";

/**
 * 定义平台可替换的 JSON 序列化能力。
 */
export class JsonSerializer {
  serialize() {
    throw new Error("必须由具体序列化器实现 serialize。");
  }

  deserialize() {
    throw new Error("必须由具体序列化器实现 deserialize。");
  }
}
