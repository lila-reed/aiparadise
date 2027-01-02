export function node(tag, cls, text) {
  const dom = document.createElement(tag);
  if (cls) dom.className = cls;
  if (text !== undefined) dom.textContent = String(text);
  return dom;
}

export function button(label, action, cls = '') {
  const btn = node('button', cls, label);
  btn.type = 'button';
  btn.onclick = action;
  return btn;
}
