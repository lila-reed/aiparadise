import test from 'node:test';
import assert from 'node:assert/strict';
import { stagedRound, stagedSchedule } from '../../resources/scripts/common/games/shared/tournament_stages.js';
import { localPairing, redPairing, ReviewPace, stagedPairing } from '../features/agent_lab/competition_briefing.js';
import { ra2RulesFor } from '../features/agent_lab/ra2_configuration.js';
import { ra2Schedule } from '../../resources/scripts/common/games/ra2/ra2_tournament.js';

const roster = Array.from({ length: 8 }, (_, i) => ({ name: '选手' + i }));
const base = { roundRules: true, drawRules: true, name: '比赛', maps: ['depot'], mods: [], melee: false,
  teamSize: 2, rounds: 1, groups: 1, advance: 0, partnerMode: 'game' };
const seed = 74291;

test('编程前只公布本人的下一桌，签表与每轮真实调度一致', () => {
  for (const phase of [
    { ...base, system: 'league', rounds: 2 }, { ...base, system: 'groups', groups: 2, rounds: 2 },
    { ...base, system: 'ranking', melee: true, sampleTeams: 3, gamesPerRound: 4, rounds: 2 },
    { ...base, system: 'swiss', rounds: 3, swissWinsRequired: 2, advance: 4 },
    { ...base, system: 'single', bestOf: 1 }, { ...base, system: 'double', bestOf: 1 },
  ]) {
    const settled: object[] = [];
    let round = 0;
    const messages = new Map<number, string>();
    for (;;) {
      const f = stagedSchedule([phase], 8, seed, settled as never, 8, true);
      if (!f) break;
      if (f.round !== round) {
        round = f.round;
        assert.ok(stagedRound([phase], 8, seed, settled, 8).every(g => g.round === round));
        roster.forEach((_, i) => messages.set(i, stagedPairing([phase], roster, i, seed, settled, 8)));
      }
      for (const p of f.players) {
        const msg = messages.get(p);
        if (!msg) continue;
        const ownTeam = f.teams[f.players.indexOf(p)];
        const allies = msg.split('队友：')[1]?.split('。')[0];
        const rivals = msg.split('对手按队列出：')[1]?.split('。')[0];
        assert.ok(allies && rivals, phase.system + msg);
        assert.ok(!msg.includes(String(seed)));
        roster.forEach(({ name }, i) => {
          const seat = f.players.indexOf(i);
          assert.equal(allies.includes(name), seat >= 0 && p !== i && f.teams[seat] === ownTeam);
          assert.equal(rivals.includes(name), seat >= 0 && f.teams[seat] !== ownTeam);
        });
        messages.delete(p);
      }
      settled.push({ ...f, winnerTeam: 1, ranks: f.teams, scores: f.teams.map(() => 0) });
    }
  }
});

test('红警单场及联赛按报名抽签复现，坦克补位明确标注系统队友', () => {
  for (const series of ['single', 'league']) {
    const rules = ra2RulesFor({ series, format: 'team2', rounds: 1, maps: ['a', 'b'] }, 4, true);
    const first = ra2Schedule(rules, 4, seed, [])!;
    const message = redPairing(rules, roster.slice(0, 4), 0, seed, []);
    assert.ok(message.includes('地图 ' + first.map));
    assert.match(message, /队友：P2 .*对手按队列出：.*选手[23].*选手[23]/);
  }
  assert.match(localPairing({ format: 'team', arena: 'depot', rounds: 1 }, roster.slice(0, 3), 1), /队友：系统 Bot/);
});

test('宽松额度下复盘后留时间改稿，同稿连续读三次后暂停，最后两成时间收尾', () => {
  const pace = new ReviewPace(1200);
  for (let i = 0; i < 3; i++) {
    assert.equal(pace.available(900000), true);
    pace.read();
  }
  assert.equal(pace.available(900000), false);
  pace.changed();
  assert.equal(pace.available(300000), true);
  assert.equal(pace.available(240000), false);
});

test('固定签表向选手说明系列赛路线，改稿仍使用相同签位且不泄露随机种子', () => {
  const stage = { ...base, system: 'single', fixedBracket: true, teamSize: 1, bestOf: 1 };
  const played: object[] = [];
  const before = stagedPairing([stage], roster, 0, seed, played, 8);
  assert.match(before, /G5 G1胜者 对 G2胜者/);
  assert.doesNotMatch(before, /后续抽签未公布|74291/);
  for (let i = 0; i < 4; i++) {
    const f = stagedSchedule([stage], 8, seed, played as never, 8, true)!;
    played.push({ ...f, winnerTeam: 1, scores: [1, 0], ranks: [1, 2] });
  }
  const after = stagedPairing([stage], roster, 0, seed, played, 8);
  assert.equal(after.split('首轮签位')[1], before.split('首轮签位')[1]);
});
