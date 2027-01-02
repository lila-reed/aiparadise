import { trainingQueue } from './competition_execution.js';
import type { Ra2Service } from './ra2_simulation.js';

/** 红警批量训练可以并行，每一局单独领取名额直至完成录像校验。 */
export function trainingService(service: Ra2Service, limit?: number): Ra2Service {
  const enqueue = trainingQueue(limit);
  return {
    availability: signal => service.availability(signal),
    play: (...args) => enqueue(args[5], () => service.play(...args)),
  };
}
