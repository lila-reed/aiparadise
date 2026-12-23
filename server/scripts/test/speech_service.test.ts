import assert from 'node:assert/strict';
import { test } from 'node:test';
import { qwenSynthesisOptions } from '../features/model_admin/speech_service.js';

const config = { entryId: 1, model: 'qwen-audio-3.1-tts-flash', voice: 'test-voice', speed: 1.2, pitch: 0.9 };

test('千问 3.1 Flash 短答单独提示读完整尾音，标点和空格不占字数', () => {
  for (const text of ['是', '否！', ' 是？ ', '错啦……', '不 太 对 哦！', 'OK', '１']) {
    const options = qwenSynthesisOptions(config, text);
    assert.match(options.instruction ?? '', /完整的尾音/);
    assert.equal(options.rate, config.speed);
    assert.equal(options.pitch, config.pitch);
  }
});

test('普通句子、纯标点和其他千问模型保持原来的合成参数', () => {
  const original = { rate: config.speed, pitch: config.pitch };
  for (const text of ['这次猜对了！', '虽然不对，但是很接近了。', '……']) {
    assert.deepEqual(qwenSynthesisOptions(config, text), original);
  }
  assert.deepEqual(qwenSynthesisOptions({ ...config, model: 'qwen3-tts-flash' }, '是'), original);
});
