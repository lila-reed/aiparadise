/** 可编辑的 Snake01 对局规则。 */
export interface SnakeRules {
  /** 棋盘宽度，包含墙体。 */
  width: number;
  /** 棋盘高度，包含墙体。 */
  height: number;
  /** 单批最少生成豆子数。 */
  minimumBeansPerGeneration: number;
  /** 单批最多生成豆子数。 */
  maximumBeansPerGeneration: number;
  /** 定时生成豆子的回合间隔。 */
  beanGenerationIntervalTurns: number;
  /** 棋盘同时存在的豆子上限。 */
  beanGenerationMaxLimit: number;
  /** 初始和最大生命值。 */
  maximumHealth: number;
  /** 吃到一颗豆子回复的生命值。 */
  beanHealthRestore: number;
  /** 每回合消耗的生命值。 */
  healthCostPerTurn: number;
}

/** 共用的规则表单定义。 */
export const SNAKE_RULE_FIELDS: readonly Readonly<{
  key: keyof SnakeRules;
  id: string;
  label: string;
  min: number;
  max: number;
  initial: number;
}>[];

/** 返回首个规则错误及对应表单字段。 */
export function findSnakeRuleError(rules: SnakeRules, playerCount?: number): { key: keyof SnakeRules; message: string } | null;
