import config from "../../../../config/mahjong_rules.json" with { type: "json" };

const constantConfig = config.constants;

/** JSON 指定的默认玩法标识。 */
export const MAHJONG_DEFAULT_VARIANT = constantConfig.defaultVariant;
/** 线性计分时计入的底番。 */
export const MAHJONG_BASE_FAN = constantConfig.baseFan;
/** 通用番表、立直符番和开口翻分别使用独立的算分方式。 */
export const MahjongScoreMode = Object.freeze({ ...constantConfig.scoreMode });
/** 多人叫胡时的裁决策略。 */
export const MahjongWinPolicy = Object.freeze({ ...constantConfig.winPolicy });
/** 杠牌罚分的支付范围。 */
export const MahjongKongPayer = Object.freeze({ ...constantConfig.kongPayer });
/** 杠上炮时保留、退还或转移杠分。 */
export const MahjongKongDiscardPolicy = Object.freeze({ ...constantConfig.kongDiscardPolicy });
/** 杠分调整明细的原因，供结算和复盘共用。 */
export const MahjongKongAdjustment = Object.freeze({ ...constantConfig.kongAdjustment });
/** 输入状态、输出接口和回放共用的决策类型。 */
export const MahjongAction = Object.freeze({ ...constantConfig.action });
/** 小局和比赛的状态阶段。 */
export const MahjongPhase = Object.freeze({ ...constantConfig.phase });
/** 亮字、补花、单张杠和成套字牌的类型。 */
export const MahjongSpecialMeld = Object.freeze({ ...constantConfig.specialMeld });
/** 吃碰沿用操作标识，三种杠共用一个补牌后的行牌来源。 */
export const MahjongTurnSource = Object.freeze({ ...constantConfig.turnSource });
/** 手牌拆出的顺子和刻子类型。 */
export const MahjongGroupType = Object.freeze({ ...constantConfig.groupType });
/** 普通胡牌及特殊胡型的拆解类型。 */
export const MahjongHandKind = Object.freeze({ ...constantConfig.handKind });
/** 牌面类别，花牌的类别和补花的鸣牌类型共用标识。 */
export const MahjongTileFamily = Object.freeze({
  ...constantConfig.tileFamily,
  Flower: MahjongSpecialMeld.Flower,
});
/** 默认的东南西北四个座位标识。 */
export const MAHJONG_DEFAULT_PLAYER_IDS = Object.freeze([...constantConfig.defaultPlayerIds]);
/** 需要独立设置杠分的三种操作。 */
export const MAHJONG_KONG_TYPES = Object.freeze([
  MahjongAction.ExposedKong, MahjongAction.ConcealedKong, MahjongAction.AddedKong,
]);
/** 除普通杠之外，亮字杠、风杠和喜杠也可单独配置收款。 */
export const MAHJONG_KONG_PAYMENT_TYPES = Object.freeze([
  ...MAHJONG_KONG_TYPES, MahjongSpecialMeld.HonorBank, MahjongSpecialMeld.WindKong, MahjongSpecialMeld.DragonKong,
]);
/** 回放中记录发牌的操作类型。 */
export const MAHJONG_REPLAY_DEAL = constantConfig.replayDeal;
/** 计番明细的英文 ID 对应文档中的中文番型名。 */
export const MAHJONG_FAN_NAMES = Object.freeze({ ...config.fanNames });
/** 英文番型 ID，查表与计分共用 JSON 的 fanNames 键名。 */
export const MahjongFan = Object.freeze(Object.fromEntries(Object.keys(MAHJONG_FAN_NAMES).map(id => [id, id])));
