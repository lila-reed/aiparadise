/** 在静态页面查找按标识约定的元素。 */
export function byId(id) {
  return document.getElementById(id);
}

/** 用文本节点构造元素，确保服务端或用户文本不触发 HTML 注入。 */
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

/** 构造座位头像：优先显示账号头像，无头像时使用共用的席位图集。 */
export function avatar(index, avatarPath = null, className = "seat-avatar") {
  if (avatarPath) {
    const img = document.createElement("img");
    img.className = className;
    img.src = avatarPath;
    img.alt = "";
    return img;
  }
  const PORTRAIT_COLUMNS = 4;
  const PORTRAIT_ROWS = 3;
  const portrait = element("span", className);
  const x = (index % PORTRAIT_COLUMNS) / (PORTRAIT_COLUMNS - 1);
  const y = (Math.floor(index / PORTRAIT_COLUMNS) % PORTRAIT_ROWS) / (PORTRAIT_ROWS - 1);
  portrait.style.backgroundPosition = `${x * 100}% ${y * 100}%`;
  portrait.setAttribute("aria-hidden", "true");
  return portrait;
}

