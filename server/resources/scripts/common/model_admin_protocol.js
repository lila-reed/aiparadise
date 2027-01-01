/** 后台连接管理资源。 */
export const MODEL_ADMIN = Object.freeze({
  root: '/api/manager/models', keys: 'keys', users: 'users', devices: 'devices', subscriptions: 'subscriptions',
  superGrok: 'supergrok', balance: 'balance', modelList: 'model-list',
  speech: 'speech', speechUsers: 'speech-users', speechVoices: 'speech-voices', speechPreview: 'speech-preview', asr: 'asr',
  voiceDesign: 'voice-design', voiceClone: 'voice-clone',
});

/** Qwen ASR 服务端允许的模型与地域。 */
export const ASR_MODELS = Object.freeze(['qwen-audio-3.1-asr-flash', 'qwen-audio-3.0-asr-flash']);
export const ASR_REGIONS = Object.freeze(['cn-beijing', 'ap-southeast-1']);

/** 参考音频的原文件上限和浏览器编码为 Data URI 时使用的媒体类型。 */
export const VOICE_CLONE = Object.freeze({
  maxBytes: 10 * 1024 * 1024, maxSeconds: 60, minSeconds: 5,
  formats: Object.freeze({ wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4' }),
});

/** 千问录音棚的设计参数、云端列表分页大小和本地名称长度上限。 */
export const VOICE_DESIGN = Object.freeze({
  promptMax: 500, previewMin: 15, previewMax: 200, pageSize: 10, nameMax: 64,
});

/** 服务商默认模型、语速范围及专属参数，供表单和服务端校验共用。 */
export const SPEECH_PROVIDERS = Object.freeze({
  elevenlabs: {
    name: 'ElevenLabs', model: 'eleven_multilingual_v2', speed: [0.7, 1.2],
    param: 'stability', label: '稳定性', range: [0, 1], initial: 0.5,
  },
  qwen: {
    name: '千问 Qwen-Audio-TTS', model: 'qwen-audio-3.1-tts-flash', speed: [0.5, 2],
    param: 'pitch', label: '音调', range: [0.5, 2], initial: 1,
  },
});
