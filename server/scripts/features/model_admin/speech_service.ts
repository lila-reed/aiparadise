import type { SpeechSynthesizerOptions } from 'dashscope-sdk-nodejs/tts';
import { createElevenLabsSpeech, createQwenSpeech } from '../../../lilanode/server/scripts/speech/synthesis.js';
import type { SpeechConfig, SpeechProvider } from './speech_admin.js';

/** 试听只发送一次请求，避免自动重试消耗额外额度。 */
function elevenLabs(apiKey: string) {
  const { ElevenLabsClient }: typeof import('@elevenlabs/elevenlabs-js') = require('@elevenlabs/elevenlabs-js');
  return createElevenLabsSpeech(new ElevenLabsClient({ apiKey, maxRetries: 0, timeoutInSeconds: 30 }));
}

/** 千问采用公共库的本地音色目录，合成时才建立连接。 */
function qwen(apiKey: string) {
  return createQwenSpeech((options: SpeechSynthesizerOptions) => {
    const { SpeechSynthesizer }: typeof import('dashscope-sdk-nodejs/tts') = require('dashscope-sdk-nodejs/tts');
    return new SpeechSynthesizer({ ...options, apiKey });
  });
}

/** 仅向管理页面返回音色名称和编号。 */
export async function listSpeechVoices(provider: SpeechProvider, apiKey: string) {
  const service = provider === 'qwen' ? qwen(apiKey) : elevenLabs(apiKey);
  return (await service.listVoices()).map(({ id, name }) => ({ id, name }));
}

/** 将用户设置映射到各服务商的原生参数，音频统一为 MP3。 */
export async function previewSpeech(provider: SpeechProvider, apiKey: string, config: SpeechConfig, text: string) {
  const request = { text, model: config.model, voice: config.voice };
  return provider === 'qwen'
    ? qwen(apiKey).synthesize(request, { rate: config.speed, pitch: config.pitch })
    : elevenLabs(apiKey).synthesize(request, { voiceSettings: { speed: config.speed, stability: config.stability } });
}
