import type { SpeechSynthesizerOptions } from 'dashscope-sdk-nodejs/tts';
import { createElevenLabsSpeech, createQwenSpeech } from '../../../lilanode/server/scripts/speech/synthesis.js';
import type { SpeechConfig, SpeechProvider } from './speech_admin.js';

/** 3.1 Flash 的部分音色会过早结束极短的回答，标点和空格不计入长度。 */
const SHORT_SPEECH_MODEL = 'qwen-audio-3.1-tts-flash';
const SHORT_SPEECH_LIMIT = 4;
const SHORT_SPEECH_INSTRUCTION = '保持原有音色和语速，自然连贯地说完，吐字清晰，保留完整的尾音。';

/** 通过独立的合成指令提示模型收尾，保留原文、问句语气和用户的音色参数。 */
export function qwenSynthesisOptions(config: SpeechConfig, text: string) {
  const options: Pick<SpeechSynthesizerOptions, 'rate' | 'pitch' | 'instruction'> = {
    rate: config.speed, pitch: config.pitch,
  };
  if (config.model === SHORT_SPEECH_MODEL) {
    const length = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
    if (length > 0 && length <= SHORT_SPEECH_LIMIT) options.instruction = SHORT_SPEECH_INSTRUCTION;
  }
  return options;
}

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
export async function previewSpeech(provider: SpeechProvider, apiKey: string, config: SpeechConfig, text: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const request = { text, model: config.model, voice: config.voice };
  const pending = provider === 'qwen'
    ? qwen(apiKey).synthesize(request, qwenSynthesisOptions(config, text))
    : elevenLabs(apiKey).synthesize(request, { voiceSettings: { speed: config.speed, stability: config.stability } });
  if (!signal) return pending;
  const aborted = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(new Error('Speech request aborted'));
    else signal.addEventListener('abort', () => reject(new Error('Speech request aborted')), { once: true });
  });
  return Promise.race([pending, aborted]);
}
