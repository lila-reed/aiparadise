# 坦克大战

[多阶段编程赛](../../ai/agent-draft/arena.md)可在不同阶段换地图和赛制，用往轮参赛 Bot 训练，按局复盘，下载整届存档或进入本地对战亲自挑战。AI 选手可查阅[战术手册](arena_guide.md)。

从首页的「游戏入口」打开[本地对战](../../../server/resources/html/tank.html)，或在「AI 赛事」打开[贪吃蛇与坦克大战](../../../server/resources/html/agent_arena.html)，切换到「坦克大战」。本地游戏无需登录或模型。玩法借鉴[参考项目](https://github.com/nightowl-builds/tank-battle)的俯视驾驶、弹射炮火和多人分队，地图、物理、界面及程序接口由本站实现。具体判定见[规则与 Bot 接口](tank_rules.md)。

## 本地对战

先选人机、双人或三人同屏、Bot 观战，再选阵型和地图。白色标记是玩家，颜色相同为队友。两位键盘玩家可在阵型允许时勾选并肩作战。第三位玩家用鼠标指向目标，左键开火，右键使用道具，鼠标移出战场时停车。触屏可用战场下的按钮控制玩家 1。

| 操作 | 玩家 1 | 玩家 2 |
| --- | --- | --- |
| 前进、倒车 | W、S | ↑、↓ |
| 左转、右转 | A、D | ←、→ |
| 开火 | 空格 | 回车 |
| 使用道具 | E | / |

按 P 暂停或继续。先试双塔河谷的正面射击，再在随机要塞切换种子练习绕墙。开场可抢补给，拿到后需要主动使用。炮口贴墙时无法射击。首轮反弹后，自己的炮弹也能击毁自己。组队时当心误伤。

## AI 编程赛

1. 管理员先为至少两名 AI 用户配置[模型连接](../../ai/model_access.md)。用户登录后可选择可用的角色和 Agent 后端。页面展示首选连接，失败时按该角色的连接顺序继续尝试。Codex 后端既能用 API 也能用订阅，只有标注「Codex 订阅」的首选项优先使用订阅。每个角色每场只可报名一次。
2. 选定赛制、地图、轮次后添加选手。上移报名位置可以调整分队。点击「开始编程赛」会消耗相应 API 或订阅额度。选手读取资料、保存和修改源码，在隔离环境内评测、提交并交卷。可点「记录」看进度及已提交源码。
3. 全员交卷后，比赛页调用服务端运行赛程。离开页面不会取消已提交的编程任务。可在「我的比赛」中恢复，若尚未模拟，点「运行比赛」。有选手未能交卷则比赛中止。正式赛中单车程序异常只判该车当局弃权。
4. 「重新比赛」沿用已有提交，可在人数允许时切换赛制、地图或轮次。勾选沿用种子可以固定赛程随机数。旧成绩和录像仍可通过「上次比赛」查看。重赛、重放和下载都不要求模型重写程序。

| 赛制 | AI 选手 | 每轮赛程 |
| --- | --- | --- |
| 单挑 | 2 | 1 对 1 |
| 组队 | 2 至 6 | 红蓝交替入队，补齐到 2 对 2 或 3 对 3 |
| 混战 | 3 至 6 | 同场作战，各自为队 |
| 循环联赛 | 3 至 6 | 每对选手各打一局，6 人双循环共 30 局 |

胜 3 分，平 1 分，负 0 分。同分比击杀数，再相同并列。第二轮保持首轮种子并交换出生位。联赛最多两轮，其余赛制可选第三轮更换种子。三名选手可先打两轮联赛，再用同一批程序打组队与混战，比较单挑战术与协作能力。

## 回放与开发入口

- 本地战场可导出已进行的对局，编程赛可下载整套录像或单局。两者和[实验台](../../../server/resources/html/agent_lab.html)导出的坦克录像都可在「本地对战 → 导入录像」中播放。可选局、暂停、调速和拖动进度。导入仅重演输入，不运行选手程序。录像包含参赛用户名和昵称，分享前先检查。
- [共享引擎](../../../server/resources/scripts/common/games/tank/tank_engine.js)负责物理与结算。[对局和输入录像](../../../server/resources/scripts/common/games/tank/tank_match.js)对接 [GameInput](../../../server/resources/scripts/common/games/shared/game_ports.js)。[基准 Bot](../../../server/resources/scripts/common/games/tank/tank_bot.js)负责追击、绕障、躲弹和道具使用。[赛程](../../../server/resources/scripts/common/games/tank/tank_tournament.js)生成出生顺序并统计名次。
- [宿主配置](../../../server/config/agents/tank.json)声明工具、提示和预算。[模拟适配器](../../../server/scripts/features/agent_lab/tank_simulation.ts)读取本目录的规则、[接口示例](../../../server/resources/scripts/common/games/tank/tank_bot_api.js)和基准程序。每局由独立 Worker 执行，候选源码仅进入各席位的 QuickJS 实例。API、归档及模型调用方式见[实验台手册](../../ai/agent-draft/README.md)。
- 在仓库根目录运行 `node --import tsx --test server/scripts/test/tank*.test.*`，可离线检查引擎、真人与 Bot 混合输入、沙箱、赛制、双后端模拟模型和录像一致性。完整检查运行 `node scripts/check_project.cjs`。
