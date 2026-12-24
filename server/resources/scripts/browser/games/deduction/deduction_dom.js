/** 在静态页面查找按标识约定的元素。 */
export function byId(id) {
  return document.getElementById(id);
}

/** 用文本节点构造元素，包括来自回放数据的可见文本。 */
export function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 构建非表单提交按钮。 */
export function button(text, action, className = "button") {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

/** 联机 AI 使用账号头像，其他座位及回放使用共用图集。 */
export function avatar(index, className = "seat-avatar", avatarPath) {
  if (avatarPath) {
    const image = element("img", className);
    image.alt = "";
    image.src = avatarPath;
    image.addEventListener("error", () => image.replaceWith(avatar(index, className)), { once: true });
    return image;
  }
  const PORTRAIT_COLUMNS = 4;
  const PORTRAIT_ROWS = 3;
  const portrait = element("span", className);
  const x = (index % PORTRAIT_COLUMNS) / (PORTRAIT_COLUMNS - 1);
  const y = Math.floor(index / PORTRAIT_COLUMNS) / (PORTRAIT_ROWS - 1);
  portrait.style.backgroundPosition = `${x * 100}% ${y * 100}%`;
  portrait.setAttribute("aria-hidden", "true");
  return portrait;
}
