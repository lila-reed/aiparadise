import { INTERACTION_AUDIO, validateInteractionAudio } from "../../../common/games/interaction/interaction_audio.js";
import { INTERACTION_REQUEST } from "../../../common/games/interaction/interaction_online_protocol.js";
import { button, element } from "./interaction_dom.js";

const { sampleRate, maxSeconds } = INTERACTION_AUDIO;
const HEADER_BYTES = 44;
const SAMPLE_BYTES = 2;

/** 解码时由浏览器重采样，再混合为单声道，统一输出 16 位 PCM WAV。 */
async function encodeRecording(chunks) {
  const context = new OfflineAudioContext(1, 1, sampleRate);
  const decoded = await context.decodeAudioData(await new Blob(chunks).arrayBuffer());
  const samples = Math.min(decoded.length, sampleRate * maxSeconds);
  if (!samples) throw new Error("录音为空，请重试。");
  const size = samples * SAMPLE_BYTES;
  const bytes = new DataView(new ArrayBuffer(HEADER_BYTES + size));
  const write = (offset, text) => {
    for (let i = 0; i < text.length; i++) bytes.setUint8(offset + i, text.charCodeAt(i));
  };
  write(0, "RIFF");
  bytes.setUint32(4, HEADER_BYTES + size - 8, true);
  write(8, "WAVEfmt ");
  bytes.setUint32(16, 16, true);
  bytes.setUint16(20, 1, true);
  bytes.setUint16(22, 1, true);
  bytes.setUint32(24, sampleRate, true);
  bytes.setUint32(28, sampleRate * SAMPLE_BYTES, true);
  bytes.setUint16(32, SAMPLE_BYTES, true);
  bytes.setUint16(34, 16, true);
  write(36, "data");
  bytes.setUint32(40, size, true);
  const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
  for (let i = 0; i < samples; i++) {
    let value = 0;
    for (const channel of channels) value += channel[i];
    value = Math.max(-1, Math.min(1, value / channels.length));
    bytes.setInt16(HEADER_BYTES + i * SAMPLE_BYTES, Math.round(value * 32767), true);
  }
  const data = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes]));
  });
  return validateInteractionAudio({ mimeType: "audio/wav", data });
}

/** 一个请求对应一套录音控件，过期、取消或离开房间时立即释放麦克风。 */
export function mountRecorder(container, online, requestId, onError) {
  const controls = container.firstElementChild;
  const row = element("div", "action-buttons recording-controls");
  const record = button("语音发言", () => active ? stop(true) : start());
  const cancel = button("取消", () => stop(false), "button button-quiet");
  const status = element("span", "setting-note");
  status.setAttribute("role", "status");
  row.append(record, cancel, status);
  container.append(row);
  let active = null;

  function reset() {
    active = null;
    controls.inert = false;
    record.disabled = false;
    record.textContent = "语音发言";
    cancel.hidden = true;
    status.textContent = `最多 ${maxSeconds} 秒，到时自动发送`;
  }

  function release(session) {
    clearInterval(session.timer);
    clearTimeout(session.limit);
    if (session.recorder?.state === "recording") session.recorder.stop();
    session.stream?.getTracks().forEach(track => track.stop());
  }

  function stop(send) {
    if (!active) return;
    const session = active;
    session.send = send;
    if (!send) reset();
    else {
      record.disabled = true;
      cancel.hidden = true;
      status.textContent = "正在处理录音…";
    }
    release(session);
  }

  async function sendAudio(session, chunks) {
    release(session);
    if (active !== session) return;
    if (!session.send) {
      reset();
      onError("麦克风已中断，请重新录制。");
      return;
    }
    try {
      const audio = await encodeRecording(chunks);
      if (active !== session || online.room?.matchId !== session.matchId) return;
      const targetId = controls.querySelector("select")?.value || null;
      online.send(INTERACTION_REQUEST.Voice, { matchId: session.matchId, requestId, targetId, audio });
      status.textContent = online.room.settings.asrId ? "已上传，正在识别…" : "正在发送…";
    } catch {
      if (active === session) {
        reset();
        onError("无法处理或发送录音，请重试或改用文字。");
      }
    }
  }

  async function start() {
    onError(null);
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.OfflineAudioContext) {
      onError("当前环境无法录音，请使用 HTTPS 或 localhost 并允许麦克风访问。");
      return;
    }
    const session = active = { matchId: online.room.matchId };
    controls.inert = true;
    record.disabled = true;
    cancel.hidden = false;
    status.textContent = "等待麦克风授权…";
    try {
      session.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (active !== session) return release(session);
      const chunks = [];
      const recorder = session.recorder = new MediaRecorder(session.stream);
      recorder.ondataavailable = event => chunks.push(event.data);
      recorder.onstop = () => void sendAudio(session, chunks);
      recorder.onerror = () => {
        if (active === session) {
          stop(false);
          onError("录制失败，请重新录制或改用文字。");
        }
      };
      recorder.start();
      record.disabled = false;
      record.textContent = "结束并发送";
      const started = performance.now();
      const tick = () => {
        const elapsed = Math.floor((performance.now() - started) / 1000);
        status.textContent = `录音中 · ${elapsed} / ${maxSeconds} 秒`;
      };
      tick();
      session.timer = setInterval(tick, 500);
      session.limit = setTimeout(() => stop(true), maxSeconds * 1000);
    } catch {
      if (active === session) {
        stop(false);
        onError("无法打开麦克风，请检查设备和录音权限。");
      }
    }
  }

  reset();
  return {
    dispose: () => stop(false),
    retry: () => { if (active?.send) reset(); },
  };
}
