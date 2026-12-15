export const AGENT_RUNTIME: Readonly<{ [Backend in 'mastra' | 'codex']: Backend }>;
export const AGENT_RUN_STATUS: Readonly<{ [Status in 'queued' | 'running' | 'completed' | 'failed' | 'interrupted']: Status }>;
export const AGENT_EVENT: Readonly<Record<'queued' | 'running' | 'status' | 'candidate' | 'benchmarkStart' | 'benchmark' | 'submission'
  | 'final' | 'finalized' | 'modelRetry' | 'simulationStart' | 'simulation' | 'simulationError' | 'toolError' | 'toolCall' | 'toolResult' | 'stepStart' | 'stepFinish'
  | 'textDelta' | 'reasoningDelta' | 'error', string>>;
