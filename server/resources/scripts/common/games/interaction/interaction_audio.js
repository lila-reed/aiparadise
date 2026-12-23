/** 互动语音片段的共享限制。 */
export const INTERACTION_AUDIO = Object.freeze({
  sampleRate: 16000,
  maxSeconds: 30,
  maxClipBytes: 1024 * 1024,
  maxMatchBytes: 32 * 1024 * 1024,
});

const AUDIO_MIME_TYPES = new Set(["audio/wav", "audio/mpeg"]);

/** 验证互动语音的标准 Base64 格式并返回解码后的字节数。 */
export function validateInteractionAudio(audio) {
  if (audio === null || typeof audio !== "object" || Array.isArray(audio)
    || !AUDIO_MIME_TYPES.has(audio.mimeType) || typeof audio.data !== "string") {
    throw new TypeError("互动语音格式无效。");
  }
  const data = audio.data;
  const maxEncodedLength = Math.ceil(INTERACTION_AUDIO.maxClipBytes / 3) * 4;
  if (data.length === 0 || data.length > maxEncodedLength || data.length % 4 !== 0
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
    throw new TypeError("互动语音 Base64 无效。");
  }
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const byteLength = data.length / 4 * 3 - padding;
  if (byteLength < 1 || byteLength > INTERACTION_AUDIO.maxClipBytes) {
    throw new RangeError("互动语音大小超出限制。");
  }
  return Object.freeze({ mimeType: audio.mimeType, data, byteLength });
}
