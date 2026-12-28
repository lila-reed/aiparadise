import config from "../../../../config/mahjong_rules.json" with { type: "json" };
import { gameMediaUrl } from "../game_media.js";

const AUDIO_PATH = "/audio/mahjong/";
const VOICES = new Set(["male", "female"]);
const VOICE_DEFAULTS = config.voiceDefaults;
if (!VOICE_DEFAULTS || !VOICES.has(VOICE_DEFAULTS.robotGender) || !VOICES.has(VOICE_DEFAULTS.humanGender)) {
  throw new TypeError("麻将音效默认性别配置无效。");
}
const SOUND_FILES = new Set([
  "buhua", "chi", "feng_bei", "feng_dong", "feng_nan", "feng_xi", "gang", "haidilaoyue", "hua",
  "hule", "jian_bai", "jian_fa", "jian_zhong", "peng", "qianggang", "tingpai", "tiao_1", "tiao_2",
  "tiao_3", "tiao_4", "tiao_5", "tiao_6", "tiao_7", "tiao_8", "tiao_9", "tong_1", "tong_2",
  "tong_3", "tong_4", "tong_5", "tong_6", "tong_7", "tong_8", "tong_9", "wan_1", "wan_2",
  "wan_3", "wan_4", "wan_5", "wan_6", "wan_7", "wan_8", "wan_9", "zimo",
]);
const WIND_SOUNDS = ["feng_dong", "feng_nan", "feng_xi", "feng_bei"];
const DRAGON_SOUNDS = ["jian_zhong", "jian_fa", "jian_bai"];

/** 获取预加载和播放共用的语音地址。 */
function mahjongSoundUrl(voice, sound) {
  return gameMediaUrl(`${AUDIO_PATH}${voice}/${sound}.wav`);
}

/** 列出两种声线的全部语音资源。 */
export function mahjongSoundUrls() {
  return [...VOICES].flatMap(voice => [...SOUND_FILES].map(sound => mahjongSoundUrl(voice, sound)));
}

/** 返回一张被打出麻将牌对应的叫牌语音。 */
export function getMahjongDiscardSound(tile) {
  if (!Number.isInteger(tile) || tile < 0 || tile > 41) return null;
  if (tile < 9) return `wan_${tile + 1}`;
  if (tile < 18) return `tiao_${tile - 8}`;
  if (tile < 27) return `tong_${tile - 17}`;
  if (tile < 31) return WIND_SOUNDS[tile - 27];
  if (tile < 34) return DRAGON_SOUNDS[tile - 31];
  return "hua";
}

/** 返回吃碰杠、报听或补花操作的语音。 */
export function getMahjongMeldSound(type) {
  switch (type) {
    case "chi": return "chi";
    case "peng": return "peng";
    case "exposedKong":
    case "concealedKong":
    case "addedKong":
    case "singleKong":
    case "windKong":
    case "dragonKong":
    case "honorBank": return "gang";
    case "flower": return "buhua";
    default: return null;
  }
}

/** 根据胡牌来源和番型选择结算语音。 */
export function getMahjongWinSound(win, offer) {
  if (win?.robKong || offer?.type === "addedKong") return "qianggang";
  if (win?.fromSeat === null) {
    if (win.patterns?.some(pattern => ["lastTileDraw", "whLast", "jpHaitei"].includes(pattern.id))) return "haidilaoyue";
    return "zimo";
  }
  return "hule";
}

/** 机器人使用配置默认声线；真人优先使用明确的性别资料，否则使用配置默认声线。 */
export function getMahjongVoice(gender, isBot) {
  if (isBot) return VOICE_DEFAULTS.robotGender;
  if (gender === "男") return "male";
  if (gender === "女") return "female";
  return VOICE_DEFAULTS.humanGender;
}

/** 每个麻将操作立刻播放独立语音，连续操作可以重叠播报。 */
export class MahjongAudio {
  #button;
  #onError;
  #muted = false;
  #playing = new Set();

  /** @param {HTMLButtonElement} button 静音切换按钮。 @param {(error: Error) => void} onError 播放失败回调。 */
  constructor(button, onError = () => {}) {
    this.#button = button;
    this.#onError = onError;
    this.#button.addEventListener("click", () => this.setMuted(!this.#muted));
    this.#renderButton();
  }

  /** 静音或恢复语音；静音时立即停止全部正在播放的语音。 */
  setMuted(muted) {
    this.#muted = Boolean(muted);
    if (this.#muted) {
      for (const audio of this.#playing) {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
      }
      this.#playing.clear();
    }
    this.#renderButton();
  }

  /** 立即开始播放一条合法语音，与其他操作声音独立。 */
  play(sound, voice) {
    if (this.#muted || !SOUND_FILES.has(sound) || !VOICES.has(voice)) return;
    const audio = new Audio(mahjongSoundUrl(voice, sound));
    this.#playing.add(audio);
    let completed = false;
    const finish = () => {
      if (completed) return;
      completed = true;
      audio.removeEventListener("ended", finish);
      audio.removeEventListener("error", fail);
      this.#playing.delete(audio);
      audio.removeAttribute("src");
      audio.load();
    };
    const fail = () => {
      if (completed || !this.#playing.has(audio)) return;
      this.#onError(new Error(`麻将音效播放失败：${voice}/${sound}.wav`));
      finish();
    };
    audio.addEventListener("ended", finish, { once: true });
    audio.addEventListener("error", fail, { once: true });
    try {
      const playback = audio.play();
      if (playback && typeof playback.catch === "function") playback.catch(fail);
    } catch {
      fail();
    }
  }

  #renderButton() {
    const label = this.#muted ? "开启音效" : "静音";
    this.#button.textContent = this.#muted ? "🔇" : "🔊";
    this.#button.setAttribute("aria-label", label);
    this.#button.title = label;
    this.#button.setAttribute("aria-pressed", String(this.#muted));
  }
}
