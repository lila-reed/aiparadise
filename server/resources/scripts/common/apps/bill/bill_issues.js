/**
 * 记录一处可定位的账单异常。没有传入回调时维持严格解析行为。
 * @param {{onIssue?: Function}} options 调用方可选的诊断回调。
 * @param {string} location 原文件的行号、页码或来源位置。
 * @param {Error} error 解析或核对失败的原因。
 * @param {string|Array} raw 相关原始字段，仅供本机诊断。
 * @param {boolean} kept 为 true 时保留交易并提醒核对，否则跳过。
 */
export function reportIssue(options, location, error, raw = '', kept = false) {
  if (!options?.onIssue) {
    if (!kept) throw error;
    return;
  }
  options.onIssue({
    location, reason: error.message, kept,
    raw: typeof raw === 'string' ? raw : JSON.stringify(raw),
  });
}

/** 表格错误在严格模式中保留行号，诊断模式下单独显示位置。 */
export function reportRowIssue(options, line, error, fields) {
  const location = `第 ${line} 行`;
  const prefix = `数据错误：${location}，`;
  const reason = error.message.startsWith(prefix) ? error.message.slice(prefix.length) : error.message;
  if (!options.onIssue) throw new Error(prefix + reason);
  reportIssue(options, location, new Error(reason), fields);
}
