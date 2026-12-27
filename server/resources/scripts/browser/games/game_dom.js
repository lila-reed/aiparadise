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
