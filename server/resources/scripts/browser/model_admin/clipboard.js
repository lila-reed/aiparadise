/** 只在点击时读取可见文本。剪贴板不可用时选中文字，忽略已失效的登录任务或列表项。 */
export async function copyDisplayedText(element, status, success) {
  const text = element.textContent;
  if (!text) return;
  const current = () => element.isConnected && element.textContent === text;
  try {
    await navigator.clipboard.writeText(text);
    if (current()) status.textContent = success;
  } catch {
    if (!current()) return;
    const selection = window.getSelection();
    selection.selectAllChildren(element);
    status.textContent = '已选中，请手动复制';
  }
}
