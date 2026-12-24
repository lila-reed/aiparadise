import assert from 'node:assert/strict';
import test from 'node:test';
import { AvalonGame, AvalonDecisionType, AvalonRole } from '../../resources/scripts/common/games/deduction/avalon/index.js';
import { WerewolfGame } from '../../resources/scripts/common/games/deduction/werewolf/index.js';
import { findDeductionTurn } from '../../resources/scripts/common/games/deduction/deduction_turn.js';
import { deductionPlayerIds } from '../../resources/scripts/common/games/deduction/deduction_online_protocol.js';
import { buildDeductionPrompt, fallbackDeductionDecision, parseDeductionDecision } from '../game/deduction/deduction_prompt.js';

const identity = { name: '小岚', bio: '喜欢推理', persona: '谨慎发言' };
const ids = Array.from({ length: 6 }, (_, index) => `player-${index + 1}`);

test('狼人杀提示只序列化当前座位视角，资料只含本局其他玩家', () => {
  const game = new WerewolfGame({ playerIds: ids, random: () => 0 });
  game.start();
  const wolf = ids.find(id => game.getState(id).self?.role === 'werewolf')!;
  const profiles = ids.map(playerId => ({ playerId, nickname: playerId, gender: '未知', role: 'ordinary_user', bio: '' }));
  const result = buildDeductionPrompt(game.getState(wolf), identity, profiles);
  const prompt = JSON.parse(result.prompt);
  assert.equal(prompt.state.self.playerId, wolf);
  assert.ok(prompt.playerProfiles.every((profile: { playerId: string }) => profile.playerId !== wolf));
  assert.match(result.instructions, /私有线索/);
  assert.ok(fallbackDeductionDecision(game.getState(wolf)).type);
});

test('狼人杀发言严格对应当前请求且备用操作可执行', () => {
  const game = new WerewolfGame({ playerIds: ids, random: () => 0 });
  game.start();
  const speaker = ids.find(id => game.getState(id).self?.request?.type === 'speak')!;
  const view = game.getState(speaker);
  const request = view.self!.request!;
  assert.equal(request.type, 'speak');
  assert.deepEqual(parseDeductionDecision(view, JSON.stringify({ value: '基于目前信息，我还在观察。' })),
    { type: request.type, value: '基于目前信息，我还在观察。' });
  assert.throws(() => parseDeductionDecision(view, JSON.stringify({ value: '' })), /不符/);
  assert.throws(() => parseDeductionDecision(view, JSON.stringify({ type: 'vote', value: ids[0] })), /不符/);
  assert.deepEqual(fallbackDeductionDecision(view), { type: request.type, value: null });
  assert.throws(() => buildDeductionPrompt(Object.assign(view, { observer: game.getObserverState().observer }), identity), /不符/);
});

test('阿瓦隆提案人数和善方任务票遵循裁判视角', () => {
  const players = ids.slice(0, 5);
  const game = new AvalonGame({ playerIds: players, optionalRoles: [AvalonRole.Percival], random: () => 0 });
  game.start();
  const leader = game.getState().leaderId!;
  assert.match(buildDeductionPrompt(game.getState(leader), identity).instructions, /阿瓦隆/);
  for (let i = 0; i < 5; i++) {
    const speaker = players.find(id => game.getState(id).self?.request?.type === 'speak');
    if (!speaker) break;
    game.submitDecision(speaker, { type: 'speak', value: '结合任务历史说明判断。' });
  }
  const proposalView = game.getState(leader);
  if (proposalView.self?.request?.type === AvalonDecisionType.ProposeTeam) {
    const proposal = proposalView.self.request;
    assert.equal((fallbackDeductionDecision(proposalView).value as string[]).length, proposal.teamSize);
    assert.throws(() => parseDeductionDecision(proposalView, JSON.stringify({ value: proposal.targetIds.slice(0, 1) })), /不符/);
  }
});

test('两款玩法各人数均能连续代行到终局，模型的每种操作经校验后可交给裁判', () => {
  const requests = new Set<string>();
  for (const mode of ['werewolf', 'avalon']) {
    const wolf = mode === 'werewolf';
    for (let count = wolf ? 6 : 5; count <= (wolf ? 12 : 10); count++) {
      const playerIds = deductionPlayerIds(count);
      const options = { playerIds, random: () => 0.4 };
      const game = wolf ? new WerewolfGame(options) : new AvalonGame(options);
      game.start();
      for (let step = 0; !game.getState().winner; step++) {
        assert.ok(step < 400, '模型失效后对局应当能结束');
        const turn = findDeductionTurn(mode, game.getState().phase, playerIds, id => game.getState(id).self?.request ?? null);
        assert.ok(turn);
        const view = game.getState(turn.playerId);
        const request = view.self!.request!;
        requests.add(request.type);
        const decision = fallbackDeductionDecision(view);
        const parse = (value: unknown) => parseDeductionDecision(view, JSON.stringify({ value }));
        if (request.type === 'speak') {
          assert.equal(parse('我还想再听听。').type, request.type);
        } else {
          assert.deepEqual(parse(decision.value), decision);
          assert.throws(() => parse('player-99'), /不符/);
        }
        if (request.type === 'witch') {
          if (request.saveTargetId) assert.equal(parse({ potion: 'save' }).type, request.type);
          else assert.throws(() => parse({ potion: 'save' }), /不符/);
          assert.equal(parse({ potion: 'poison', targetId: request.poisonTargetIds[0] }).type, request.type);
          assert.throws(() => parse({ potion: 'poison', targetId: turn.playerId }), /不符/);
        }
        if (request.type === 'quest_vote' && !request.choices.includes(false)) assert.throws(() => parse(false), /不符/);
        // 十人局固定全投成功，确保覆盖邪恶讨论及刺杀。
        const action = count === 10 && request.type === 'quest_vote' ? parse(true) : decision;
        game.submitDecision(turn.playerId, action, request.id);
      }
    }
  }
  assert.deepEqual([...requests].sort(), ['assassinate', 'day_vote', 'guard', 'hunt', 'inspect', 'propose_team',
    'quest_vote', 'speak', 'team_vote', 'witch', 'wolf_vote']);
});
