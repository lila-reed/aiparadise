import { RA2_MAX_SEATS } from './ra2_protocol.js';
import {
  stagedError as sharedStagedError, stagedGameCount as sharedStagedGameCount,
  stagedSchedule as sharedStagedSchedule, stagedStandings as sharedStagedStandings,
} from '../shared/tournament_stages.js';

/** 红警项目使用的阶段名称和席位容量计算。 */
export { STAGE_SYSTEMS, stageCapacity } from '../shared/tournament_stages.js';

/** 红警赛程保留原有八席限制和调用签名。 */
export function stagedError(stages, count) {
  return sharedStagedError(stages, count, RA2_MAX_SEATS, true);
}
export function stagedGameCount(stages, count) {
  return sharedStagedGameCount(stages, count, RA2_MAX_SEATS, true);
}
export function stagedSchedule(stages, count, seed, results) {
  return sharedStagedSchedule(stages, count, seed, results, RA2_MAX_SEATS, true);
}
export function stagedStandings(stages, count, seed, results) {
  return sharedStagedStandings(stages, count, seed, results, RA2_MAX_SEATS, true);
}
