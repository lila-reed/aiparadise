import { z } from 'zod';
import { DEFAULT_TRAINING_CONCURRENCY, MAX_TRAINING_CONCURRENCY } from '../../../resources/scripts/common/games/shared/competition_execution.js';

export const PLAYBACK = z.enum(['simulate', 'live']);
export type Playback = z.infer<typeof PLAYBACK>;
export const EXECUTION_RULES = {
  trainingConcurrency: z.int().min(1).max(MAX_TRAINING_CONCURRENCY).optional(),
  playback: PLAYBACK.optional(),
};
export const EXECUTION_FIELDS = { ...EXECUTION_RULES, autoPlay: z.boolean().optional() };
export type ExecutionSettings = { trainingConcurrency?: number; playback?: Playback; autoPlay?: boolean };
export type TrainingQueue = <T>(signal: AbortSignal, task: () => Promise<T>) => Promise<T>;

/** 同届所有选手共用先进先出的训练名额。排队期间不启动 Worker，中止时移除等待者。 */
export function trainingQueue(limit = DEFAULT_TRAINING_CONCURRENCY): TrainingQueue {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_TRAINING_CONCURRENCY) throw new RangeError('训练并发数无效');
  const waiting = new Set<() => void>();
  let active = 0;

  function acquire(signal: AbortSignal) {
    signal.throwIfAborted();
    if (active < limit) {
      active++;
      return;
    }
    return new Promise<void>((resolve, reject) => {
      const cancel = () => {
        waiting.delete(grant);
        reject(signal.reason);
      };
      const grant = () => {
        waiting.delete(grant);
        signal.removeEventListener('abort', cancel);
        resolve();
      };
      waiting.add(grant);
      signal.addEventListener('abort', cancel, { once: true });
    });
  }

  return async (signal, task) => {
    await acquire(signal);
    try {
      signal.throwIfAborted();
      return await task();
    } finally {
      const next = waiting.values().next().value;
      if (next) next();
      else active--;
    }
  };
}
