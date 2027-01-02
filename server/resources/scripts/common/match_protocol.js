/** 模拟接口和对局执行器共用的对局模式、请求类型和种子范围。 */
export const MATCH_MODE = Object.freeze({ solo: "solo", duel: "duel" });
export const MATCH_OPERATION = Object.freeze({ benchmark: "benchmark", match: "match", competition: "competition" });
export const MAX_MATCH_SEED = 0xffffffff;
export const PRIMARY_MATCH_SEAT = 0;
export const MAX_REPLAY_PLAYERS = 12;
/** 整届赛事报名人数独立于单局回放和游戏席位上限。 */
export const MAX_TOURNAMENT_PLAYERS = 16;
export const REPLAY_FILE_EXTENSION = ".json";
