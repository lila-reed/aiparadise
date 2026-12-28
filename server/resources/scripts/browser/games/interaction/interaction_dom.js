import { element } from "../game_dom.js";
export { button, byId, element } from "../game_dom.js";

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

