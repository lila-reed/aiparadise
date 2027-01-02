/** 浏览器、服务端和 SQLite 共用的实验台请求与持久化协议。 */
export const AGENT_LAB_API = Object.freeze({
  root: "/api/agent-lab",
  options: "options",
  runs: "runs",
  input: "input",
  source: "source",
  tests: "tests",
  matches: "matches",
  tankMatches: "tank-matches",
  ra2Matches: "ra2-matches",
  ra2Cups: "ra2-cups",
  ra2Service: "ra2-service",
  profiles: "profiles",
  history: "history",
  players: "players",
  events: "events",
  replays: "replays",
  summary: "summary",
  offsetParam: "offset",
  afterParam: "after",
});

/** 比赛整体进度，由各参赛任务的状态汇总。 */
export const COMPETITION_STATUS = Object.freeze({ running: "running", ready: "ready", cancelled: "cancelled" });

/** 保留已有实验台客户端的导入路径。 */
export * from "./agent_protocol.js";
export * from "./http_protocol.js";
export * from "./match_protocol.js";
export { SNAKE01_MATCH } from "./games/snake01/snake_match_protocol.js";
