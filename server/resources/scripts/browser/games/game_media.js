/** 更新内置棋牌素材时递增此版本，并同步麻将和扑克 CSS 中的牌底 URL。 */
const GAME_MEDIA_VERSION = 1;
const MEDIA_REQUEST_CONCURRENCY = 4;
const MEDIA_IDLE_TIMEOUT_MS = 1500;

/** 预加载和播放、绘制使用相同的版本化 URL。 */
export function gameMediaUrl(url) {
  return `${url}?v=${GAME_MEDIA_VERSION}`;
}

/** 在后台读取完整资源，让重复访问可以直接使用浏览器的 HTTP 缓存。 */
export function preloadGameMedia(urls) {
  const pending = urls.values();
  async function load() {
    for (const url of pending) {
      try {
        const response = await fetch(url, { cache: "force-cache", priority: "low" });
        if (response.ok) await response.arrayBuffer();
      } catch {
        // 预加载失败后，实际使用资源时仍可重试。
      }
    }
  }
  const start = () => {
    for (let worker = 0; worker < MEDIA_REQUEST_CONCURRENCY; worker++) void load();
  };
  if (typeof requestIdleCallback === "function") requestIdleCallback(start, { timeout: MEDIA_IDLE_TIMEOUT_MS });
  else setTimeout(start, 0);
}
