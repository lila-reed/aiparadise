import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { filterWordBank, getTopics } from "../../resources/scripts/common/games/interaction/interaction_topics.js";

const undercoverPath = new URL("../../resources/config/undercover_words.json", import.meta.url);
const hedbanzPath = new URL("../../resources/config/hedbanz_words.json", import.meta.url);

async function readBank(url) {
  return JSON.parse(await readFile(fileURLToPath(url), "utf8"));
}

test("getTopics preserves first-seen order and removes duplicate names", () => {
  assert.deepEqual(getTopics([
    { category: "饮品", words: ["牛奶", "豆浆"] },
    { category: "水果", words: ["苹果", "梨"] },
    { category: "饮品", words: ["茶", "水"] },
    { category: null, words: ["甲", "乙"] },
  ]), ["饮品", "水果"]);
});

test("topic selection returns independent records and validates selections", () => {
  const bank = [
    { category: "动物", words: ["猫", "狗", "兔"] },
    { category: "水果", words: ["苹果", "梨", "桃"] },
  ];
  const selected = filterWordBank(bank, ["水果"], "hard", 2);
  assert.deepEqual(selected, [bank[1]]);
  assert.notEqual(selected[0], bank[1]);
  assert.notEqual(selected[0].words, bank[1].words);
  selected[0].words.pop();
  assert.equal(bank[1].words.length, 3);
  assert.throws(() => filterWordBank(bank, [], "hard", 2), /非空/);
  assert.throws(() => filterWordBank(bank, ["动物", "动物"], "hard", 2), /不重复/);
  assert.throws(() => filterWordBank(bank, ["不存在"], "hard", 2), /不存在/);
});

test("easy mode keeps complete undercover pairs, up to twelve words per topic", async () => {
  const bank = await readBank(undercoverPath);
  const filtered = filterWordBank(bank, undefined, "easy", 2);
  assert.ok(filtered.length > 0);
  for (const entry of filtered) assert.equal(entry.words.length, 2);
  const byTopic = new Map();
  for (const entry of filtered) byTopic.set(entry.category, (byTopic.get(entry.category) ?? 0) + entry.words.length);
  for (const count of byTopic.values()) assert.ok(count <= 12);
  assert.ok(filterWordBank(bank, undefined, "hard", 2).length >= filtered.length);
});

test("easy mode limits hedbanz to twelve distinct words and filters small groups", async () => {
  const bank = await readBank(hedbanzPath);
  const filtered = filterWordBank(bank, undefined, "easy", 8);
  assert.ok(filtered.length > 0);
  assert.ok(filtered.every((group) => group.words.length >= 8 && group.words.length <= 12));
  assert.throws(() => filterWordBank(bank, undefined, "hard", 100), /没有符合/);
  assert.throws(() => filterWordBank(bank, undefined, "medium", 2), /难度/);
});

test("a category group that cannot serve the player count is omitted", () => {
  const bank = [
    { category: "少词类", words: ["甲", "乙"] },
    { category: "足够类", words: ["丙", "丁", "戊"] },
  ];
  assert.deepEqual(filterWordBank(bank, undefined, "hard", 3), [bank[1]]);
});
