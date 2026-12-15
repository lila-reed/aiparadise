import assert from "node:assert/strict";
import test from "node:test";
import { DEDUCTION_SPEAK, DeductionSpeechChannel } from "../../resources/scripts/common/games/deduction/index.js";
import {
  AvalonDecisionType, AvalonFaction, AvalonGame, AvalonGameBotContainer, AvalonGameInput, AvalonGameOutput,
  AvalonPhase, AvalonRole,
} from "../../resources/scripts/common/games/deduction/avalon/index.js";
import {
  WerewolfDecisionType, WerewolfElimination, WerewolfFaction, WerewolfGame, WerewolfGameInput, WerewolfGameOutput,
  WerewolfPhase, WerewolfPotion, WerewolfRole, WerewolfSpeechTopic,
} from "../../resources/scripts/common/games/deduction/werewolf/index.js";

const NO_SHUFFLE_SAMPLE = 0.999;

/** 创建有序的可读座位标识。 */
function playerIds(count) {
  return Array.from({ length: count }, (_, index) => `seat-${index}`);
}

/** 使用固定发牌顺序开始一局。 */
function start(Game, count, options = {}) {
  const ids = playerIds(count);
  const game = new Game({ playerIds: ids, random: () => NO_SHUFFLE_SAMPLE, ...options });
  game.start();
  return { game, ids };
}

/** 查询持有指定角色的玩家，模拟裁判在测试中读取座位。 */
function roleIds(game, ids, role) {
  return ids.filter((id) => game.getState(id).self.role === role);
}

/** 提交当前座位的操作，同时验证请求类型。 */
function submit(game, id, type, value) {
  const request = game.getState(id).self.request;
  assert.equal(request?.type, type);
  game.submitDecision(id, { type, value }, request.id);
}

/** 让同一轮讨论按发言顺序全部响应。 */
function finishSpeech(game, ids, text = null) {
  for (let index = 0; index < ids.length; index += 1) {
    const speaker = ids.find((id) => game.getState(id).self.request?.type === DEDUCTION_SPEAK);
    if (speaker === undefined) {
      return;
    }
    submit(game, speaker, DEDUCTION_SPEAK, text);
  }
  assert.ok(ids.every((id) => game.getState(id).self.request?.type !== DEDUCTION_SPEAK));
}

/** JSON 往返后，以状态和回放记录验证逐操作复现。 */
function verifyReplay(Game, game, ids) {
  const dataset = JSON.parse(JSON.stringify(game.exportReplayDataset()));
  const replay = Game.createReplay(dataset);
  assert.equal(replay.getState().phase, "ready");
  let played = 0;
  while (replay.advanceReplay()) {
    played += 1;
  }
  assert.equal(played, dataset.actions.length);
  assert.equal(replay.isReplayFinished, true);
  assert.deepEqual(replay.exportReplayDataset(), dataset);
  for (const id of [null, ...ids]) {
    assert.deepEqual(replay.getState(id), { ...game.getState(id), isReplay: true });
  }
}

/** 让狼队投票并让先知响应，便于测试夜间后续技能。 */
function wolvesAndSeer(game, ids, victimId) {
  finishSpeech(game, ids);
  const wolves = roleIds(game, ids, WerewolfRole.Werewolf).filter((id) => game.getState(id).self.request !== null);
  for (const wolf of wolves) {
    submit(game, wolf, WerewolfDecisionType.WolfVote, victimId);
  }
  const [seer] = roleIds(game, ids, WerewolfRole.Seer);
  if (game.getState(seer).self.request !== null) {
    submit(game, seer, WerewolfDecisionType.Inspect, wolves[0]);
  }
}

/** 让队长提名一支合法大小的队伍。 */
function propose(game, ids, candidates = ids) {
  finishSpeech(game, ids);
  const { leaderId, teamSize } = game.getState();
  assert.equal(game.getState().phase, AvalonPhase.TeamProposal);
  const team = candidates.slice(0, teamSize);
  submit(game, leaderId, AvalonDecisionType.ProposeTeam, team);
  return team;
}

/** 通过队伍并按指定玩家投出的失败票结算任务。 */
function playQuest(game, ids, failures = []) {
  const team = propose(game, ids, [...failures, ...ids.filter((id) => !failures.includes(id))]);
  for (const id of ids) {
    submit(game, id, AvalonDecisionType.TeamVote, true);
  }
  for (const id of team) {
    submit(game, id, AvalonDecisionType.QuestVote, !failures.includes(id));
  }
  return game.getState().quests.at(-1);
}

test("狼人杀六至十二人的板型发齐身份，开局仅显示自己的牌", () => {
  const expectedWolves = [2, 2, 3, 3, 3, 4, 4];
  for (const [index, expected] of expectedWolves.entries()) {
    const { game, ids } = start(WerewolfGame, 6 + index);
    assert.equal(roleIds(game, ids, WerewolfRole.Werewolf).length, expected);
    assert.equal(roleIds(game, ids, WerewolfRole.Seer).length, 1);
    assert.equal(roleIds(game, ids, WerewolfRole.Witch).length, 1);
    assert.equal(roleIds(game, ids, WerewolfRole.Hunter).length, Number(ids.length >= 7));
    assert.equal(roleIds(game, ids, WerewolfRole.Guard).length, Number(ids.length >= 10));
    assert.ok(game.getState().players.every(({ role }) => role === null));
    assert.equal(game.getState().self, null);
  }
  assert.throws(() => new WerewolfGame({ playerIds: playerIds(5) }), RangeError);
  assert.throws(() => new WerewolfGame({ playerIds: playerIds(13) }), RangeError);
  assert.throws(() => new WerewolfGame({ playerIds: playerIds(6).fill("same") }), TypeError);
});

test("狼人夜谈、密封投票、查验和用药按角色可见，守卫与放逐加投正确结算", () => {
  const { game, ids } = start(WerewolfGame, 10);
  const [wolf, otherWolf] = roleIds(game, ids, WerewolfRole.Werewolf);
  const [seer] = roleIds(game, ids, WerewolfRole.Seer);
  const [witch] = roleIds(game, ids, WerewolfRole.Witch);
  const [hunter] = roleIds(game, ids, WerewolfRole.Hunter);
  const [guard] = roleIds(game, ids, WerewolfRole.Guard);
  const input = new WerewolfGameInput();
  const output = new WerewolfGameOutput();
  game.registerInput(input, wolf);
  game.registerOutput(output, wolf);
  const initialPublic = game.getState();
  assert.equal(input.getSpeechRequest().channel, DeductionSpeechChannel.Private);
  assert.throws(() => output.voteAsWolf(hunter));
  output.speak("狼人商量目标", input.getSpeechRequest().id);
  assert.deepEqual(game.getState(), initialPublic);
  assert.deepEqual(game.getState(seer).speechHistory, []);
  assert.equal(game.getObserverState().speechHistory[0].text, "狼人商量目标");
  assert.equal(game.getObserverState().observer.players.find(({ playerId }) => playerId === seer).role, WerewolfRole.Seer);
  assert.equal(game.getState(otherWolf).speechHistory[0].text, "狼人商量目标");
  output.getSpeechHistory()[0].text = "篡改";
  assert.equal(output.getSpeechHistory()[0].text, "狼人商量目标");

  wolvesAndSeer(game, ids, hunter);
  assert.deepEqual(game.getState(), initialPublic);
  assert.deepEqual(game.getState(seer).self.inspections, [{ round: 1, targetId: wolf, faction: WerewolfFaction.Wolves }]);
  assert.deepEqual(game.getState(wolf).self.inspections, []);
  const wolfActions = game.getState(wolf).self.actionHistory;
  assert.deepEqual(game.getState(otherWolf).self.actionHistory, wolfActions);
  assert.ok(wolfActions.length > 0 && wolfActions.every((action) => action.type === WerewolfDecisionType.WolfVote && action.targetId === hunter));
  assert.deepEqual(game.getState(seer).self.actionHistory, [{
    round: 1, playerId: seer, type: WerewolfDecisionType.Inspect, targetId: wolf, faction: WerewolfFaction.Wolves,
  }]);
  assert.deepEqual(game.getState(witch).self.actionHistory, []);
  assert.ok(game.getObserverState().observer.actionHistory.some(({ type, playerId }) => type === WerewolfDecisionType.Inspect && playerId === seer));
  submit(game, guard, WerewolfDecisionType.Guard, hunter);
  assert.equal(game.getState(witch).self.request.saveTargetId, hunter);
  submit(game, witch, WerewolfDecisionType.Witch, null);
  assert.equal(game.getState().phase, WerewolfPhase.DayDiscussion);
  assert.deepEqual(game.getState().eliminations, []);
  const [quietNight] = game.getState().nightResults;
  assert.deepEqual(quietNight, { type: "night_result", playerId: null, round: 1, deadIds: [] });
  for (const id of ids) assert.deepEqual(game.getState(id).self.actionHistory.at(-1), quietNight);
  assert.deepEqual(game.getObserverState().observer.actionHistory.at(-1), quietNight);
  finishSpeech(game, ids, "白天发言");

  const oldVote = game.getState(wolf).self.request;
  submit(game, wolf, WerewolfDecisionType.DayVote, otherWolf);
  assert.deepEqual(game.getState().dayVotes, []);
  assert.throws(() => game.submitDecision(wolf, { type: WerewolfDecisionType.DayVote, value: otherWolf }));
  submit(game, otherWolf, WerewolfDecisionType.DayVote, wolf);
  for (const id of ids.filter((id) => id !== wolf && id !== otherWolf)) {
    submit(game, id, WerewolfDecisionType.DayVote, null);
  }
  assert.deepEqual(game.getState().runoffCandidateIds, [wolf, otherWolf]);
  assert.equal(game.getState(wolf).self.request.topic, WerewolfSpeechTopic.Runoff);
  finishSpeech(game, ids);
  assert.throws(() => game.submitDecision(wolf, { type: WerewolfDecisionType.DayVote, value: null }, oldVote.id));
  assert.throws(() => game.submitDecision(otherWolf, { type: WerewolfDecisionType.DayVote, value: guard }), RangeError);
  for (const id of ids) {
    submit(game, id, WerewolfDecisionType.DayVote, id === wolf ? null : wolf);
  }
  assert.equal(game.getState().dayVotes[1].exiledId, wolf);
  assert.equal(game.getState().round, 2);
  wolvesAndSeer(game, ids, hunter);
  assert.ok(game.getState(otherWolf).self.actionHistory.some((action) => action.type === WerewolfDecisionType.WolfVote && action.round === 2));
  assert.ok(game.getState(wolf).self.actionHistory.every((action) => action.round === 1));
  assert.throws(() => game.submitDecision(guard, { type: WerewolfDecisionType.Guard, value: hunter }), RangeError);
  submit(game, guard, WerewolfDecisionType.Guard, null);
  submit(game, witch, WerewolfDecisionType.Witch, { potion: WerewolfPotion.Save });
  assert.equal(game.getState(witch).self.potions.antidote, false);
  assert.deepEqual(game.getState().eliminations, [{ playerId: wolf, round: 1, source: WerewolfElimination.Exile }]);
  assert.ok(game.getState().speechHistory.every(({ channel }) => channel === DeductionSpeechChannel.Public));
  verifyReplay(WerewolfGame, game, ids);
});

test("猎人先于终局开枪，中毒时无法触发技能", () => {
  const shot = start(WerewolfGame, 7);
  const [firstWolf, secondWolf] = roleIds(shot.game, shot.ids, WerewolfRole.Werewolf);
  const [witch] = roleIds(shot.game, shot.ids, WerewolfRole.Witch);
  const [hunter] = roleIds(shot.game, shot.ids, WerewolfRole.Hunter);
  wolvesAndSeer(shot.game, shot.ids, hunter);
  submit(shot.game, witch, WerewolfDecisionType.Witch, { potion: WerewolfPotion.Poison, targetId: firstWolf });
  assert.equal(shot.game.getState().phase, WerewolfPhase.Hunter);
  assert.equal(shot.game.getState().winner, null);
  assert.deepEqual(shot.game.getState().nightResults, []);
  submit(shot.game, hunter, WerewolfDecisionType.Hunt, secondWolf);
  assert.equal(shot.game.getState().winner, WerewolfFaction.Village);
  assert.deepEqual(shot.game.getState().nightResults[0].deadIds, [firstWolf, hunter, secondWolf]);
  verifyReplay(WerewolfGame, shot.game, shot.ids);

  const poisoned = start(WerewolfGame, 7);
  wolvesAndSeer(poisoned.game, poisoned.ids, null);
  submit(poisoned.game, witch, WerewolfDecisionType.Witch, { potion: WerewolfPotion.Poison, targetId: hunter });
  assert.equal(poisoned.game.getState().phase, WerewolfPhase.DayDiscussion);
  assert.equal(poisoned.game.getState(hunter).self.request, null);
});

test("狼人存活数追平好人时结束对局", () => {
  const { game, ids } = start(WerewolfGame, 6);
  const [witch] = roleIds(game, ids, WerewolfRole.Witch);
  const [firstVillager, secondVillager] = roleIds(game, ids, WerewolfRole.Villager);
  wolvesAndSeer(game, ids, firstVillager);
  submit(game, witch, WerewolfDecisionType.Witch, null);
  finishSpeech(game, ids);
  assert.throws(() => game.submitDecision(firstVillager, { type: WerewolfDecisionType.DayVote, value: secondVillager }));
  for (const id of ids.filter((id) => id !== firstVillager)) {
    submit(game, id, WerewolfDecisionType.DayVote, id === secondVillager ? null : secondVillager);
  }
  assert.equal(game.getState().winner, WerewolfFaction.Wolves);
  assert.ok(game.getState().players.every(({ role }) => role !== null));
});

test("阿瓦隆按人数分阵营，梅林、派西维尔及邪恶玩家只收到各自的线索", () => {
  const evilCounts = [2, 2, 3, 3, 3, 4];
  for (const [index, count] of evilCounts.entries()) {
    const { game, ids } = start(AvalonGame, 5 + index);
    assert.equal(ids.filter((id) => game.getState(id).self.faction === AvalonFaction.Evil).length, count);
    assert.equal(game.getState().leaderId, ids.at(-1));
    assert.equal(game.getState().speakingPlayerId, ids.at(-1));
    assert.ok(game.getState().players.every(({ role }) => role === null));
  }
  assert.throws(() => new AvalonGame({ playerIds: playerIds(4) }), RangeError);
  assert.throws(() => new AvalonGame({ playerIds: playerIds(11) }), RangeError);
  assert.throws(() => new AvalonGame({ optionalRoles: [AvalonRole.Oberon, AvalonRole.Mordred] }), RangeError);
  const { game, ids } = start(AvalonGame, 10, {
    optionalRoles: [AvalonRole.Percival, AvalonRole.Morgana, AvalonRole.Mordred, AvalonRole.Oberon],
  });
  const [merlin, percival, assassin, morgana, mordred, oberon] = [
    AvalonRole.Merlin, AvalonRole.Percival, AvalonRole.Assassin, AvalonRole.Morgana, AvalonRole.Mordred, AvalonRole.Oberon,
  ].map((role) => roleIds(game, ids, role)[0]);
  assert.deepEqual(new Set(game.getState(merlin).self.knownEvilIds), new Set([assassin, morgana, oberon]));
  assert.deepEqual(new Set(game.getState(assassin).self.knownEvilIds), new Set([morgana, mordred]));
  assert.deepEqual(new Set(game.getState(percival).self.merlinCandidateIds), new Set([merlin, morgana]));
  assert.deepEqual(game.getState(oberon).self.knownEvilIds, []);
  verifyReplay(AvalonGame, game, ids);
});

test("组队票收齐才公开，平票视为否决，第五次连续否决时邪恶获胜", () => {
  const { game, ids } = start(AvalonGame, 6);
  const output = new AvalonGameOutput();
  const handle = game.registerOutput(output, ids.at(-1));
  assert.throws(() => output.proposeTeam(ids.slice(0, 2)));
  finishSpeech(game, ids);
  assert.throws(() => output.proposeTeam([ids[0], ids[0]]), RangeError);
  output.proposeTeam(ids.slice(0, 2));
  handle.cancel();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (attempt > 0) {
      propose(game, ids);
    }
    assert.equal(game.getState().leaderId, ids[(attempt + ids.length - 1) % ids.length]);
    const beforeVote = game.getState();
    for (const [index, id] of ids.entries()) {
      submit(game, id, AvalonDecisionType.TeamVote, index < ids.length / 2);
      if (index < ids.length - 1) {
        assert.deepEqual(game.getState(), beforeVote);
      }
    }
    assert.equal(game.getState().teamVotes.at(-1).approved, false);
    assert.equal(game.getState().teamVotes.at(-1).votes.length, ids.length);
  }
  assert.equal(game.getState().winner, AvalonFaction.Evil);
  verifyReplay(AvalonGame, game, ids);
});

test("阿瓦隆第四轮任务在七人板要求两张失败票，好人只能出成功且任务票匿名", () => {
  for (const fourthFailCount of [1, 2]) {
    const { game, ids } = start(AvalonGame, 7);
    const evil = ids.filter((id) => game.getState(id).self.faction === AvalonFaction.Evil);
    const team = propose(game, ids, [evil[0], ids[0]]);
    for (const id of ids) {
      submit(game, id, AvalonDecisionType.TeamVote, true);
    }
    assert.throws(() => game.submitDecision(team[1], { type: AvalonDecisionType.QuestVote, value: false }), RangeError);
    submit(game, team[0], AvalonDecisionType.QuestVote, false);
    assert.deepEqual(game.getState().quests, []);
    assert.equal(game.getState(team[0]).self.actionHistory.at(-1).value, false);
    assert.ok(game.getState(team[1]).self.actionHistory.every(({ type }) => type !== AvalonDecisionType.QuestVote));
    assert.equal(game.getObserverState().observer.actionHistory.at(-1).value, false);
    submit(game, team[1], AvalonDecisionType.QuestVote, true);
    assert.ok(game.getState(team[1]).self.actionHistory.every(({ playerId }) => playerId === team[1]));
    assert.equal(game.getState().quests[0].success, false);
    assert.equal(playQuest(game, ids).success, true);
    assert.equal(playQuest(game, ids, evil.slice(0, 1)).success, false);
    const fourth = playQuest(game, ids, evil.slice(0, fourthFailCount));
    assert.deepEqual(Object.keys(fourth).sort(), ["failCount", "failsRequired", "questNumber", "success", "teamIds"]);
    assert.equal(fourth.questNumber, 4);
    assert.equal(fourth.failsRequired, 2);
    assert.equal(fourth.failCount, fourthFailCount);
    assert.equal(fourth.success, fourthFailCount === 1);
    assert.equal(game.getState().winner, fourthFailCount === 2 ? AvalonFaction.Evil : null);
  }
});

test("三次任务成功后邪恶私聊，刺客命中或失手分别决定两种胜负", () => {
  for (const hit of [true, false]) {
    const { game, ids } = start(AvalonGame, 5);
    for (let quest = 0; quest < 3; quest += 1) {
      assert.equal(playQuest(game, ids).success, true);
    }
    const [assassin] = roleIds(game, ids, AvalonRole.Assassin);
    const [merlin] = roleIds(game, ids, AvalonRole.Merlin);
    const [servant] = roleIds(game, ids, AvalonRole.LoyalServant);
    assert.equal(game.getState().phase, AvalonPhase.Assassination);
    assert.equal(game.getState().winner, null);
    assert.equal(game.getState().speakingPlayerId, null);
    const publicState = game.getState();
    finishSpeech(game, ids, "讨论梅林候选");
    assert.deepEqual(game.getState(), publicState);
    assert.ok(game.getState(assassin).speechHistory.some(({ channel }) => channel === DeductionSpeechChannel.Private));
    assert.ok(game.getState(merlin).speechHistory.every(({ channel }) => channel === DeductionSpeechChannel.Public));
    assert.throws(() => game.submitDecision(servant, { type: AvalonDecisionType.Assassinate, value: merlin }));
    submit(game, assassin, AvalonDecisionType.Assassinate, hit ? merlin : servant);
    assert.equal(game.getState().assassination.hit, hit);
    assert.equal(game.getState().winner, hit ? AvalonFaction.Evil : AvalonFaction.Good);
    verifyReplay(AvalonGame, game, ids);
  }
});

test("Bot 容器继承 Input 并通过已注册 Output 发言，重叠或过期决策不会提交", async () => {
  const { game } = start(AvalonGame, 5);
  const leader = game.getState().leaderId;
  let resolveSpeech;
  const client = new AvalonGameBotContainer({
    decide: () => assert.fail("发言使用 speak 回调"),
    speak: (state, prompt) => {
      assert.equal(state.self.playerId, leader);
      assert.equal(prompt.type, DEDUCTION_SPEAK);
      return new Promise((resolve) => { resolveSpeech = resolve; });
    },
  });
  assert.ok(client instanceof AvalonGameInput);
  assert.ok(client.output instanceof AvalonGameOutput);
  client.registerToGame(game, leader);
  const pending = client.takeTurn();
  assert.equal(await client.takeTurn(), false);
  client.output.speak("切换为手动发言");
  resolveSpeech("已过期的发言");
  assert.equal(await pending, false);
  assert.deepEqual(game.getState().speechHistory.map(({ text }) => text), ["切换为手动发言"]);
  client.unregister();
  assert.equal(client.isRegistered, false);
  assert.equal(client.output.isRegistered, false);

  const nextSpeaker = game.getState().speakingPlayerId;
  const speaker = new AvalonGameBotContainer({ decide: () => ({ type: DEDUCTION_SPEAK, value: "Bot 完成发言" }) });
  speaker.registerToGame(game, nextSpeaker);
  assert.equal(await speaker.takeTurn(), true);
  assert.equal(await speaker.takeTurn(), false);
  assert.equal(speaker.output.getSpeechHistory().at(-1).text, "Bot 完成发言");

  const replay = AvalonGame.createReplay(game.exportReplayDataset());
  assert.throws(() => client.registerToGame(replay, leader));
  assert.equal(client.isRegistered, false);
});
