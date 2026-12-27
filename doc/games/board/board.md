# 弈林棋馆

[文档导航](../../README.md) · [打开棋馆](../../../server/resources/html/board.html) · [玩法配置](../../../server/resources/config/board_rules.json) · [插件装配](../../platform/architecture.md)

## 第一次对弈

启动项目后，在首页「游戏入口」选择「弈林棋馆」，或访问 `/html/board.html`。默认执黑与高手 Bot 下五子棋。用 `/html/board.html?variant=chess` 可直接进入国际象棋，其他棋种的参数见下表。

![六人跳棋开局。右侧显示每席的颜色、编号、入营数与对局设置](board_preview.jpg)

- **人机**可以选择执子方和棋力。「提示」调用高手策略并在盘面标记建议。悔棋时撤销本人最近一手及随后的应手。
- **双人或多人**共用一台设备，轮流落子。跳棋每手自动转到当前玩家的视角。点击「翻转」也可手动切换。各棋种分别保留当前页内的棋局，刷新前可导出棋谱。
- **观战**可以观看本地 Bot 对弈，支持调整棋力、暂停和继续。联机时在大厅选择「观战」，或在创建房间时选择「观战建房」。
- **操作**可点击起点再点目标，也可用鼠标拖动。方向键移动焦点，回车或空格选中，Esc 取消。五子棋、黑白棋和翻暗子只点目标。跳棋直接点连跳终点，国际象棋兵到底线需选择升变棋子。
- **棋谱**记录每一手。可导出、回看、调速或拖动进度。在本地导入 JSON 后进入只读回放，退出回放即返回原局。联机棋谱须等终局才能导出或回看。

## 桌规与座位

- **五子棋**默认无禁手。可在「规则」里切换有禁手。此时只有黑方受到限制，棋盘上红叉标记不可落子的位置。黑白双方的三连、四连警告默认都开，可分别关闭。提醒只标记最新一手形成的连续三子或四子，成五时显示胜线。单机只改提醒会保留进度，切换禁手规则则重新开局。
- **跳棋**在「规则」里选择 2 至 6 人。人机模式可选择自己的座位，其余位置由 Bot 入座。每位玩家的起营在下方，对面带亮边的营地是目标。编号和颜色始终对应同一席，棋谱使用固定坐标。双人对坐，三人隔营，四人分成两组对坐，五人留一营，六人占满。每人独立争胜。
- **联机**需要登录。房主可为每个位置选择真人或 Bot，等待所有真人在线后开局。开局前可以「转为观战」释放自己的座位，有空位时可「加入玩家席」。房主可以在观战席调整桌规、安排 Bot、开局和解散房间，管理权限跟随账号。开始后锁定身份和桌规。
- **邀请与续局**沿用[推理圆桌观战](../spectating.md)的座位规则。邀请链接优先恢复原身份，满员或开局后新成员自动观战。离开时保留玩家和房主的身份，普通观众离开后释放席位。观众只看公共局面，不能走棋、认输或代替玩家同意续局。联机禁止提示和悔棋。结算后真人玩家一致同意才续局。全 Bot 桌由观战房主发起下一局，无人在场时暂停搜索。

## 七种玩法与 Bot

点棋盘旁的「规则」可以查看本局的走法、目标和 Bot 思路。表中的和棋条件、先手和变体选择以本项目配置及裁判为准。

| 棋种和参数 | 桌规与参考 | Bot 决策 |
| --- | --- | --- |
| 五子棋 `gomoku` | 15 路，黑先。[无禁手](https://vogclub.com/en/s/gomoku/rules/2)时长连也胜。有禁手时黑方禁长连、双四、双活三，恰好五连优先判胜，白方长连也胜。禁手判断参考[国际连珠联盟第 9 条](https://www.renju.net/rifrules/)，仍采用自由开局，不含赛事换手流程。盘满无胜者判和。 | 增量更新四轴棋形，优先搜索成五、封五、连续冲四、活三防守和双杀。 |
| 黑白棋 `reversi` | 8×8，黑先。八个方向同时翻转，无处可下自动停一手。双方均无着时数子，子多者胜。[世界黑白棋联合会](https://www.worldothello.org/about/about-othello/othello-rules/official-rules/english) | 位棋盘计算夹子和行动力。按阶段评估角、稳定边子和前沿，残局参考空区奇偶性并搜索终局。 |
| 斗兽棋 `jungle` | 7×9，红先。狼强于狗，陆鼠可吃象，水陆不能互吃。任一方的鼠都能阻止狮虎跳河。入敌穴或使对手无着获胜，三次重复或 100 手无吃子判和。[莱顿大学的规则与变体说明](https://liacs.leidenuniv.nl/~visjk/doushouqi/about.html) | 分动物估算跨河和攻穴距离。延伸计算吃子、陷阱、救穴和突入。 |
| 跳棋 `halma` | 121 孔六角星盘，每方十子。可转向连续邻跳，侧营可停留，进入目标营后不能退出。目标营已满时允许按合法步幅与堵营敌子换位。无着跳过，认输后移走该方棋子。三次重复、无人可走或达到开局人数乘 200 手时判和。[星盘跳棋与防堵规则](https://www.mastersofgames.com/rules/chinese-checkers-rules.htm) | 用匈牙利算法匹配十子和目标孔，双人搜索兼顾长跳、跳板、后排落子和营口通行。多人使用 Maxⁿ 搜索，分别评估各席的推进和竞争对手的入营进度。 |
| 国际象棋 `chess` | 白先，含王车易位、吃过路兵和四种升变。将死获胜，逼和与常见子力不足判和。三次重复或连续 50 回合未动兵且无吃子自动判和，省略赛事中的申请环节。[FIDE 行棋与和棋规则](https://handbook.fide.com/chapter/E012023) | 迭代加深和置换表，处理将军应对、战术交换与升变，评估王安全、兵形、子力和位置。 |
| 中国象棋 `xiangqi` | 红先，执行照面、蹩马腿、塞象眼、炮架与河界规则。将死或困毙取胜。三次同局面时单方长将者负，其余重复判和。60 回合无吃子判和，未另判长捉。[世界象棋联合会规则](https://www.wxf-xiangqi.org/images/wxf-rules/2018_World_XiangQi_Rules_English2018.pdf) | 搜索将军和交换，结合车炮线路、马的活动空间、过河兵与九宫防守估值。搜索时跟踪历史长将。 |
| 军棋 `junqi` | 5×12 双人翻棋，双方各 25 枚，红先蓝后，颜色固定。行营免攻，大本营可进出，工兵沿铁路可拐弯。棋馆约定排尽敌方三雷才能夺旗，对方无合法行动也可获胜。双方都无着或连续 30 回合未翻子也未交战判和。禁悔棋。[陆战翻棋基础规则](https://hi8.com/g/junqi/guize) | 按公开战损和剩余棋子数量估算各翻子结果的期望，计算铁路袭击、排雷与攻守军旗。Bot 无法读到暗子布局。 |

## 引擎与扩展

- [公共接口](../../../server/resources/scripts/common/games/board/index.js)提供 `BoardGame`、读写端口、Bot 容器和玩法注册表。公共引擎为纯 JavaScript，复用 `TableRuntime`、座位隔离与操作回放。裁判用从左上角开始的行优先编号，落子或翻子用 `from: -1`。只接受当前合法着法中的起终点及升变选择。
- [本地会话](../../../server/resources/scripts/browser/games/board/board_session.js)将对手和提示计算放在 Web Worker。[房间](../../../server/scripts/game/board/board_rooms.ts)通过同源 WebSocket `/api/board/rooms` 校验登录、座位、局号、行动权和版本。[服务端队列](../../../server/scripts/game/board/board_bot_queue.ts)限制并发并在离线、认输和关房时取消计算。两端调用[同一组策略](../../../server/resources/scripts/common/games/board/board_bot.js)，不调用模型服务。
- 默认入门、进阶、高手的每手时间预算分别是 120、480 和 1450 毫秒。各引擎还限制深度或候选数，发现必胜或已算完时可提前返回。离线测试可用 `nodeLimit` 固定搜索量。档位没有换算成正式等级分。
- [棋谱校验](../../../server/resources/scripts/common/games/board/board_game.js)以 `game: "board"` 和 `version: 1` 标识格式，记录棋种、桌规、各席标识与有序动作。旧谱缺少桌规时按双人、无禁手读取。逐手从初始局面验棋，不采信外部盘面和胜负。军棋只记录已翻明的结果，并校验各类棋子的数量。联机玩家、观众、Bot 和导出文件都拿不到暗盘。导入上限为 4 MB 和 12,000 个动作。
- 扩展玩法时，在[规则目录](../../../server/resources/scripts/common/games/board/)新增纯函数 `createPosition`、`legalMoves`、`play` 和对应的 `chooseMove`，分别在 `board_rules.js`、`board_bot.js` 中显式注册。配置填写棋盘尺寸、座位名称和规则说明，同步补齐记谱、绘制、专属规则及对局回放用例。暗棋还需提供 `publicPosition` 和 `playRecorded`。插件和房间无需再按棋种分支。

## 验证

```sh
node --import tsx --test server/scripts/test/board_*.test.js server/scripts/test/board_*.test.ts
node scripts/check_project.cjs
```

[国际象棋测试](../../../server/scripts/test/board_chess.test.js)和[中国象棋测试](../../../server/scripts/test/board_xiangqi.test.js)逐层枚举合法着法。初始局面深度 4 的叶节点数分别为 197,281 和 3,290,240，另含复杂局面，参考[国际象棋 perft](https://chessprogramming.org/Perft_Results)与[中国象棋 perft](https://talkchess.com/viewtopic.php?p=881904)。[跨玩法测试](../../../server/scripts/test/board_game.test.js)覆盖校验、回放、隔离和取消动作。[房间测试](../../../server/scripts/test/board_rooms.test.ts)覆盖实际 WebSocket 对局及 Bot 续局。

### 重现 Bot 对测

[离线对测脚本](../../../server/scripts/test/board_bot_benchmark.mjs)让高手与入门 Bot 在相同开局互换先后手，并逐局导出、重播，对照终局和每手记谱。默认每种棋跑三对，高手和入门每手分别最多搜索 12,000 和 1,200 个节点。明棋有标准开局及两个固定开局，军棋有三副可重现的暗盘。超过 500 手仍未结束的棋局单独统计。此脚本耗时较长，独立于日常回归。

```sh
# 全部棋种，共 42 局
node server/scripts/test/board_bot_benchmark.mjs
# 也可以只测指定棋种
node server/scripts/test/board_bot_benchmark.mjs chess xiangqi
# 用页面的实际时间预算，各下一盘先手和后手，结果会受设备负载影响
node server/scripts/test/board_bot_benchmark.mjs --clock gomoku
```

## 美术与生成提示词

棋盘、棋子、头像与图标均为本项目绘制的 SVG，见[棋盘](../../../server/resources/scripts/browser/games/board/board_art.js)、[棋子](../../../server/resources/scripts/browser/games/board/board_pieces.js)和[界面图标](../../../server/resources/scripts/browser/games/board/board_icons.js)。落子音在浏览器内用短促的衰减噪声合成。

[山水背景](../../../server/resources/image/board/mountains.png)使用内置 `image_gen` 生成，保存在 `server/resources/image/board/mountains.png`。替换图片后同步更新 HTML 预加载地址与 CSS 图片地址中的版本号。生成时的完整提示词如下。

```text
Use case: original illustrated game background. A continuous panoramic 16:9 Chinese shanshui landscape on warm ivory rice paper for an elegant tabletop game. A vast, calm, luminous, pale cream misty sky and river occupy the entire center and upper middle. On the extreme left and right margins: exquisitely brushed layers of mineral blue-green, jade and smoky ink mountains inspired by Huangshan, with gnarly dark pines on rocky foreground cliffs at both bottom corners, tiny receding waterfalls, a delicate solitary classical pavilion nestled on the far right edge near the lower third. Thin pale ochre highlights along the fine ridges. Small distant flying birds near the top left and a single soft vermilion sun high at the extreme right. Painterly calligraphic brush work, rich genuine watercolor granulation, soft atmospheric depth, tasteful negative space. Richest colors and detail concentrated at the lower corners and extreme left/right 12 percent, very open muted center for a later game overlay. Full bleed landscape illustration only, no chessboard, no pieces, no game interface, no frames, no labels, no text, no signatures, seals or watermarks.
```
