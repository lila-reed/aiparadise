/** 超时规则使用已编译的地图和 MOD 单价，所有队员按队伍合计。 */
export const RA2_TIMEOUT_RULES = Object.freeze(['draw', 'remaining', 'destroyed']);

/** 仅统计有归属且规则中有价格的实体，包含建筑与移动单位。 */
export function ra2RemainingValues(rows, units, players) {
  const values = players.map(() => 0);
  const indexes = new Map(players.map((player, index) => [player, index]));
  for (const row of rows) {
    const index = indexes.get(row.owner), cost = units[row.type]?.cost;
    if (index !== undefined && Number.isFinite(cost) && cost > 0) values[index] += cost;
  }
  return values;
}

/** 录像事件的来源是实体编号。保留已销毁实体的归属以处理延迟命中。 */
export function ra2DestructionTracker(rows, units, players, teams) {
  const owners = new Map(rows.map(row => [row.id, row.owner]));
  const indexes = new Map(players.map((player, index) => [player, index]));
  const values = players.map(() => 0);
  function event(type, data) {
    if (type === 'unit:spawned' || type === 'building:captured' || type === 'control:acquired' || type === 'control:released') {
      if (typeof data.entity === 'number' && typeof data.owner === 'number') owners.set(data.entity, data.owner);
    } else if (type === 'unit:destroyed') {
      const attacker = indexes.get(owners.get(data.source)), victim = indexes.get(data.owner);
      const cost = units[data.unit]?.cost;
      if (attacker !== undefined && victim !== undefined && teams[attacker] !== teams[victim]
        && Number.isFinite(cost) && cost > 0) values[attacker] += cost;
    }
  }
  return { event, values };
}

/** 同分共享名次，下一名按参赛队伍数顺延。平局不产生唯一胜者。 */
export function ra2TimeoutPlacings(teams, values) {
  const totals = new Map();
  teams.forEach((team, index) => totals.set(team, (totals.get(team) ?? 0) + values[index]));
  const ranks = teams.map(team => 1 + [...totals.values()].filter(value => value > totals.get(team)).length);
  const leaders = [...totals.keys()].filter(team => totals.get(team) === Math.max(...totals.values()));
  return { ranks, winnerTeam: leaders.length === 1 ? leaders[0] : null };
}
