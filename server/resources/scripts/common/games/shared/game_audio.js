/** Shared limits for short in-game audio messages. */
export const GAME_AUDIO = Object.freeze({
  sampleRate: 16000,
  maxSeconds: 30,
  maxClipBytes: 1024 * 1024,
  maxMatchBytes: 32 * 1024 * 1024,
});

const AUDIO_MIME_TYPES = new Set(["audio/wav", "audio/mpeg"]);

/** Validate standard Base64 and return the exact decoded byte count. */
export function validateGameAudio(audio) {
  if (audio === null || typeof audio !== "object" || Array.isArray(audio)
    || !AUDIO_MIME_TYPES.has(audio.mimeType) || typeof audio.data !== "string") {
    throw new TypeError("游戏语音格式无效。");
  }
  const data = audio.data;
  const maxEncodedLength = Math.ceil(GAME_AUDIO.maxClipBytes / 3) * 4;
  if (data.length === 0 || data.length > maxEncodedLength || data.length % 4 !== 0
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
    throw new TypeError("游戏语音 Base64 无效。");
  }
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const byteLength = data.length / 4 * 3 - padding;
  if (byteLength < 1 || byteLength > GAME_AUDIO.maxClipBytes) {
    throw new RangeError("游戏语音大小超出限制。");
  }
  return Object.freeze({ mimeType: audio.mimeType, data, byteLength });
}
