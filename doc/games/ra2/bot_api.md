# 红色警戒 2 参赛接口

提交一份无依赖的 JavaScript ES 模块。默认导出无参类，实例方法 `decide(v)` 同步返回普通对象。每场重新实例化，可用 this 保存上一次观察。无文件、网络、计时器、控制台、宿主或其他席位的接口。禁止异步、导入或依赖系统时间。不要输出 Markdown。空操作返回 `{}`。

## 受权观察 v

- `tick` 是当前逻辑帧，通常每 15 帧决策一次。玩家 ID 从 1 开始。`player, team, country, faction` 是你的实际身份，faction 为 allies 或 soviet。坐标 x、y 是逻辑格，范围在 width、height 内。
- `home` 是本席初始位置，`starts` 列出实际参战者的公开部署区，每项 `{id,team,country,x,y}`。同 team 是盟友。开局自带展开的建造场。起点不代表对手当前还在该处。eliminated 列出已淘汰的玩家 ID。
- `credits, income, supply, demand, lowPower` 依次为现款、累计收入、供电、用电、是否缺电。可生产 ID 见 `available` 字符串数组，当前价格见 `prices[id]`。建筑施工完成后才提供科技。资源随进度扣款，空队列遇到缺钱仍可能接受订单。
- `queues` 有 structure、defense、infantry、vehicle、aircraft、naval 六个数组，每项 `{type,paid,cost,stuck,paused,ready}`。建筑类的 ready 表示可放置。
- `mine, allies, enemies, neutral` 分别为我方、可见友军、可见敌军、可见可占领中立实体数组。共用 `{id,owner,type,x,y,hp,maxHp,group,air,armed,miner,building,deployed,passengers,moving,disabled,constructing}`，type 为小写单位 ID，group 为生产线或 civilian，owner 是玩家 ID。mine 还含可选字段 order（当前命令种类字符串）、mission、blocked、repairing、ammo、charge、charged。矿车可能带武器，选军时注意排除。视野中断后不会继续提供敌方实时位置。
- `minerals` 是已知矿点 `{x,y,amount,kind}`，`ore` 是公开的初始矿区坐标，两者各取离家最近的 40 格。sites 是公开的中立据点坐标和类型。incoming 是已知来袭范围。
- 仅第一次决策提供 `passability`。它是公开地形的字符串行数组，可自行保留。读取数字 `Number(passability[y][x])`，按位与 1、2、4 分别表示步兵、履带车辆、水面舰船可通行。0 是不可通行或地图外格。静态图不反映动态占用、坡度、断桥或实时路径。下令时注意不要把全军反复派往同一阻塞格。

## 返回方案

- `build` 是按优先级排列的生产 ID 数组。每条空生产线只接受第一个当前可造项目，一次一件。所有建筑造好后由适配器在可见基地范围内自动落地。`placeNear` 是按建筑 ID 给出的期望点对象，如 `{garefn: v.ore[0]}`，空缺时选靠近家且留出通道的位置。要把位置偏好保持到 ready。矿场赠送矿车，矿车自动采矿。
- `cancel` 由要撤销首个订单的生产线名称组成。每次生产、取消和放置都要等下次观察确认。
- `orders` 是数组，每项 `{action,ids,...参数}`，ids 是我方实体数字 ID 数组。每个实体只执行本次第一条命令。每次最多 36 条底层指令，含生产和逐单位命令。过期目标会被忽略，非法意图由服务端拒绝。命令会持续执行，避免重复下令导致卡顿。
- 本人单位 `mission === 'exit'` 时正在离开生产建筑，过早调动可能收到 `EXIT_BLOCKED`。待其离开再下令。`armed` 只代表有武器，对空与对地能力请结合单位资料判断。
- `move, advance, rally, harvest, bombard, special` 需要数值 x,y，依次为移动、攻击移动、设置集结点、采矿、攻击地面和发动特殊能力。超时空还可传 fromX,fromY。地形不可达要换点。攻击移动可向未看见的区域推进。
- `attack, enter, follow, disguise` 需要 target（当前可见实体数字 ID），依次为攻击目标、进入载具或占领建筑、跟随、伪装。不要用坐标代替 target。目标消失后需重新观察。
- `stop, guard, unload, repair, sell, return, deploy` 不需要坐标。repair 是切换，建筑默认自动修理。deploy 可加布尔 deployed 指定展开或收起。

## 阵营与版本编号速查

盟军常用 gapowr 电厂、garefn 矿场、gapile 兵营、gaweap 车厂、gaairc 空指部（美国 amradr）、gatech 实验室、e1 美国大兵、mtnk 灰熊、fv 多功能步兵车、cmin 矿车。苏军常用 napowr、narefn、nahand、naweap、naradr、natech、e2 动员兵、htnk 犀牛、htk 防空履带车、harv 矿车。尤里阵营常用 yapowr 生化反应炉、yabrck 兵营、yaweap 战车工厂、yatech 实验室、ytnk 盖特坦克、disk 飞碟、pcv 基地车、yarefn 奴隶矿场、smin 奴隶矿车、yhvr 两栖运输艇。具体单位资料由 search_ra2_knowledge 按当前安装的公开 RA2/YR 数据提供，且只返回经审核的数值和前置条件。不要因地图属于 YR 就假设本局开放尤里阵营。每个方案都要先依据 v.faction、available 和当前队列确认生产资格。

## YR 资料与运行支持

单位资料有显式 YR 开关。只有当前房间确认启用尤里复仇时，调用方才传入 `includeYr: true`，并在基础资料上应用 YR 增量；默认关闭可避免本机装有扩展时误改基础版数值。工具只投影审核过的费用、耐久、装甲、视野、科技、前置条件、阵营限制与普通主武器面板。该资料接口不提供规则源码、特殊行为实现或内置 Bot 脚本。房间是否启用尤里复仇、可选国家和单位，应以 `get_game_spec`、`v.faction`、`v.available` 与队列为准。

## 赛后复盘

工具要求显式填写筛选条件时，可设 `player: 0` 查看所有玩家，`kind: "*"` 查看全部类型，`fromTick` 和 `offset` 从 0 开始。只有事件和指令按类型筛选。概览中的 `rejections` 按玩家顺序列出自 `fromTick` 以来的拒单原因和次数。查看拒单细节可设 `section: "events", kind: "rejected"`，按 `sequence` 对照该玩家的指令。

若概览提供 `rejectedOrders`，每位玩家最多列出三类常见拒单，含操作、原因、次数和首次帧，能从采样辨认时附操作单位和目标类型。也可按同一帧、玩家和指令序号将事件与 `commands` 对照，再从 `positions` 查实体。大量 `NO_WEAPON` 需要先核对目标是否在空中。例如火箭飞行兵 `jumpjet` 的 `air` 为真，灰熊坦克 `mtnk` 和美国大兵 `e1` 无法对空，不能仅靠 `armed` 选攻击者。用知识库核对武器的对空、对地能力。

从 `test_bot` 的任一场记录取 `replayId`，调用 `read_ra2_replay`。单挑训练中你是 1 号，对手是 2 号。2v2 组队杯赛训练中你是 1 号，队友是 2 号，对方为 3、4 号。组队杯赛还可从 `list_cup_games` 选正式录像，按每局 `teams` 的顺序确定队伍，前队占 1、2 号，后队占 3、4 号。玩家编号与实际出生点无关。

先用 `section: "overview"` 找资金、供电或兵力开始落后的时段，再用同一 ID 指定 `fromTick` 查看转折前后的记录。需要定位一次损失时可用 `section: "events", player: 1, kind: "unit:destroyed"`。查询出兵时可用 `kind: "production:delivered"`，将 `player` 设为要查看的玩家。类型以结果中的 `availableKinds` 为准。用 `positions` 看不早于指定帧的首个采样点，用 `commands` 核对双方输入。若返回 `nextOffset`，保持其他参数不变并将其传入 `offset` 可读取下一页。

## 编程工具使用顺序

先调用 `get_remaining_time` 获取实际剩余毫秒。用 `get_game_spec` 读取公开接口，开局没有候选时先用 `save_bot` 保存完整初稿。需要具体资料时再调用 `search_ra2_knowledge`。训练通过后及时 `submit_bot` 保底，继续修改时再次验证并提交。训练期间停表，读取录像和思考期间计时。剩余时间不足时可调用 `finalize_bot` 提前交卷。
