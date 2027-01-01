import { RA2_MAX_SEATS } from './ra2_protocol.js';
import { placementError as sharedPlacementError } from '../shared/tournament_melee.js';

/** 红警混战名次积分的最大允许值。 */
export { MAX_PLACEMENT_POINTS, placementScale, teamPlacements, addTeamResult } from '../shared/tournament_melee.js';

/** 保持红警旧赛制的席位上限。 */
export function placementError(points, count) {
  return sharedPlacementError(points, count, RA2_MAX_SEATS);
}
