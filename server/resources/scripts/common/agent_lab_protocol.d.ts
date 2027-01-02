/** 共用 JavaScript 协议的 TypeScript 类型。 */
export const AGENT_LAB_API: Readonly<Record<'root' | 'options' | 'runs' | 'input' | 'source' | 'tests' | 'matches' | 'tankMatches' | 'ra2Matches' | 'ra2Cups' | 'ra2Service' | 'profiles' | 'history' | 'players' | 'events' | 'replays' | 'summary' | 'offsetParam' | 'afterParam', string>>;
export const COMPETITION_STATUS: Readonly<{ [Status in 'running' | 'ready' | 'cancelled']: Status }>;
export * from "./agent_protocol.js";
export * from "./http_protocol.js";
export * from "./match_protocol.js";
export { SNAKE01_MATCH } from "./games/snake01/snake_match_protocol.js";
