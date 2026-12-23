import assert from "node:assert/strict";
import test from "node:test";
import { INTERACTION_SPEAK, InteractionGameOutput } from "../../resources/scripts/common/games/interaction/index.js";
import { INTERACTION_AUDIO, validateInteractionAudio } from "../../resources/scripts/common/games/interaction/interaction_audio.js";
import { UndercoverGame, UndercoverGameInput, UndercoverGameOutput } from "../../resources/scripts/common/games/interaction/undercover/index.js";

const ids = ["audio-seat-1", "audio-seat-2", "audio-seat-3", "audio-seat-4"];
const audio = Object.freeze({ mimeType: "audio/wav", data: "AQID" });

function createGame() {
  const game = new UndercoverGame({
    playerIds: ids,
    wordBank: [{ category: "测试", words: ["苹果", "梨"] }],
    random: () => 0,
  });
  game.start();
  return game;
}

test("互动音频回放按动作保存并在重放推进时读取，状态不含音频", () => {
  const game = createGame();
  const request = game.getState(ids[0]).self.request;
  assert.equal(request.type, INTERACTION_SPEAK);
  game.submitDecision(ids[0], { type: INTERACTION_SPEAK, value: "苹果" }, request.id, audio);

  const dataset = game.exportReplayDataset();
  assert.deepEqual(dataset.actions[1].audio, audio);
  assert.equal("audio" in game.getState(ids[0]), false);

  const replay = UndercoverGame.createReplay(JSON.parse(JSON.stringify(dataset)));
  assert.equal(replay.getLastReplayAudio(), null);
  assert.equal(replay.advanceReplay(), true);
  assert.equal(replay.getLastReplayAudio(), null);
  assert.equal(replay.advanceReplay(), true);
  const firstClip = replay.getLastReplayAudio();
  assert.deepEqual(firstClip, audio);
  firstClip.data = "changed";
  assert.deepEqual(replay.getLastReplayAudio(), audio);
  assert.deepEqual(replay.getState(ids[0]), { ...game.getState(ids[0]), isReplay: true });
  assert.deepEqual(replay.exportReplayDataset(), dataset);
});

test("互动音频格式、决策类型与总量均受限制，旧回放仍可播放", () => {
  assert.deepEqual(validateInteractionAudio(audio), { ...audio, byteLength: 3 });
  assert.deepEqual(INTERACTION_AUDIO, {
    sampleRate: 16000, maxSeconds: 30, maxClipBytes: 1024 * 1024, maxMatchBytes: 32 * 1024 * 1024,
  });
  const nearLimit = Buffer.alloc(INTERACTION_AUDIO.maxClipBytes - 1).toString("base64");
  assert.equal(validateInteractionAudio({ mimeType: "audio/mpeg", data: nearLimit }).byteLength,
    INTERACTION_AUDIO.maxClipBytes - 1);
  for (const invalid of [
    { mimeType: "audio/ogg", data: audio.data },
    { mimeType: "audio/wav;evil=1", data: audio.data },
    { mimeType: "audio/wav", data: "AQI=" + "!" },
    { mimeType: "audio/wav", data: "data:audio/wav;base64,AQID" },
    { mimeType: "audio/wav", data: "A".repeat(2 * 1024 * 1024) },
  ]) assert.throws(() => validateInteractionAudio(invalid));

  const game = createGame();
  const request = game.getState(ids[0]).self.request;
  assert.throws(() => game.submitDecision(ids[0], { type: "vote", value: ids[1] }, request.id, audio));
  game.submitDecision(ids[0], { type: INTERACTION_SPEAK, value: "发言" }, request.id);
  const legacy = JSON.parse(JSON.stringify(game.exportReplayDataset()));
  delete legacy.actions[1].audio;
  const replay = UndercoverGame.createReplay(legacy);
  while (replay.advanceReplay()) {}
  assert.equal(replay.getLastReplayAudio(), null);
  assert.deepEqual(replay.exportReplayDataset(), legacy);

  const invalidReplay = { ...legacy, actions: legacy.actions.map((action) => ({ ...action })) };
  invalidReplay.actions[1].audio = { ...audio, data: "AAA!" };
  assert.throws(() => UndercoverGame.createReplay(invalidReplay));
  invalidReplay.actions[1].audio = audio;
  invalidReplay.actions[1].decision = { type: "vote", value: ids[1] };
  assert.throws(() => UndercoverGame.createReplay(invalidReplay));
});

test("InteractionGameOutput.submitSpeech 使用绑定座位与当前请求校验", () => {
  const game = createGame();
  const input = new UndercoverGameInput();
  const output = new InteractionGameOutput();
  game.registerInput(input, ids[0]);
  game.registerOutput(output, ids[0]);
  const request = input.getState().self.request;
  output.submitSpeech("port speech", request.id);
  assert.equal(game.getState(ids[0]).speechHistory[0].text, "port speech");
  assert.throws(() => output.submitSpeech("stale", request.id));
  assert.throws(() => output.submitSpeech("wrong text type", "wrong-request"), Error);
  assert.equal(output.isRegistered, true);
  assert.ok(output instanceof InteractionGameOutput);
  assert.ok(new UndercoverGameOutput() instanceof InteractionGameOutput);
});
