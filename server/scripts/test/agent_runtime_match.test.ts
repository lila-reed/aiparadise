import { test } from 'node:test';
import { checkAgentMatch } from './fixtures/agent_runtime_match.js';

test('Snake01 双席位编程、提交和正式回放（本机模拟模型）', context => checkAgentMatch(context));
