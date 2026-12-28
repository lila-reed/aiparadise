/** @typedef {typeof import("./mahjong_constants.js").MahjongWinPolicy} WinPolicies */
/** @typedef {typeof import("./mahjong_constants.js").MahjongScoreMode} ScoreModes */
/** @typedef {typeof import("./mahjong_constants.js").MahjongKongPayer} KongPayers */
/** @typedef {typeof import("./mahjong_constants.js").MahjongKongDiscardPolicy} KongDiscardPolicies */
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
 * @property {number} reserveTiles 正常摸牌截止线后的预留牌数，取 0 至 16 的整数，启用宝牌时至少留一张。
 * @property {boolean} useWildTile 是否使用万能牌。
 * @property {boolean} allowChi 是否允许吃上家的弃牌。
 * @property {boolean} allowReady 是否允许报听并锁定胡口。
 * @property {boolean} showConcealedKong 是否公开暗杠牌面。
 * @property {boolean} allowRobKong 是否允许抢补杠胡牌。
 * @property {WinPolicies[keyof WinPolicies]} winPolicy 多家请求胡同一张牌时按座次、最高番或多人同时胡裁决。
 * @property {boolean} datongHonors 是否启用大同亮字、摸字补牌及其打牌和将牌限制。
 * @property {boolean} requireOpen 胡牌须吃、碰或明杠开门。
 * @property {boolean} requireAllSuits 手牌与面子须凑齐万条筒。
 * @property {boolean} requireTerminalOrHonor 须包含一九或字牌。
 * @property {boolean} requirePung 须有刻子、杠或等价的字牌组合。
 * @property {boolean} dragonPairAsPung 是否允许三元牌对子代刻。
 * @property {boolean} distinctSevenPairs 七对要求七个不同的对子。
 * @property {boolean} strictOrphans 十三幺的将牌也必须是幺九字。
 * @property {boolean} require258Pair 平胡只允许二五八作将。
 * @property {boolean} allowLooseJiang 全部是二五八时可不拆面子。
 * @property {boolean} allowLooseHonors 全字牌时可不拆面子。
 * @property {number} maxWildForSmallWin 小胡最多可持有几张万能牌。
 * @property {boolean} wildFromNext 庄家抓满后亮下张，顺推一位作赖子。
 * @property {boolean} redCenterKong 红中只能单张杠或打出。
 * @property {boolean} wildKong 赖子是否可单张杠出补牌。
 * @property {boolean} blockWildCalls 赖子不能参与普通吃碰杠，打出后也不能接炮。
 * @property {boolean} windKong 东南西北各一张可做旋风杠。
 * @property {boolean} dragonKong 中发白各一张可做喜杠。
 * @property {number} selfDrawEnd 最后只许自摸或过的张数，0 至 4。
 * @property {boolean} exchangeThree 开局是否先同门换三张，四家提交后统一交换。
 * @property {boolean} requireMissingSuit 是否先定缺，优先打完缺门且不能用缺门吃碰杠胡。
 * @property {boolean} continueAfterWin 胡牌者离场后其余玩家是否继续，直到三家胡或摸完。
 * @property {boolean} firstWinnerDeals 下局由首位赢家坐庄，首次多响则由点炮者坐庄。
 * @property {boolean} passWinRestriction 过胡后至下次摸牌前是否仅能胡更高番。
 * @property {boolean} kongAfterDrawOnly 暗杠、补杠是否须先摸牌。
 * @property {boolean} allowDelayedAddedKong 能否留着手里的第四张，在之后的回合补杠。
 * @property {boolean} kongDrawFromFront 杠后是否从活牌头补牌。
 * @property {KongDiscardPolicies[keyof KongDiscardPolicies]} kongDiscardPolicy 杠上炮的杠分处理方式。
 * @property {boolean} checkReady 摸完后是否按听口最高基本分查叫。
 * @property {boolean} refundUnreadyKongs 摸完后未听者是否退还所收杠分。
 * @property {number} flowerPigPenalty 摸完仍有缺门牌时向每名未胡非花猪支付的分数，0 表示关闭。
 * @property {number} dealerRounds 每四次换庄计一圈，达到所设圈数后比赛结束。
 * @property {ScoreModes[keyof ScoreModes]} scoreMode 通用番表、立直符番或开口翻。
 * @property {number} initialPoints 每家开赛时的点数。
 * @property {boolean} openTanyao 是否承认副露断幺九役。
 * @property {boolean} perMeldFan 开口翻是否按每次吃碰明杠累加。
 * @property {number} paymentLimit 单家单次胡分封顶，0 表示不限。
 * @property {boolean} liability 是否启用责任支付或承包。
 * @property {boolean} repeatBonus 庄倍是否随连庄次数递增。
 * @property {boolean} closedPayerDouble 未开门的输家是否支付双倍。
 * @property {boolean} doublePerFan 是否将番数按 2 的幂计分，平胡为 0 番。
 * @property {number} fanLimit 计算胡分使用的番数上限，0 表示不封顶。
 * @property {boolean} dealerBonus 庄家参与的胡分是否乘以连庄倍数。
 * @property {number} selfDrawBonus 自摸每位付款者额外支付的底分倍数。
 * @property {number} baseScoreMultiplier 胡分的基础分，独立于杠分。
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
 * @property {Record<string, string>} scoreMode 计分方式标识。
 * @property {Record<string, string>} kongPayer 杠分付款方标识。
 * @property {Record<string, string>} kongDiscardPolicy 杠上炮的杠分处理方式。
 * @property {Record<string, string>} kongAdjustment 杠分调整原因。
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
