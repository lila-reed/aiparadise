/** 后台连接管理资源。 */
export const MODEL_ADMIN = Object.freeze({
  root: '/api/manager/models', keys: 'keys', users: 'users', devices: 'devices', subscriptions: 'subscriptions',
  speech: 'speech', speechUsers: 'speech-users', speechVoices: 'speech-voices', speechPreview: 'speech-preview',
  voiceDesign: 'voice-design',
});

/** 千问录音棚的设计参数与云端列表分页大小。 */
export const VOICE_DESIGN = Object.freeze({
  promptMax: 500, previewMin: 15, previewMax: 200, pageSize: 10,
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
