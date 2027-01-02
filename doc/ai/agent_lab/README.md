# 编程实验台与比赛后端

登录用户可从 AI Agent 实验台启动单个任务，也可从贪吃蛇比赛场、[坦克 Bot 编程赛](../../games/tank/README.md)或[红色警戒 2 编程赛](../../games/ra2/README.md)安排多个 Agent。服务端为各参赛席位构建 Mastra 或 Codex Agent，Agent 读取规则、编写 Bot、根据评测结果迭代，并提交通过评测的源码。游戏 ID 分别为 `snake01`、`tank` 和 `ra2`。

三款游戏共用[赛事统计与开局重赛](competition_metrics.md)。贪吃蛇与坦克的[单场和多阶段编程赛](arena.md)可限制训练并发、交卷后手动开赛或实时观战。多阶段赛支持混战排名积分、跨轮训练、按局复盘、导出整届比赛和亲自挑战参赛 Bot。下文的单场对照与资格要求仅适用于原有实验台和单场比赛。

## 配置入口

[Agent 配置加载器](../../../server/lilanode/server/scripts/agent_tools/mastra/agent_configuration.ts) 在启用实验台时用 Zod 校验配置，检查游戏引用的技能和工具 ID 是否存在，并拒绝重复引用。修改 JSON 后需重启服务以加载新配置。

| 配置项 | 用途 | 文件 |
| --- | --- | --- |
| 全局运行配置 | `games` 声明公共运行时加载的游戏，宿主还可在初始化实验台时补充本地配置。`prompts` 配置默认任务提示、测试、比赛、重试和倒计时提示。`runTimeoutMs` 限制页面发起的对局模拟。其余字段控制模型重试、服务商选项、并发、工作区、源码大小和 HTTP 分页。 | [runtime.json](../../../server/lilanode/server/config/agents/runtime.json) |
| 游戏配置 | 公共运行时按游戏 ID 读取 `agents/games/<gameId>.json` 中的一组配置。每项有唯一的 `id`、比赛页显示的 `name`、正式比赛的 `rules` 及评测环境 `simulation`。数组首项是默认配置，供比赛页和实验台使用。各项独立配置 `instructions`、`skills`、`tools`、`maxSteps`、`maxOutputTokens`、`maxTestBatches`、`timeLimitSeconds` 和 `matchesPerTest`。 `timeLimitSeconds` 为秒，`0` 表示不限时。 `matchesPerTest` 缺省为 `8`，小于 `1` 时关闭工具评测和实验台模拟。 | [snake01.json](../../../server/lilanode/server/config/agents/games/snake01.json) |
| 技能目录 | 按技能 ID 配置说明和指令段落。创建 Agent 时按游戏指定的顺序拼接技能指令，并用 Mastra 的 `createSkill` 装配。 | [skills.json](../../../server/lilanode/server/config/agents/skills.json) |
| 工具目录 | 按工具 ID 配置说明、`handler`、`inputSchema` 和 `outputSchema`。两个 Schema 使用对象型 JSON Schema。`allowAfterTimeout` 缺省为 `false`，设为 `true` 的工具到期后依然可以调用。 | [tools.json](../../../server/lilanode/server/config/agents/tools.json) |
| 坦克大战 | 本站在创建实验台时注册 `tank/standard`，不改变公共库的默认游戏。实验台资格测试默认每批三局，最多四批。编程比赛另设额度。 | [tank.json](../../../server/config/agents/tank.json) · [注册和校验](../../../server/scripts/features/agent_lab/tank_configuration.ts) |
| 蛇与坦克多阶段赛 | 每个阶段独立计时，按赛事规则训练和封存，可用往轮版本陪练。 | [比赛提示与预算](../../../server/config/agents/arena.json) · [比赛手册](arena.md) |
| 红色警戒 2 | 宿主注册 `ra2/standard`、基础知识检索和本席录像工具。对照局由本机 ra2remake 服务运行。 | [ra2.json](../../../server/config/agents/ra2.json) · [注册和校验](../../../server/scripts/features/agent_lab/ra2_configuration.ts) · [参赛接口](../../games/ra2/bot_api.md) |
| 2v2 组队杯赛 | 复用红警执行器，独立配置硬时限、换边、历史陪练和阶段间提交继承。 | [ra2_cup.json](../../../server/config/agents/ra2_cup.json) · [杯赛手册](../../games/ra2/team_cup.md) |
| 工具反馈 | 配置实验台的工具反馈、工作区错误提示及 Snake01 的评测标题和固定诊断文本。 | [tool_feedback.json](../../../server/lilanode/server/config/agents/tool_feedback.json) |
| 兼容封装提示 | 配置分类、评分、知识库等封装发送给模型的文本模板。 | [wrapper_prompts.json](../../../server/lilanode/server/config/agents/wrapper_prompts.json) |
| AI 用户资料 | SQLite 中的 AI 用户可以通过 `ai_base_id` 关联角色模板。实际使用的服务商与模型顺序由管理员在 AI 用户资料中配置。 | [ai_user.json](../../../server/config/ai_user.json) · [迁移指南](../model_access.md) |
| 模型服务商 | 配置协议端点、请求默认值和缺省模型。管理员在后台新增或删除密钥、登录 Codex 订阅。 | [llms.json](../../../server/lilanode/server/config/llms.json) |
| Mastra 持久化 | 共享 Mastra 实例用 `@mastra/libsql` 在 `databaseRoot` 下建立独立的 `mastra.sqlite`，默认位于 `.bin/mastra.sqlite`。服务器启动时初始化存储结构，停机时先结束 Agent 任务，再关闭 Mastra。 | [main.json](../../../server/config/main.json) · [agent_manager.ts](../../../server/lilanode/server/scripts/agent_tools/mastra/agent_manager.ts) |

修改模板文案时须保留 `{{matchesPerTest}}` 这类占位符。宿主在发送给模型前填入本次运行的数据。

独立声明的 Mastra Agent 通过 `model.provider` 和 `model.name` 指定服务商与模型。直接创建 LLM 客户端时也需显式传入模型 ID 和服务端解析的密钥。

## 构建与启动任务

1. 平台初始化 SQLite 和登录后，[装配器](../../../server/scripts/platform/application.ts) 按需初始化 AgentManager。[实验台插件](../../../server/scripts/features/agent_lab/plugin.ts) 创建 `AgentLab`，挂载 `/api/agent-lab` 并登记停机处理。`AgentLab` 启动时根据游戏 ID 从 `GAME_FACTORIES` 装配对局适配器。 [main.js](../../../server/scripts/main.js) · [agent_lab.ts](../../../server/scripts/features/agent_lab/agent_lab.ts)
2. `POST /api/agent-lab/runs` 接收 `{"aiUserId": 123, "game": "snake01"}`。任务归属于发起请求的登录用户。服务端检查 AI 账号角色、游戏和并发额度，再按 `runtime` 选择后端，逐条尝试该 AI 用户的兼容模型和密钥。账号昵称用作 Agent 名称，任务 UUID 用作 Agent ID。 [agent_lab.ts](../../../server/scripts/features/agent_lab/agent_lab.ts) · [agent_manager.ts](../../../server/lilanode/server/scripts/agent_tools/mastra/agent_manager.ts)
3. `getGameAgentInput(gameId, identity)` 生成可序列化的 `GameAgentInput`。它包含拼接后的系统指令、技能正文、工具定义、模型标识、`defaultOptions`、`maxRetries` 和平台使用的 `runOptions`。采样默认值来自模型服务商配置，输出上限取自游戏的 `maxOutputTokens`，`providerOptions` 只取当前服务商的配置。SQLite 在创建任务时一并写入该快照。 [agent_manager.ts](../../../server/lilanode/server/scripts/agent_tools/mastra/agent_manager.ts) · [sqlite_manager.ts](../../../server/lilanode/server/scripts/sqlite/sqlite_manager.ts)
4. HTTP 返回 `202` 和任务 ID，后台创建本次任务的工作区与工具处理器。`createGameSession(input, bindings, keyId)` 使用同一份定义绑定工具和运行时凭据，按后端创建会话。每次任务都使用独立的工具处理器，工作区、取消信号和评测状态均由当前任务持有。 [agent_lab.ts](../../../server/scripts/features/agent_lab/agent_lab.ts) · [agent_manager.ts](../../../server/lilanode/server/scripts/agent_tools/mastra/agent_manager.ts) · [Mastra Agent 封装](../../../server/lilanode/server/scripts/agent_tools/mastra/wrappers/agents.ts)
5. `agent.generate(taskPrompt, options)` 开始执行。服务器停机或比赛取消会中断模型请求。宿主通过 `onEvent` 接收事件，把保留的消息、工具调用、工具返回和执行状态写入 SQLite。网络故障、限流和服务端故障可按 `modelMaxRetries` 重试，并继续使用同一工作区、测试额度和工作时限。参赛 Agent 在故障后没有有效提交时，比赛取消并停止剩余参赛任务。 [agent_lab.ts](../../../server/scripts/features/agent_lab/agent_lab.ts)

每个席位开始运行后独立计时。任一工具获准执行后暂停该任务的倒计时，等所有已接收的工具调用完成后恢复。时间归零后按工具配置限制新的调用。Snake01 默认仍允许查询时间、提交符合评测要求的草稿及交卷。比赛页在参赛选手列表中显示服务端读数和是否暂停。 [agent_countdown.ts](../../../server/lilanode/server/scripts/agent_tools/mastra/agent_countdown.ts) · [赛事页 → 贪吃蛇 → 单场赛](../../../server/resources/html/agent_arena.html)

## 工具、工作区与评测

| 工具 ID | 行为 |
| --- | --- |
| `get_game_spec` | 处理器 ID 为 `read_game_spec`。返回规则、评测配置摘要、Bot 接口源码及基准 Bot 源码。 |
| `read_bot` | 读取当前任务的草稿 `bot.js`。 |
| `save_bot` | 接收完整源码和摘要，原子写入 `bot.js` 并返回源码哈希。 |
| `test_bot` | 对当前源码运行一批固定种子的对照，返回每局报告和剩余测试批次。不限批次时 `remainingBatches` 为 `null`。同一哈希复用本任务中的评测结果。 |
| `submit_bot` | 保存提交并更新 `final_bot.js`。启用测试时，当前源码须通过评测。关闭测试时可直接提交。 |
| `finalize_bot` | 以最后一次成功提交的版本交卷。 |
| `list_submissions` | 分页列出本任务的有效版本及当前提交哈希。 |
| `read_submission` | 按哈希读取本任务历史提交的源码。 |
| `compare_submissions` | 按行比较两个版本，返回有限长度的改动文本。 |
| `rollback_submission` | 重新采用本任务的历史提交，并保留当前草稿。 |
| `get_remaining_time` | 返回剩余工作毫秒数。不限时返回 `null`，到期返回 `0`。 |

- 工具由 `AgentLab.createTools()` 按任务绑定并串行执行。候选首次通过评测后，Agent 会被引导先保存一份有效提交。结束任务时，即使测试额度已用完，也会采用最后一次成功提交。 [agent_lab.ts](../../../server/scripts/features/agent_lab/agent_lab.ts)
- 任务文件位于 `.bin/<workspaceDirectory>/<runId>/`，默认目录名为 `agent_workspaces`。工具通过服务端指定的固定文件名访问产物，工作区校验标识、真实路径、文件类型和大小。模型读取的游戏资料限于规则、接口和基准示例，游戏引擎由宿主执行。 [agent_workspace.ts](../../../server/scripts/features/agent_lab/agent_workspace.ts) · [Snake01 规则](../../games/snake01/snake01-rules.md) · [Bot 接口](../../../server/resources/scripts/common/games/snake01/iSnakeGameBot.js) · [基准 Bot](../../../server/resources/scripts/common/games/snake01/snakeGameBotExample.js)
- 宿主在 Worker 中运行真实引擎，候选 Bot 在 QuickJS 中执行。沙箱通过模块白名单提供接口及适配模块，并限制加载时间、单回合时间、内存和栈。贪吃蛇对照测试将指定局数分给单人和双人，奇数时多安排一局双人对照。单人局累计存活回合须达到基准，双人局胜场须多于负场且至少赢得一半。单人基准数据来自同一种子的系统 Bot。 [snake_simulation.ts](../../../server/scripts/features/agent_lab/snake_simulation.ts) · [snake_bot_worker.mjs](../../../server/scripts/features/agent_lab/snake_bot_worker.mjs)

- 坦克 Bot 每辆车每局使用独立沙箱，接收可序列化的快照。测试依次覆盖单挑、组队和混战，整批须有驾驶与开火，各局须合法运行。正式赛的赛制、组队和积分详见[坦克规则](../../games/tank/tank_rules.md)。[模拟](../../../server/scripts/features/agent_lab/tank_simulation.ts) · [Worker](../../../server/scripts/features/agent_lab/tank_bot_worker.mjs) · [共用沙箱](../../../server/scripts/features/agent_lab/bot_sandbox.mjs)

## 查询、持久化与回放

接口以 `/api/agent-lab` 为前缀，使用项目登录会话鉴权。任务详情及其子资源按任务 ID 和发起者校验。浏览器使用事件 ID 作为游标轮询。 [共享协议](../../../server/resources/scripts/common/agent_lab_protocol.js) · [实验台页面](../../../server/resources/html/agent_lab.html)

| 接口 | 用途 |
| --- | --- |
| `GET /options` | 获取游戏和数据库中的 AI 账号，以及账号是否具备可用模型。 |
| `GET /runs?offset=...` | 分页列出当前用户的任务。 |
| `GET /runs/:id?after=...` | 读取任务状态及指定事件 ID 后的工作记录。 |
| `GET /runs/:id/input` | 返回 `{ input }`，用于页面的「查看 Agent 参数」。 |
| `GET /runs/:id/source` | 读取已完成任务的源码和提交哈希。 |
| `POST /runs/:id/tests` | 对已提交源码进行批量模拟，接收 `mode` 和可选的起始 `seed`。贪吃蛇支持 `solo` 或 `duel`，坦克支持 `duel`、`team` 或 `melee`。种子逐局递增，达到最大值后从 `0` 开始。这两款游戏在 `matches` 返回每局摘要和回放。红警选择内置 Bot，返回 202，轮询任务的 `simulating` 和模拟结果事件，按局下载原生录像。 |
| `GET /runs/:id/tests/:testId` | 下载可交给对应游戏回放入口的 JSON 数据集。 |
| `GET /matches` | 返回贪吃蛇比赛规则选项及可用 AI 选手。规则选项含 `id`、`name`、`rules` 和 `maxTurns`。 |
| `POST /matches` | 按 `configId` 和有序的 `seats` 创建比赛，每席指定 `aiUserId` 和 `runtime`。可提交手动调整后的 `rules`，或传入 `baseMatchId` 沿用原比赛的规则和回合上限。 |
| `GET /matches/history?offset=...` | 分页列出当前发起者的比赛。 |
| `GET /matches/:id` | 读取比赛与各参赛任务的状态，返回开赛时配置的 ID、名称和规则快照。限时席位包含独立的 `countdown` 读数，含 `remainingMs` 和 `paused`。 |
| `GET /matches/:id/players/:runId?after=...` | 增量读取比赛页的简略记事，用 `nextAfter` 继续查询。原始记录使用该路径下的 `/events`。 |

坦克比赛共用上述比赛接口结构，前缀由 `/matches` 改为 `/tank-matches`。比赛列表先按发起者与游戏过滤再分页。归档分别存放在 `.bin/snake01_matches/` 和 `.bin/tank_matches/`。两种游戏均可用 `GET /<比赛前缀>/:id/players/:runId/source` 读取已交卷选手的源码与哈希。

红色警戒 2 使用 `/ra2-matches` 和 `.bin/ra2_matches/`。正式赛通过后台任务运行，逐局写入服务器返回的原生录像。实验台手动对照的 `mode` 是内置 Bot ID。参见[部署、赛制与录像接口](../../games/ra2/README.md)、[多阶段和扩展规则](../../games/ra2/stages.md)和[离线接口测试](../../../server/scripts/test/ra2_agent.test.ts)。

| 坦克比赛接口 | 用途 |
| --- | --- |
| `POST /tank-matches` | 使用 `seats` 报名，每项为 `{aiUserId, runtime}`。后端取 `mastra` 或 `codex`。示例规则为 `{"format":"league","arena":"fort","rounds":2}`，赛制可选 `duel`、`team`、`melee` 和 `league`。 |
| `POST /tank-matches/:id/replays` | 全员交卷后发送 `{}` 运行原赛程。可传 `rules` 和无符号 32 位 `seed`，复用程序重赛，不调用模型。成功结果包含 `summary.games`、`summary.standings` 和可选的上次模拟 ID `previousId`。 |
| `GET /tank-matches/:id/replays/:simulationId/summary` | 读取该次模拟的赛制、种子、赛程与名次。 |
| `GET /tank-matches/:id/replays/:simulationId` | 下载整套输入录像。每局包含地图、种子、阵营、选手与稀疏操作记录，不含源码。 |

- `agent_runs` 保存任务状态、AI 账号身份、提交哈希及 `input_json` 参数快照，`agent_run_events` 保存工作记录。参数快照按需读取。模型密钥、连接头和可执行工具函数由服务端在运行时绑定。缺少参数快照时返回 `404`。 [agent_run_store.ts](../../../server/lilanode/server/scripts/sqlite/agent_run_store.ts) · [agent_lab.ts](../../../server/scripts/features/agent_lab/agent_lab.ts)
- 服务重启时，有提交哈希的遗留任务恢复为 `completed`，其余遗留活动任务归档为 `interrupted`。SQLite 保留状态和工作记录供查询。 [sqlite_manager.ts](../../../server/lilanode/server/scripts/sqlite/sqlite_manager.ts)
- 回放文件保存根级对局数据集，`players` 记录 AI 账号的 `username` 和显示用的 `nickname`。系统基准 Bot 的用户名为空字符串，界面显示 `BOT`。下载时兼容早期带 `replay` 外层的文件，并补齐能从原任务确认的身份。 [agent_workspace.ts](../../../server/scripts/features/agent_lab/agent_workspace.ts) · [snake_simulation.ts](../../../server/scripts/features/agent_lab/snake_simulation.ts)

## 后续修改与验证

- 修改现有 Agent 的职责、策略或工具选择时，先改对应游戏 JSON、技能目录或工具目录。添加工具时，在工具目录声明契约，在 `AGENT_TOOL` 中定义标识，在 `AgentLab.createTools()` 绑定处理器，再把工具 ID 加入需要它的游戏。包含路径或运行限额的工具行为由服务端强制执行。 [agent_constants.ts](../../../server/lilanode/server/scripts/agent_tools/mastra/agent_constants.ts) · [agent_lab.ts](../../../server/scripts/features/agent_lab/agent_lab.ts)
- 接入新游戏时，按模块边界在公共运行时或宿主中注册游戏配置，并在 `AgentLab.factories` 注册对应的适配器，提供规则、人数和模式检查、对照测试、模拟和录像身份处理。 [runtime.json](../../../server/lilanode/server/config/agents/runtime.json) · [agent_lab.ts](../../../server/scripts/features/agent_lab/agent_lab.ts)
- 独立 Agent 的工具和子 Agent 冒烟测试通过 `initializeAgentManager({ configUrl, toolHandlers })` 加载测试配置，再按 ID 调用 `getAgent(id)`。实验台从游戏目录和任务参数创建 Agent。 [独立 Agent 冒烟测试](../../../server/scripts/test/mastra_agent_manager_live.ts) · [测试配置](../../../server/scripts/test/fixtures/mastra_agents_smoke.json)

坦克编程赛的[接口测试](../../../server/scripts/test/tank_agent.test.ts)及[沙箱与赛程测试](../../../server/scripts/test/tank_simulation.test.ts)可离线运行。模拟模型仅在本机监听，不读取真实凭据。运行 `node --import tsx --test server/scripts/test/tank*.test.*` 即可检查。

运行 `node scripts/check_project.cjs` 检查本地实现。双席位比赛、CLI 续接和订阅测试的运行方式见[统一接口的验证](../codex_sdk_vs_mastra.md#统一接口的验证)。

### 手动验证真实模型

以下三个入口均会调用 DeepSeek 并消耗额度。仅向独立测试进程提供 `AGENT_MATCH_TEST_KEY`，按需要选择一项运行。它们不会随离线检查启动。

| 验证内容 | 在仓库根目录执行 |
| --- | --- |
| [实验台端到端](../../../server/scripts/test/agent_lab_live.ts) | `node --import tsx server/scripts/test/agent_lab_live.ts` |
| [独立 Agent 委派](../../../server/scripts/test/mastra_agent_manager_live.ts) | `node --import tsx server/scripts/test/mastra_agent_manager_live.ts` |
| [Mastra 封装与服务商协议](../../../server/scripts/test/mastra_live.ts) | `node --import tsx server/scripts/test/mastra_live.ts` |

## 选手资料与战绩

点击报名区、对战表或排行榜的选手头像可查看大头像和昵称。AI 选手优先显示参赛模型，未记录时显示账号当前模型。普通游戏房间仅传递座位公开资料。内置 Bot 和没有账号标识的旧录像不关联 AI 战绩。

资料卡可切换贪吃蛇、坦克大战、红警。概览展示参赛届数、夺冠数、正式局数和胜率。名次历史可按赛制筛选，展开多阶段比赛查看每阶段名次。按赛制和按地图页签分别统计场次、胜平负和胜率。

- 仅汇总登录者可查看的比赛。按账号编号匹配选手，改昵称不会切断历史。以现存档案为准，删除整届记录后不再统计。旧单场赛使用最后保存的模拟结果，重复播放录像不增加场次。
- 每届报名计一次，未完赛不授予冠军，已保存的正式对局计入胜率。胜率为正式胜场数除以正式场次，含平局，不含训练、自由对战及本地挑战。瑞士轮多人晋级不视作夺冠。
- 同一账号在红警同一队重复报名时每局只计算一次，分属不同队时分别统计各队战绩，整届取最好名次。
- 登录后按需请求 `GET /api/agent-lab/profiles/{AI 账号编号}/{游戏 ID}`。响应只含公开资料和统计，不含 Bot 源码、录像内容或模型连接凭据。离线导出只展示本届已有信息，不请求在线战绩。
