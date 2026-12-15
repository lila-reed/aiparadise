/** 复制文本，兼容没有异步剪贴板接口的 HTTP 页面。 */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const previousFocus = document.activeElement;
    const buffer = document.createElement('textarea');
    buffer.value = text;
    buffer.readOnly = true;
    buffer.style.cssText = 'position: fixed; inset: 0 auto auto 0; opacity: 0; pointer-events: none;';
    document.body.append(buffer);
    try {
      buffer.select();
      if (!document.execCommand('copy')) throw new Error('Copy failed');
    } finally {
      buffer.remove();
      previousFocus?.focus({ preventScroll: true });
    }
  }
}
