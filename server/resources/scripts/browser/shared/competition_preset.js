/** 八人三阶段模板。只共享赛制和编程预算，各引擎独立确定地图、容量和超时判定。 */
export function threeStages() {
  const budget = (minutes, training, opponents = true) =>
    ({ minutes, training, matchesPerTest: 4, opponents, knowledge: 128, reviews: 128 });
  const common = { drawRules: true, roundRules: true, balancedMaps: true, groups: 2, advance: 0, teamSize: 1, melee: false };
  return [
    { ...common, name: '混战排名积分赛', system: 'ranking', rounds: 4, gamesPerRound: 3, teamSize: 2, melee: true,
      placementPoints: [5, 3, 1, 0], partnerMode: 'game', opening: budget(30, 32, false), intermission: { ...budget(20, 32), every: 2 } },
    { ...common, name: '瑞士轮赛', system: 'swiss', swissSeed: true, swissWinsRequired: 2, swissBestOf: { '1-1': 3 },
      rounds: 2, advance: 4, opening: budget(20, 32), intermission: { ...budget(15, 24), every: 1 } },
    { ...common, name: '双败淘汰赛', system: 'double', fixedBracket: true, rounds: 1,
      opening: budget(15, 16), intermission: { ...budget(10, 8), every: 1 } },
  ];
}
