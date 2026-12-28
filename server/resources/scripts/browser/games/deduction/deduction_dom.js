import { element } from "../game_dom.js";
export { button, byId, element } from "../game_dom.js";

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
