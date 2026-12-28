import { once } from 'node:events';
import { GAME_AUDIO, validateGameAudio } from '../../resources/scripts/common/games/shared/game_audio.js';

/** Host-provided speech services. Credentials remain inside the host adapter. */
export interface GameSpeech {
  /** Return ASR connections available for a room. */
  listGameASR(): Array<{ id: number; name: string; model: string }>;
  /** Whether this account has a configured voice. */
  hasGameVoice(userId: number): boolean;
  /** Transcribe one recording through a server-managed connection. */
  transcribeGameAudio(id: number, audio: Buffer, format: 'wav', signal: AbortSignal): Promise<string>;
  /** Synthesize MP3 using the account's configured voice. */
  synthesizeGameVoice(userId: number, text: string, signal: AbortSignal): Promise<Buffer>;
}

/** Validated audio clip with its decoded byte length. */
export type VoiceAudio = ReturnType<typeof validateGameAudio>;

const VOICE_TIMEOUT_MS = 30_000;
const WAV_HEADER = 44;
const BYTES_PER_SAMPLE = 2;
const MAX_TRANSCRIPT = 1000;

/** Validate a mono, 16-bit PCM WAV recording created by the browser. */
export function readRecording(input: unknown) {
  const audio = validateGameAudio(input);
  const wav = Buffer.from(audio.data, 'base64');
  const length = wav.length - WAV_HEADER;
  const rate = GAME_AUDIO.sampleRate;
  if (audio.mimeType !== 'audio/wav' || length <= 0 || length % BYTES_PER_SAMPLE
    || length > rate * BYTES_PER_SAMPLE * GAME_AUDIO.maxSeconds
    || wav.toString('latin1', 0, 4) !== 'RIFF' || wav.readUInt32LE(4) !== wav.length - 8
    || wav.toString('latin1', 8, 16) !== 'WAVEfmt ' || wav.readUInt32LE(16) !== 16
    || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== rate
    || wav.readUInt32LE(28) !== rate * BYTES_PER_SAMPLE || wav.readUInt16LE(32) !== BYTES_PER_SAMPLE
    || wav.readUInt16LE(34) !== 16 || wav.toString('latin1', 36, 40) !== 'data' || wav.readUInt32LE(40) !== length) {
    throw new Error('请提交 30 秒以内的单声道 WAV 录音。');
  }
  return { audio, wav };
}

/** Bound each speech provider request and ignore late SDK results. */
async function bounded<T>(parent: AbortSignal, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  parent.throwIfAborted();
  const done = new AbortController();
  const signal = AbortSignal.any([parent, done.signal, AbortSignal.timeout(VOICE_TIMEOUT_MS)]);
  try {
    return await Promise.race([call(signal), once(signal, 'abort').then(() => { throw new Error('语音请求已取消。'); })]);
  } finally {
    done.abort();
  }
}

/** Shared ASR and TTS operations. Match-specific code accounts for accepted audio. */
export class GameVoice {
  protected bytes = 0;
  warning?: string;

  constructor(protected readonly service?: GameSpeech) {}

  /** Check remaining per-match audio capacity before an upload or synthesis. */
  requireSpace(audio: VoiceAudio) {
    if (this.bytes + audio.byteLength > GAME_AUDIO.maxMatchBytes) throw new Error('本局语音已达容量上限，请改用文字。');
  }

  /** Include one accepted recording or generated clip in the per-match budget. */
  addBytes(audio: VoiceAudio) {
    this.requireSpace(audio);
    this.bytes += audio.byteLength;
  }

  /** Transcribe a recording when the room requires text for AI decisions. */
  async transcribe(wav: Buffer, entry: number | undefined, signal: AbortSignal) {
    if (!this.service || !entry) throw new Error('本局包含 AI 用户，请房主在开局前选择语音识别连接，或改用文字。');
    try {
      const text = (await bounded(signal, abort => this.service!.transcribeGameAudio(entry, wav, 'wav', abort))).trim();
      if (text && text.length <= MAX_TRANSCRIPT) return text;
    } catch { /* Keep provider errors and credentials out of room messages. */ }
    throw new Error('语音识别失败，请重新录制或改用文字。');
  }

  /** Synthesize one AI utterance. A TTS failure leaves its text decision intact. */
  async synthesize(userId: number, text: string, signal: AbortSignal) {
    if (!this.service) return;
    try {
      if (!this.service.hasGameVoice(userId)) return;
      if (this.bytes >= GAME_AUDIO.maxMatchBytes) throw new Error();
      const buffer = await bounded(signal, abort => this.service!.synthesizeGameVoice(userId, text, abort));
      if (buffer.byteLength > GAME_AUDIO.maxClipBytes) throw new Error();
      const audio = validateGameAudio({ mimeType: 'audio/mpeg', data: buffer.toString('base64') });
      this.requireSpace(audio);
      return audio;
    } catch {
      if (!signal.aborted) this.warning = '有 AI 发言未能合成或存储语音，已保留文字。';
    }
  }
}
