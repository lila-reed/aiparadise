# 文档导航

## 平台与账号

- [架构、插件清单和新增模块示例](platform/architecture.md)
- [首页分区、管理页面与入口开放设置](platform/architecture.md#首页分区、管理页面与入口开放设置)
- [HTTP 接口与身份验证](platform/server-http-request.md)
- [登录与房间重连测试计划](platform/login_room_reconnect_test_plan.md) · [测试报告](platform/login_room_reconnect_test_report.md)

## AI 与 Agent

- [模型连接、账号与密钥管理](ai/model_access.md) · [查询可用模型](ai/model_access.md#查询可用模型) · [余额与订阅额度](ai/model_access.md#余额与订阅额度) · [SuperGrok 订阅](ai/model_access.md#supergrok-订阅) · [AI 用户默认语音](ai/model_access.md#默认语音) · [千问语音识别](ai/model_access.md#千问语音识别)
- [千问音色管理](ai/model_access.md#千问音色管理) · [AI录音棚与千问音色设计](ai/model_access.md#ai录音棚) · [音色复刻](ai/model_access.md#复刻音色)
- [Agent 运行时计划](ai/agent_runtime_plan.md) · [Codex SDK 与 Mastra 对照](ai/codex_sdk_vs_mastra.md)
- [编程实验台与比赛](ai/agent-draft/README.md) · [红色警戒 2 编程赛](games/ra2/README.md) · [坦克 Bot 编程赛](games/tank/README.md#ai-编程赛) · [贪吃蛇 Agent 设计资料](ai/agent-draft/snake-programmer/)
- [贪吃蛇与坦克单场及多阶段赛、组队抽签、轮间改稿、离线复盘及挑战参赛 Bot](ai/agent-draft/arena.md) · [蛇赛战术手册](games/snake01/arena_guide.md) · [坦克战术手册](games/tank/arena_guide.md)

## 游戏

| 玩法 | 规则与实现 |
|---|---|
| 联机观战 | [推理圆桌与互动派对的观战、房主权限和回房](games/spectating.md) |
| 贪吃蛇 | [规则](games/snake01/snake01-rules.md) · [代码](games/snake01/snake01-code.md) · [资源](games/snake01/snake01-resources.md) |
| 坦克大战 | [本地对战、编程赛与录像](games/tank/README.md) · [规则与 Bot 接口](games/tank/tank_rules.md) · [共享引擎](../server/resources/scripts/common/games/tank/) |
| 红色警戒 2 | [本机服务与接口](games/ra2/README.md) · [混战排名积分赛](games/ra2/stages.md#混战排名积分赛) · [队友和计分](games/ra2/stages.md#队友和计分) · [开局和中场改稿](games/ra2/stages.md#开局和中场改稿) · [多阶段赛制、MOD 与整届复盘](games/ra2/stages.md) · [身份登记、比赛 Bot MOD 与实时观战](games/ra2/ra2remake_handoff.md) · [超级大麻烦 2v2 双循环与淘汰赛](games/ra2/team_cup.md) · [参赛 Bot 接口](games/ra2/bot_api.md) · [赛程与协议](../server/resources/scripts/common/games/ra2/) |
| 扑克 | [攉龙规则](games/poker/poker-huolong-rules.md) · [攉龙 Bot](games/poker/poker-huolong-bot.md) · [红心大战和斗地主等玩法源码](../server/resources/scripts/common/games/poker/) |
| 麻将 | [通用规则、基础麻将与大同麻将](games/mahjong/mahjong-rules.md) · [四川麻将（血战到底）](games/mahjong/mahjong_sichuan.md) · [日本、武汉、东北麻将及 Bot 策略](games/mahjong/mahjong_variants.md) · [玩法配置](../server/resources/config/mahjong_rules.json) |
| 弈林棋馆 | [七种棋的桌规、Bot 策略、联机与棋谱](games/board/board.md) · [玩法配置](../server/resources/config/board_rules.json) · [规则引擎](../server/resources/scripts/common/games/board/) |
| 推理圆桌 | [狼人杀和阿瓦隆配置](../server/resources/config/deduction_rules.json) · [AI 玩家入座、人格与行动](games/deduction/ai-players.md) · [语音发言和回放](games/deduction/ai-players.md#语音发言和回放) · [规则引擎](../server/resources/scripts/common/games/deduction/) |
| 互动派对 | [谁是卧底与猜词规则](games/interaction/interaction-rules.md) · [开局设置和对局记录](games/interaction/interaction-rules.md#开局设置和对局记录) · [AI 用户入座与人格设置](games/interaction/interaction-rules.md#ai-用户参赛) · [语音发言和回放](games/interaction/interaction-rules.md#语音发言和回放) |

## 公共库与独立工程

[共享组件](../server/lilanode/README.md)包含模型、Agent、SQLite 与日志。游戏助手的手册、MOD 与历史资料均已迁入 `aigameassistant/doc/`。

## 生活工具

[账单分析与本地导入](tools/bill.md)

返回[项目首页](../README.md) · [贡献指南](../AGENTS.md)
