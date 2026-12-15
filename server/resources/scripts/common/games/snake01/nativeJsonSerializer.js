"use strict";

import { JsonSerializer } from "./jsonSerializer.js";

/**
 * 使用 ECMAScript 内建 JSON API 的跨平台序列化器。
 */
export class NativeJsonSerializer extends JsonSerializer {
  serialize(value) {
    if (value === null || typeof value !== "object") {
      throw new TypeError("只能序列化对象。");
    }

    return JSON.stringify(value);
  }

  deserialize(json, Type) {
    if (typeof json !== "string") {
      throw new TypeError("JSON 文本必须是字符串。");
    }
    if (typeof Type !== "function" || typeof Type.fromObject !== "function") {
      throw new TypeError("反序列化目标必须提供 fromObject 工厂方法。");
    }

    const value = JSON.parse(json);
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError("JSON 根值必须是对象。");
    }

    return Type.fromObject(value);
  }
}
