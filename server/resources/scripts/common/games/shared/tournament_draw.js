export const PARTNER_LABELS = Object.freeze({
  fixed: '整届固定 · 团队积分', preset: '预设搭档 · 个人积分',
  game: '每场随机 · 个人积分', round: '每轮固定 · 个人积分',
});

/** 新签表显式存档。旧赛程继续使用原有配对及轮空顺序。 */
export const usesDraw = s => Boolean(s?.drawRules || s?.upperDivisor !== undefined || s?.opponentDivisor !== undefined);
export const powerOfTwo = n => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
export const upperCount = (s, n) => s.system === 'double' && [2, 3].includes(s.upperDivisor)
  && n % s.upperDivisor === 0 ? n / s.upperDivisor : n;

/** 签位以完整队伍为单位，另校验按个人计分时的人数。 */
export function drawError(s, teams, index, individual) {
  const size = s.teamSize;
  if (s.system === 'single') {
    if (!powerOfTwo(teams) || individual && !powerOfTwo(teams * size)) return '单败参赛签位数必须是 2 的整数次方。';
    if (s.advance && !powerOfTwo(individual ? s.advance : s.advance / size)) return '单败晋级人数或队伍数必须是 2 的整数次方。';
  }
  if (s.system === 'groups' && teams % s.groups) return '小组赛须能等分，各组队伍数应相同。';
  if (s.system === 'swiss' && !s.melee && teams % 2) return '双队瑞士轮首轮须有偶数支队伍。';
  if (s.upperDivisor !== undefined && (!index || s.system !== 'double' || ![2, 3].includes(s.upperDivisor)
    || teams % s.upperDivisor)) return '按名次分胜败组仅适用于后续双败，队伍数须能被所选分母整除。';
  if (s.opponentDivisor !== undefined && (!index || s.system !== 'single' || s.melee
    || ![2, 4, 8].includes(s.opponentDivisor) || teams % s.opponentDivisor)) {
    return '首轮分档仅适用于后续两队单败，队伍数须能被所选分母整除。';
  }
  const divisor = s.upperDivisor ?? s.opponentDivisor ?? (s.swissSeed ? 2 : undefined);
  if (divisor && s.partners) {
    const edge = teams * size / divisor;
    const band = i => i < edge ? 0 : s.opponentDivisor && i >= teams * size - edge ? 2 : 1;
    for (let i = 0; i < s.partners.length; i += size) {
      if (s.partners.slice(i, i + size).some(p => band(p) !== band(s.partners[i]))) return '预设队友不能跨越上阶段排名划分的抽签档位。';
    }
  }
  return null;
}

/** 同一阶段、轮次、抽签用途使用独立种子，不受小局提前结束影响。 */
export function drawSeed(seed, round, salt = 0) {
  let x = (seed ^ Math.imul(round, 0x9e3779b1) ^ Math.imul(salt, 0x85ebca6b)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
  x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
  return (x ^ (x >>> 16)) >>> 0;
}

export function shuffled(ids, seed) {
  return ids.slice().sort((a, b) => drawSeed(seed, a) - drawSeed(seed, b));
}

/** 先抽首尾两档，剩余签位内部自由抽签。两队出场顺序也由签决定。 */
export function seededPairs(bands, seed) {
  const [top, middle, bottom] = bands.map((pool, i) => shuffled(pool, drawSeed(seed, i + 1)));
  const pairs = top.map((id, i) => drawSeed(seed, i, 4) % 2 ? [id, bottom[i]] : [bottom[i], id]);
  for (let i = 0; i < middle.length; i += 2) pairs.push(middle.slice(i, i + 2));
  return shuffled(pairs.map((_, i) => i), drawSeed(seed, 5)).flatMap(i => pairs[i]);
}
