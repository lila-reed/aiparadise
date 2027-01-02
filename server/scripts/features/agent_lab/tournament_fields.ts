import { z } from 'zod';
import { MAX_TOURNAMENT_PLAYERS } from '../../../resources/scripts/common/match_protocol.js';
import { PARTNER_LABELS } from '../../../resources/scripts/common/games/shared/tournament_draw.js';
import { SERIES_LENGTHS } from '../../../resources/scripts/common/games/shared/tournament_rounds.js';

const BEST_OF = z.literal(SERIES_LENGTHS);

/** 新比赛与旧存档通过显式标志区分。各游戏保留自己的地图标识和单局容量。 */
export function roundFields(map: z.ZodString) {
  return {
    drawRules: z.literal(true).optional(), roundRules: z.literal(true).optional(),
    mapPlan: z.array(z.union([map, z.literal('')])).max(256).optional(),
    balancedMaps: z.boolean().optional(), bestOf: BEST_OF.optional(),
  };
}

/** 排名分档、组队和瑞士轮组别在三款游戏中使用同一协议。 */
export function drawFields(maxSeats: number) {
  return {
    fixedBracket: z.literal(true).optional(),
    partnerMode: z.enum(Object.keys(PARTNER_LABELS) as (keyof typeof PARTNER_LABELS)[]).optional(),
    partners: z.array(z.int().min(0).lt(MAX_TOURNAMENT_PLAYERS)).max(MAX_TOURNAMENT_PLAYERS).optional(),
    gamesPerRound: z.int().min(1).max(256).optional(),
    upperDivisor: z.literal([2, 3]).optional(), opponentDivisor: z.literal([2, 4, 8]).optional(),
    swissSeed: z.boolean().optional(),
    swissWinsRequired: z.int().min(2).max(Math.floor(Math.log2(MAX_TOURNAMENT_PLAYERS))).optional(),
    swissBestOf: z.record(z.string().regex(/^\d{1,2}-\d{1,2}$/), BEST_OF).optional(),
    sampleTeams: z.int().min(3).max(maxSeats).optional(),
    teamsPerGame: z.int().min(3).max(maxSeats).optional(),
  };
}
