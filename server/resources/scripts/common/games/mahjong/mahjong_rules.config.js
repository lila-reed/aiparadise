/** @typedef {typeof import("./mahjong_constants.js").MahjongWinPolicy} WinPolicies */
/** @typedef {typeof import("./mahjong_constants.js").MahjongKongPayer} KongPayers */
/** @typedef {typeof import("./mahjong_constants.js").MAHJONG_KONG_PAYMENT_TYPES[number]} KongPaymentType */
/** @typedef {"male"|"female"} MahjongVoiceGender */

/**
 * @typedef {object} MahjongKongPaymentConfig
 * @property {number} amount 各付款座位每笔的基础杠分，取非负有限数。
 * @property {KongPayers[keyof KongPayers]} payer 由其余玩家全付，或仅由提供该牌的玩家付分。
 * @property {boolean} dealerDouble 涉及庄家的每笔支付是否翻倍。
 */

/**
 * @typedef {object} MahjongRuleConfig
 * @property {boolean} includeHonors 是否使用东南西北中发白七种字牌。
 * @property {boolean} includeFlowers 是否使用花牌，摸到花牌要亮出并补牌。
 * @property {number} reserveTiles 正常摸牌截止线后的预留牌数，取 6 至 16 的整数。
 * @property {boolean} useWildTile 是否从预留区翻宝牌。
 * @property {boolean} allowChi 是否允许吃上家的弃牌。
 * @property {boolean} allowReady 是否允许报听并锁定胡口。
 * @property {boolean} showConcealedKong 是否公开暗杠牌面。
 * @property {boolean} allowRobKong 是否允许抢补杠胡牌。
 * @property {WinPolicies[keyof WinPolicies]} winPolicy 多家请求胡同一张牌时按座次、最高番或多人同时胡裁决。
 * @property {boolean} datongHonors 是否启用大同亮字、摸字补牌及其打牌和将牌限制。
 * @property {number} dealerRounds 庄位绕全桌几圈后比赛结束，取正整数。
 * @property {number} baseScoreMultiplier 每番的基础胡分，独立于杠分。
 * @property {number} discardSourceLossMultiplier 点炮胡时点炮者输分的倍数，抢杠胡时用于被抢杠者。
 * @property {number} discardOtherLossMultiplier 点炮胡时其余未胡玩家输分的倍数。
 * @property {number} selfDrawLossMultiplier 自摸胡时各未胡玩家输分的倍数。
 * @property {Record<string, number>} fan 番型 ID 对应番值；参见 JSON 的 fanNames。番值为 0 时关闭该项。
 * @property {Record<KongPaymentType, MahjongKongPaymentConfig>} kongPayments 明杠、暗杠、补杠和亮字杠各自的付款规则。
 */

/**
 * 玩法预设或调用方提供的局部规则。胡分倍率、番表和杠分也按字段覆盖，其余规则沿用继承值。
 * @typedef {Partial<Omit<MahjongRuleConfig, "fan"|"kongPayments">> & {
 *   fan?: Partial<MahjongRuleConfig["fan"]>,
 *   kongPayments?: Partial<Record<KongPaymentType, Partial<MahjongKongPaymentConfig>>>,
 * }} MahjongRuleOverrides
 */

/**
 * @typedef {object} MahjongVariantDisplay
 * @property {string} icon 卡片上显示的文字或 emoji。
 * @property {string} name 可选玩法名称。
 * @property {string} description 简短的玩法说明。
 */

/**
 * @typedef {object} MahjongVariantDefinition 单个预设的规则和可选的展示文案。
 * @property {MahjongVariantDisplay} [display] 可选的纯文本展示元数据，不影响游戏规则。
 */

/**
 * @typedef {object} MahjongConfigConstants
 * @property {string} defaultVariant 默认玩法 ID。
 * @property {number} baseFan 底番。
 * @property {Record<string, string>} winPolicy 胡牌裁决策略标识。
 * @property {Record<string, string>} kongPayer 杠分付款方标识。
 * @property {Record<string, string>} action 操作标识。
 * @property {Record<string, string>} phase 游戏阶段标识。
 * @property {Record<string, string>} specialMeld 特殊鸣牌标识。
 * @property {Record<string, string>} turnSource 行牌来源标识。
 * @property {Record<string, string>} groupType 手牌拆组标识。
 * @property {Record<string, string>} handKind 胡牌牌型标识。
 * @property {Record<string, string>} tileFamily 牌面类别标识。
 * @property {string[]} defaultPlayerIds 默认座位玩家标识。
 * @property {string} replayDeal 回放发牌操作标识。
 */

/**
 * @typedef {object} MahjongRulesFile
 * @property {MahjongConfigConstants} constants 与客户端、服务端共用的标识和默认值。
 * @property {Record<string, MahjongVariantDefinition & MahjongRuleOverrides>} variants 每种玩法的规则和可选展示元数据；默认玩法填全，其余玩法按字段继承。
 * @property {{robotGender: MahjongVoiceGender, humanGender: MahjongVoiceGender}} voiceDefaults 机器人声线及真人资料缺失时的默认声线。
 * @property {Record<string, string>} fanNames 番型 ID 对应的中文名称。
 */

export {};
