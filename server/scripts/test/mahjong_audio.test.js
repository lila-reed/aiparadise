import assert from "node:assert/strict";
import test from "node:test";
import {
  getMahjongDiscardSound, getMahjongMeldSound, getMahjongVoice, getMahjongWinSound, MahjongAudio, mahjongSoundUrls,
} from "../../resources/scripts/browser/games/mahjong/mahjong_audio.js";
import { gameMediaUrl } from "../../resources/scripts/browser/games/game_media.js";
import config from "../../resources/config/mahjong_rules.json" with { type: "json" };

class FakeAudio {
  static instances = [];
  static nextPlayback = null;
  listeners = new Map();
  paused = false;
  removedSource = false;
  loaded = 0;

  constructor(source) {
    this.source = source;
    FakeAudio.instances.push(this);
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  removeAttribute(name) {
    if (name === "src") this.removedSource = true;
  }

  load() {
    this.loaded++;
  }

  play() {
    this.paused = false;
    const playback = FakeAudio.nextPlayback ?? Promise.resolve();
    FakeAudio.nextPlayback = null;
    return playback;
  }

  pause() {
    this.paused = true;
  }

  emit(type) {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }
}

async function withAudio(testBody) {
  const originalAudio = globalThis.Audio;
  const button = {
    listeners: new Map(),
    attributes: {},
    addEventListener(type, callback) { this.listeners.set(type, callback); },
    setAttribute(name, value) { this.attributes[name] = value; },
  };
  FakeAudio.instances = [];
  FakeAudio.nextPlayback = null;
  globalThis.Audio = FakeAudio;
  try {
    await testBody(button);
  } finally {
    globalThis.Audio = originalAudio;
  }
}

test("discard voice names cover numbered tiles, honors, and flower tiles", () => {
  assert.equal(getMahjongDiscardSound(0), "wan_1");
  assert.equal(getMahjongDiscardSound(17), "tiao_9");
  assert.equal(getMahjongDiscardSound(18), "tong_1");
  assert.equal(getMahjongDiscardSound(26), "tong_9");
  assert.equal(getMahjongDiscardSound(27), "feng_dong");
  assert.equal(getMahjongDiscardSound(30), "feng_bei");
  assert.equal(getMahjongDiscardSound(31), "jian_zhong");
  assert.equal(getMahjongDiscardSound(33), "jian_bai");
  assert.equal(getMahjongDiscardSound(34), "hua");
  assert.equal(getMahjongDiscardSound(41), "hua");
  assert.equal(getMahjongDiscardSound(-1), null);
  assert.equal(getMahjongDiscardSound(42), null);
});

test("meld and win voices follow the operation and winning context", () => {
  assert.equal(getMahjongMeldSound("chi"), "chi");
  assert.equal(getMahjongMeldSound("peng"), "peng");
  assert.equal(getMahjongMeldSound("concealedKong"), "gang");
  assert.equal(getMahjongMeldSound("addedKong"), "gang");
  assert.equal(getMahjongMeldSound("honorBank"), "gang");
  assert.equal(getMahjongMeldSound("flower"), "buhua");
  assert.equal(getMahjongMeldSound("pass"), null);
  assert.equal(getMahjongWinSound({ fromSeat: 2 }, null), "hule");
  assert.equal(getMahjongWinSound({ fromSeat: null }, null), "zimo");
  assert.equal(getMahjongWinSound({
    fromSeat: null, patterns: [{ id: "lastTileDraw" }],
  }, null), "haidilaoyue");
  assert.equal(getMahjongWinSound({ fromSeat: 1, robKong: true }, null), "qianggang");
});

test("configured defaults select female voice for bots and unspecified human profiles", () => {
  assert.deepEqual(config.voiceDefaults, { robotGender: "female", humanGender: "female" });
  assert.equal(getMahjongVoice("男", true), "female");
  assert.equal(getMahjongVoice(undefined, true), "female");
  assert.equal(getMahjongVoice("男", false), "male");
  assert.equal(getMahjongVoice("女", false), "female");
  assert.equal(getMahjongVoice("其他", false), "female");
  assert.equal(getMahjongVoice(undefined, false), "female");
});

test("each rapid mahjong operation starts its own sound immediately", async () => {
  await withAudio(async button => {
    const player = new MahjongAudio(button);
    player.play("wan_1", "female");
    player.play("peng", "male");
    player.play("wan_1", "female");

    const played = FakeAudio.instances.map(audio => audio.source);
    assert.deepEqual(played, [
      "/audio/mahjong/female/wan_1.wav",
      "/audio/mahjong/male/peng.wav",
      "/audio/mahjong/female/wan_1.wav",
    ].map(gameMediaUrl));
    const preloaded = mahjongSoundUrls();
    assert.ok(played.every(url => preloaded.includes(url)));
    assert.ok(FakeAudio.instances.every(audio => !audio.paused));
    FakeAudio.instances[1].emit("ended");
    assert.equal(FakeAudio.instances[1].removedSource, true);
    assert.ok(FakeAudio.instances[0].loaded === 0 && FakeAudio.instances[2].loaded === 0);
  });
});

test("muting immediately pauses every overlapping sound and ignores stale play rejection", async () => {
  await withAudio(async button => {
    const errors = [];
    const player = new MahjongAudio(button, error => errors.push(error.message));
    let rejectPlayback;
    FakeAudio.nextPlayback = new Promise((_, reject) => { rejectPlayback = reject; });
    player.play("wan_1", "female");
    player.play("peng", "male");
    const playing = [...FakeAudio.instances];

    player.setMuted(true);
    assert.ok(playing.every(audio => audio.paused && audio.removedSource && audio.loaded === 1));
    rejectPlayback(new Error("aborted after mute"));
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(errors, []);
    player.play("gang", "male");
    assert.equal(FakeAudio.instances.length, 2);
    assert.equal(button.attributes["aria-pressed"], "true");
    player.setMuted(false);
    assert.equal(button.attributes["aria-pressed"], "false");
  });
});

test("playback failures report once and release that audio instance", async () => {
  await withAudio(async button => {
    const errors = [];
    const player = new MahjongAudio(button, error => errors.push(error.message));
    player.play("chi", "female");
    FakeAudio.instances[0].emit("error");

    assert.deepEqual(errors, ["麻将音效播放失败：female/chi.wav"]);
    assert.equal(FakeAudio.instances[0].removedSource, true);
    assert.equal(FakeAudio.instances[0].loaded, 1);
  });
});
