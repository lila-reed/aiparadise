import { z } from 'zod';
import { MAX_MATCH_SEED } from '../../../resources/scripts/common/match_protocol.js';

const MIN_SIMULATION_DIMENSION = 7;
const MAX_SIMULATION_DIMENSION = 50;
const MAX_SIMULATION_TURNS = 1_000;
const MIN_BENCHMARK_SEEDS = 2;
const MAX_BENCHMARK_SEEDS = 10;

/** Snake01 的固定测试环境。 */
const SNAKE_SIMULATION_SCHEMA = z.strictObject({
  width: z.int().min(MIN_SIMULATION_DIMENSION).max(MAX_SIMULATION_DIMENSION),
  height: z.int().min(MIN_SIMULATION_DIMENSION).max(MAX_SIMULATION_DIMENSION),
  minimumBeansPerGeneration: z.int().nonnegative(),
  maximumBeansPerGeneration: z.int().nonnegative(),
  beanGenerationIntervalTurns: z.int().nonnegative(),
  beanGenerationMaxLimit: z.int().positive(),
  maximumHealth: z.int().positive(),
  beanHealthRestore: z.int().nonnegative(),
  healthCostPerTurn: z.int().positive(),
  maxTurns: z.int().positive().max(MAX_SIMULATION_TURNS),
  turnTimeoutMs: z.int().positive(),
  loadTimeoutMs: z.int().positive(),
  workerTimeoutMs: z.int().positive(),
  /** 工作进程和 QuickJS 的资源限额。 */
  workerHeapLimitMb: z.int().positive(),
  workerYoungGenerationLimitMb: z.int().positive(),
  sandboxMemoryLimitBytes: z.int().positive(),
  sandboxStackLimitBytes: z.int().positive(),
  benchmarkSeeds: z.array(z.int().nonnegative().max(MAX_MATCH_SEED)).min(MIN_BENCHMARK_SEEDS).max(MAX_BENCHMARK_SEEDS),
});

/** 已校验的 Snake01 测试设置。 */
export type SnakeSimulation = z.infer<typeof SNAKE_SIMULATION_SCHEMA>;

/** 校验传给 Snake01 执行器的游戏专属配置。 */
export function readSnakeSimulation(input: unknown): SnakeSimulation {
  return SNAKE_SIMULATION_SCHEMA.parse(input);
}
