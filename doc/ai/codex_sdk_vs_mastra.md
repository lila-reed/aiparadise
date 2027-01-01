# 统一 Agent 接口、Snake01 比赛与 Codex SDK / Mastra 对比

业务代码从 [agent_tools/index.ts](../../server/lilanode/server/scripts/agent_tools/index.ts) 导入统一接口。当前可选择 Mastra 或 Codex。**运行后端决定如何调用模型，比赛服务决定选手可以做什么，QuickJS 裁判决定代码能否运行及比赛结果。** 新游戏优先使用公共接口。只有确实需要文件系统或原生 SDK 事件时才使用下文的独立 Codex 封装。

## 从哪里读代码

| 要改的内容 | 入口和职责 |
| --- | --- |
| 后端契约 | [common/runtime.ts](../../server/lilanode/server/scripts/agent_tools/common/runtime.ts) 中的 `AgentRuntime.createSession` 装配实例，`AgentSession.generate` 执行一项任务 |
| 游戏决策、发言、日常任务 | [common/tasks.ts](../../server/lilanode/server/scripts/agent_tools/common/tasks.ts) 接收已装配的会话，校验业务输出 |
| 模型与账号 | [AgentManager](../../server/lilanode/server/scripts/agent_tools/mastra/agent_manager.ts) 解析角色白名单与模型端点，`getGameAgentInput` 生成可序列化快照，`createGameSession` 在运行时绑定凭据与处理器 |
| 执行后端 | [Mastra 适配器](../../server/lilanode/server/scripts/agent_tools/mastra/runtime.ts) 使用原生流、工具和钩子。[Codex 适配器](../../server/lilanode/server/scripts/agent_tools/codex/runtime.ts) 把结构化决策交给宿主执行 |
| 实验台和比赛 | [AgentLab](../../server/scripts/features/agent_lab/agent_lab.ts) 的 `runAgent` 控制重试、提交状态和事件归档，`createTools` 持有每席独立的工具队列和测试额度，`runCompetition` 从已提交快照启动正式比赛 |
| 历史与回放 | [AgentHistoryStore](../../server/lilanode/server/scripts/sqlite/agent_history_store.ts) 提供可选业务记忆。[AgentWorkspace](../../server/scripts/features/agent_lab/agent_workspace.ts) 和 [MatchArchive](../../server/scripts/features/agent_lab/match_archive.ts) 保存草稿、提交、比赛元数据和回放 |

实验台的共享业务代码仍在 `mastra/` 下，沿用原有模块路径和 HTTP 协议。旧的 `createGameAgent` 只返回原生 Mastra 对象。新增比赛代码使用 `createGameSession`。

## 如何用统一接口

### 1. 装配和调用

下面的 TypeScript 示例以仓库根目录为基准。`runtime` 由可信服务端构造。例如可以传 `createMastraRuntime({ model })`，其中 `model` 是服务端已解析的 Mastra 模型，或传 `createCodexRuntime({ baseUrl, apiKey, model })`，其中 `baseUrl` 不含末尾的 `/responses`。

```ts
import {
  chooseAgentAction, generateAgentSpeech, runAgentTask, type AgentRuntime,
} from './server/lilanode/server/scripts/agent_tools/index.js';

async function play(runtime: AgentRuntime, privateView: string, publicContext: string) {
  const agent = await runtime.createSession({
    id: 'seat-1', name: '一号位', instructions: '只根据当前玩家能看到的局面行动。',
  });
  const action = await chooseAgentAction(agent, {
    privateView,
    legalActions: [
      { id: 'pass', description: '不跟牌' },
      { id: 'play-3', description: '出一张 3' },
    ],
  }, { abortSignal: AbortSignal.timeout(30_000) });

  // 由宿主校验并执行动作。只有规则允许发言时才创建独立的公开会话。
  const speaker = await runtime.createSession({
    id: 'seat-1-public', name: '一号位', instructions: '只谈公开局面，不披露手牌。',
  });
  const speech = await generateAgentSpeech(speaker, {
    persona: '沉稳、惜字如金的棋手', publicContext, maxLength: 40,
  });
  return { action, speech };
}

async function summarize(runtime: AgentRuntime, report: string) {
  const agent = await runtime.createSession({
    id: 'report', name: '记录员', instructions: '只根据输入整理比赛纪要。',
  });
  return runAgentTask(agent, report);
}
```

- `chooseAgentAction` 只返回候选列表中的 ID。调用方从各游戏的私有视角构造输入，等待结果后再次检查局面版本、行动权和合法性。模型超时或返回非法 ID 时由游戏决定兜底动作。此接口尚未自动接管任何现有牌桌。
- `generateAgentSpeech` 校验非空和 UTF-16 长度。比赛、游戏和日常任务均可按需调用。发言权限、频道、公开信息裁剪与发送仍由宿主负责。不要把读过私有信息的历史会话、工具或程序员指令传给发言者。
- `generate(prompt, { abortSignal, prepareStep, onEvent })` 返回 `{ text }`。`prepareStep` 在每一步重新决定 `activeTools` 和 `toolChoice`，可要求调用指定工具或选择 `none`。`onEvent(type, data)` 顺序接收事件，沿用 [实验台协议](../../server/resources/scripts/common/agent_lab_protocol.js)。后端的增量粒度和 Token 统计口径有差异。
- `AgentDefinition` 只包含身份、指令、技能、工具契约和步数。`maxSteps` 默认 10，0 表示不限，比赛使用游戏预设。`AgentBindings` 单独绑定工具函数和倒计时，禁止在构建参数快照里放密钥或可执行函数。

### 2. 配置双后端比赛

普通服务商端点和缺省模型在 [llms.json](../../server/lilanode/server/config/llms.json) 中定义。进入「管理界面 → 模型连接」添加密钥或发起 Codex、[SuperGrok](model_access.md#supergrok-订阅) 设备登录，再在「用户 → 编辑资料」中为 **AI 用户** 保存有序的服务商与模型记录。AI 角色模板只负责角色资料。操作和备份方式见[模型连接与 AI 用户迁移](model_access.md)。

| 后端 | 根据 AI 用户配置依次尝试 |
| --- | --- |
| Mastra | SuperGrok 订阅使用 Chat Completions。普通 API 支持 Chat Completions 或 Anthropic Messages |
| Codex | SuperGrok 订阅和支持 Responses 的 API 连接通过转发器使用。ChatGPT 订阅通过 CLI 登录 |

同一条 API 记录先按添加顺序尝试该服务商的各把密钥，再尝试下一条兼容记录。遇到 SuperGrok 后，后续候选只保留兼容的订阅。若只用某一订阅，给 AI 用户单独绑定该条目。工具状态、倒计时和工作区在同一席位的连接切换过程中保留。

`GET /api/agent-lab/matches` 与 `GET /api/agent-lab/options` 返回每位 AI 用户的可用后端和首选模型 `models`。比赛前端向 `POST /api/agent-lab/matches` 发送有序席位，例如

```json
{
  "configId": "standard",
  "seats": [
    { "aiUserId": 7, "runtime": "mastra" },
    { "aiUserId": 8, "runtime": "codex" }
  ]
}
```

实验台向 `POST /api/agent-lab/runs` 发送 `{ "game": "snake01", "aiUserId": 8, "runtime": "codex" }`。浏览器不能覆盖连接信息。兼容只传 `aiUserIds` 的历史比赛请求，此时依据 [runtime.json](../../server/lilanode/server/config/agents/runtime.json) 的 `agentRuntimes` 用户名映射和当前可用后端选择。未指定时优先 Mastra。旧页面若仍提交订阅编号，应刷新页面。

后台添加的 ChatGPT 订阅使用独立登录目录。原 [codex_accounts.json](../../server/lilanode/server/config/agents/codex_accounts.json) 供[本机管理命令](../../server/lilanode/server/scripts/agent_tools/codex/account_cli.ts)和独立测试使用，设置 `webEnabled: true` 的账户也可在本站分配。本机操作员可在仓库根目录执行 `node --import tsx server/lilanode/server/scripts/agent_tools/codex/account_cli.ts device-login personal`，也可用 `status` 或 `logout` 管理这个本机账号。请保护 `.bin/codex_accounts/`，勿上传或自行添加 `config.toml`。参见 [OpenAI 认证指南](https://developers.openai.com/codex/auth/)。

### 3. 工具、技能与计时

以下第 4 项适用于 Codex 使用普通 API 或 SuperGrok 的情形。SuperGrok 的 OAuth 令牌仅由服务器转发时加入请求，明确的认证失败最多刷新重试一次。ChatGPT 订阅使用原生 CLI 直连，应用层仍控制工具契约、任务步数和超时，但无法保证每一步只有一次上游请求，也不通过转发器限制输出 Token。两种模式都会清理临时工作目录，ChatGPT 订阅的专属登录目录会保留。

以 [tools.json](../../server/lilanode/server/config/agents/tools.json) 为契约源。在 [snake01.json](../../server/lilanode/server/config/agents/games/snake01.json) 的具体预设中开放工具，在 `AgentLab.createTools` 中按 `handler` 绑定实现。工具名与 handler 可以不同，例如 `get_game_spec` 对应 `read_game_spec`。新工具需要同时检查输入、返回值、时限、交卷状态及访问范围。

1. `get_game_spec` 只返回允许阅读的游戏资料。`save_bot` 写整份草稿。`read_bot` 返回源码和哈希，`edit_bot` 以该哈希为前提，只替换一处唯一匹配的原文。两种后端都可局部修改代码，无需授权任意磁盘读写。
2. `test_bot` 按源码哈希复用对照结果。启用测试时，`submit_bot` 只接受已通过评测的当前哈希。`finalize_bot` 确认交卷。正式模拟读取不可变提交并复核哈希。文本回复不能代替提交。
3. Mastra 注册原生 Tool 和 Skill。Codex 把 `skills.json` 中选定的指令内联，借助 `outputSchema` 每步返回形如 `{"next":"get_game_spec","params":{},"reply":""}` 的决策。`final` 保留给终态。宿主检查本步白名单、强制选择、参数及返回值，并把工具结果送到同一个 CLI 线程的下一轮。这里没有部署 MCP 服务。
4. [本机 Responses 转发器](../../server/lilanode/server/scripts/agent_tools/codex/responses_bridge.ts) 只监听回环地址，给每次任务分配随机凭据，每步允许一次上游请求，移除 CLI 原生工具声明并限制输出。服务端保管真实密钥，CLI 使用临时空工作目录和独立 `CODEX_HOME`。单步请求超时默认 120 秒。服务端配置在该供应商禁用思考时映射为 `reasoning.effort = "none"`。详见 [DeepSeek Responses 参数](https://api-docs.deepseek.com/api/create-response/)。
5. 两者使用 [AgentCountdown](../../server/lilanode/server/scripts/agent_tools/mastra/agent_countdown.ts)。获准工具执行和排队期间暂停计时，到期只允许 `allowAfterTimeout` 工具。模型请求和 CLI 启动算工作时间。Mastra 原生技能工具也经过钩子，Codex 的技能随指令发送。两种运行时的步数和实际开销不能直接等同。

### 4. 存储、恢复与隔离

- 比赛使用 `agent_runs`、`agent_run_events` 和 `.bin/snake01_matches/<matchId>/`。快照记录后端，Codex 的 `status` 事件记录临时线程 ID。单次 `generate` 完成或失败后删除 CLI 临时目录，线程 ID 仅供追踪。模型请求重试共享工作区和提交状态。服务器重启后遗留任务按原规则标记中断，尚不恢复到比赛中间步骤。
- 需要连续问答时，调用 `getSqliteManager().agentHistory.withHistory(session, { ownerId, agentId, threadId })`，返回相同的 `AgentSession` 接口。三个标识由可信宿主提供。每次读取最近 10 组成功问答作为上下文，底层 SQLite 保留历史直到 `clear(scope)` 或删除用户。相同范围的并发请求在本进程内被拒绝。可更换后端继续同一业务对话。
- 跨后端记忆保存原始请求和最终文本，不保存工具调用栈。它不具备 Mastra 的语义检索或工作流快照能力。比赛、私有决策和公开发言默认不启用记忆。为不同用户、对局、席位和可见范围分配独立的作用域。

### 5. 为 Claude Code 等新后端增加适配器

1. 在 `agent_tools/<backend>/` 实现 `AgentRuntime`，从公共入口导出工厂。以能力装配为边界，保持请求参数与 SDK 原生对象分离。
2. 选择原生工具回调或受控的结构化决策。执行前检查权限和取消信号，保证计时配对，复用现有处理器。封装层负责转译事件及清理运行资源。
3. 若要参加现有比赛，扩展 `agent_configuration.ts` 的后端枚举与 `AgentManager` 的模型校验、快照和会话工厂分派。明确拒绝不支持的连接或能力，避免静默落到其他后端。
4. 补上无账号测试和真实模型开关，覆盖拒绝未授权工具、取消、过期、错误输出、提交锁定、正式比赛与回放。接入前评估执行环境隔离和可用额度。

## 框架能力对比

**让 Agent 在一个目录里读代码、修改文件、运行测试，可以用 Codex SDK。** 如果任务需要服务端挑选角色和模型、控制工具调用时间、组织多席位比赛并归档结果，沿用 Mastra 和现有 Agent 实验台更合适。

本文对照本仓库安装的 `@openai/codex-sdk` 和 `@openai/codex` 0.173.0、`@mastra/core` 1.87.0。比较范围限于 Node.js 中可调用的接口。独特能力指其中一方直接提供、另一方需要另外集成的能力。统一适配器已接入实验台，下面区分原生 SDK 和宿主提供的能力。

### 两者如何完成同一个任务

以“为贪吃蛇写一个 Bot，验证后提交”为例。

| 任务 | Codex TypeScript SDK | Mastra 与本项目 |
| --- | --- | --- |
| 指定任务执行者 | 选择 CLI 模型、推理强度、工作目录和权限，在本地启动编程 Agent | [AgentManager](../../server/lilanode/server/scripts/agent_tools/mastra/agent_manager.ts) 按角色白名单、服务商和模型组装 Agent，绑定指令和工具 |
| 编写 `bot.js` | 在授权目录中读写文件、运行命令。可从 `file_change`、`command_execution` 获知进度 | 宿主通过 [工具](https://mastra.ai/docs/agents/tools) 暴露允许的操作，能在执行前后校验输入、控制计时和记录提交 |
| 继续上次任务 | 复用 `Thread` 或从本地会话恢复 `threadId` | [Memory](https://mastra.ai/docs/memory/overview) 管理对话历史、工作记忆和检索。工作流也可以从暂停的步骤恢复 |
| 获得可处理的结果 | `outputSchema` 指定 JSON Schema，`finalResponse` 仍为字符串 | [结构化输出](https://mastra.ai/docs/agents/structured-output) 支持用 Zod 等定义结果，程序可读取生成的对象 |
| 安排测试与评审 | 观察事件或等待一轮完成，由宿主启动后续任务 | 可用 [工作流](https://mastra.ai/docs/workflows/control-flow) 规定顺序、分支和并行步骤，或委派给[子 Agent](https://mastra.ai/docs/subagents) |
| 判断正式赛成绩 | 取得待测代码后交给项目评测器 | 现有 [AgentLab](../../server/scripts/features/agent_lab/agent_lab.ts) 调度固定种子测试与比赛，[QuickJS Worker](../../server/scripts/features/agent_lab/snake_bot_worker.mjs) 限制 Bot 的运行时间和内存 |

比赛倒计时、快照回滚、QuickJS 评测和对局回放都是仓库实现的业务能力。现有统一接口为每个席位准备独立工作区，只把候选源码交给现有评测和提交逻辑。CLI 的沙箱约束编程过程，比赛评测器负责执行选手代码和裁定成绩。

## 各自直接提供的能力

### Codex SDK

- **现成的编程执行环境**。TypeScript SDK 启动本机 `codex exec`，通过标准输入和 JSONL 事件交换数据。可直接选择工作目录、额外目录、沙箱、审批策略和搜索模式，沿用 CLI 的工具与配置。详见[对应版本的 SDK 说明](https://github.com/openai/codex/blob/rust-v0.173.0/sdk/typescript/README.md)和[非交互运行说明](https://developers.openai.com/codex/noninteractive/)。
- **可跨进程继续的本地编程会话**。`startThread` 创建线程，`threadSource` 标记来源。新线程在收到 `thread.started` 后才有 ID。保存 ID 后，可在能访问同一份会话文件的环境中用 `resumeThread` 继续。只把 ID 发给另一台机器无法带走历史。[Codex SDK 指南](https://developers.openai.com/codex/sdk/)
- **面向代码操作的事件协议**。消息、命令输出及退出码、文件变更、搜索、MCP 工具调用和计划更新有各自的条目类型。`runStreamed` 按事件传递进度，不保证逐字输出。事件通知适合展示执行过程，需要交互式审批或完整会话管理时可另看 [Codex App Server](https://developers.openai.com/codex/app-server/)。

### Mastra

- **由应用装配 Agent**。应用可以直接注册带 Schema 的 TypeScript 函数、技能、子 Agent 和工具钩子。仓库的 `createGameAgent` 用钩子连接倒计时，`resolveModel` 对接兼容 Chat Completions 和 Anthropic Messages 的服务商。Codex SDK 的 `baseUrl` 不会自动转换这些协议，也不会读取 `llms.json`。[Mastra Agent 指南](https://mastra.ai/docs/agents/overview)
- **显式编排和持久化**。工作流可在指定步骤[暂停并恢复](https://mastra.ai/docs/workflows/suspend-and-resume)，例如等待裁判确认后再开始比赛。记忆可按应用需要配置存储与检索。项目的 `AgentManager` 已初始化 LibSQL 存储，使用记忆仍需给相应 Agent 配置 Memory。
- **评估和可观测性**。可以配置[评分器](https://mastra.ai/docs/evals/overview)评估输出质量，并用[追踪与指标](https://mastra.ai/docs/observability/overview)关联模型请求、工具执行和工作流步骤。仓库中有对应的[封装模块](../../server/lilanode/server/scripts/agent_tools/mastra/wrappers/)，具体功能取决于宿主启用的组件。

### Skill 与 Tool 的兼容范围

Mastra 和 Codex 都支持 [Agent Skills](https://agentskills.io/specification) 中的 `SKILL.md`，包括 YAML 元数据和 Markdown 指令。两者的发现路径和加载机制见 [Mastra Skills](https://mastra.ai/docs/skills) 和 [Codex Skills](https://developers.openai.com/codex/skills/)。项目目前复用内联内容，没有自动复制技能目录或执行配套脚本。

Mastra 支持在进程内绑定 `createTool`。Codex TypeScript SDK 主要提供 CLI 会话与事件，观察事件并不能抢在操作前批准它。两边都可以通过 [MCP](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) 共享外部服务。比赛采用上述宿主决策循环，以便在调用前检查权限、暂停计时并限定请求次数。

## 使用独立 Codex SDK 封装

入口为 [codex/index.ts](../../server/lilanode/server/scripts/agent_tools/codex/index.ts)。`@openai/codex-sdk` 0.173.0 只导出 ESM 入口，封装内部使用动态导入，可在 `main.js` 的 `tsx/cjs` 环境加载。新环境需安装 SDK 和对应平台的 CLI 二进制依赖。

| 接口 | 返回与用途 |
| --- | --- |
| `await createCodex(client)` | 原生 `Codex`，可自行调用 `startThread` 和 `resumeThread`，保留 SDK 默认行为 |
| `await openCodexThread({ client, thread, threadId })` | 原生 `Thread`，省略 `threadId` 时新建。可直接调用 `run` 或 `runStreamed` |
| `await runCodexTurn(thread, input, { turn, onEvent })` | 在已有线程执行一轮，逐个等待事件回调，返回汇总结果 |
| `await runCodex(input, { client, thread, threadId, turn, onEvent })` | 打开线程并执行一轮。只需一次调用时可只传 `input` |

`client`、`thread` 和 `turn` 分别沿用 SDK 的 `CodexOptions`、`ThreadOptions` 和 `TurnOptions`。`openCodexThread` 与 `runCodex` 默认设置 `sandboxMode: 'read-only'`、`approvalPolicy: 'never'`。后者表示不发起审批请求。写入任务可在受控目录显式选择 `workspace-write`。原生客户端直接创建的线程使用自身设置。

### 单轮执行、进度和跨进程续接

在仓库根目录使用 CommonJS 调用。示例会执行两轮 Codex 任务，期间可能有多次模型请求。若工作目录是独立的非 Git 目录，可在确认目录可信后设置 `thread.skipGitRepoCheck: true`。

```js
require('tsx/cjs');
const { runCodex } = require('./server/lilanode/server/scripts/agent_tools/codex/index.ts');

async function reviewBot() {
  const thread = { workingDirectory: process.cwd(), webSearchMode: 'disabled' };
  const first = await runCodex('阅读 snake01 规则，列出一个 Bot 可能撞墙的场景。', {
    thread,
    turn: { signal: AbortSignal.timeout(90_000) },
    onEvent(event) {
      if (event.type === 'item.completed') console.log(event.item.type);
    },
  });
  console.log(first.finalResponse);
  const second = await runCodex('把上面的场景写成一条测试建议。', {
    thread,
    threadId: first.threadId,
    turn: {
      signal: AbortSignal.timeout(90_000),
      outputSchema: {
        type: 'object',
        properties: { suggestion: { type: 'string' } },
        required: ['suggestion'],
        additionalProperties: false,
      },
    },
  });
  return JSON.parse(second.finalResponse);
}

reviewBot().then(console.log).catch(console.error);
```

两个便捷执行接口都只消费一次流。`items` 包含全部 `item.completed` 条目，`finalResponse` 取最后一条 `agent_message`，`usage` 保留 CLI 的 `turn.completed` 统计，`threadId` 用于下一轮。本地跨进程测试中观察到恢复后用量包含前一轮，汇总时要避免重复累计。业务写入前应再校验解析后的数据。

`turn.failed`、缺少完成事件、取消、SDK 异常或回调抛错都会使调用失败。单个 `item.type === 'error'` 可能只是提示。需要自行处理全部事件或提前停止消费时，可以直接使用原生流。见 [SDK 的线程实现](https://github.com/openai/codex/blob/rust-v0.173.0/sdk/typescript/src/thread.ts)。

### 原生流和图片输入

下面是 TypeScript 模块中的示例，图片路径由调用方提供。

```ts
import { openCodexThread } from './server/lilanode/server/scripts/agent_tools/codex/index.js';

async function inspectBoard(imagePath: string) {
  const thread = await openCodexThread();
  const { events } = await thread.runStreamed([
    { type: 'text', text: '说明图中蛇头附近的障碍。' },
    { type: 'local_image', path: imagePath },
  ]);
  for await (const event of events) {
    if (event.type === 'turn.failed') throw new Error(event.error.message);
    if (event.type === 'item.completed' && event.item.type === 'agent_message') {
      console.log(event.item.text);
    }
  }
}
```

### 认证和进程配置

- 省略密钥时由 CLI 使用已有认证。可以先执行 `codex login`，用 `codex login status` 确认。若只安装了仓库依赖，可用 `node node_modules/@openai/codex/bin/codex.js login`。也可仅为相应调用设置 `CODEX_API_KEY`。详见[认证指南](https://developers.openai.com/codex/auth/)和[非交互认证说明](https://developers.openai.com/codex/noninteractive/)。
- 独立调用可由可信宿主显式提供 `client: { apiKey }`。网站的模型凭据只在服务端按用户记录解析，禁止写入快照、命令行或日志。
- 省略 `client.env` 时 CLI 会继承宿主环境。提供该字段会替换继承环境，需按部署保留必要的系统变量和 `CODEX_HOME`。`config` 是结构化配置，`configOverrides` 是原始 TOML 覆盖项，优先级依次升高，SDK 管理的 `baseUrl` 和线程选项最后生效。详见[对应版本的进程启动代码](https://github.com/openai/codex/blob/rust-v0.173.0/sdk/typescript/src/exec.ts)。
- 服务端应控制可执行文件路径、工作目录、凭据来源、模型端点、CLI 配置以及会话归属。避免直接接受来自浏览器的完整配置或转发原始事件。提示词、命令输出与文件内容可能含有私密数据。

## 统一接口的验证

在仓库根目录用 PowerShell 运行，正常回归无需模型账号。请在独立测试进程里运行比赛测试，它使用内存数据库和临时配置，工作区及回放仍保存在 `.bin/snake01_matches/`，不会出现在正常服务的用户历史中。

```powershell
$node = 'node.exe'
& $node --import tsx --test server/scripts/test/agent_runtime_test.ts server/scripts/test/agent_tasks_test.ts server/scripts/test/agent_runtime_match_test.ts server/scripts/test/codex_account_cli_test.ts
& $node node_modules/typescript/bin/tsc --noEmit -p server/scripts/tsconfig.json
```

[双席位测试](../../server/scripts/test/agent_runtime_match_test.ts) 走登录后的 HTTP 实验台接口。默认模式使用真实 Mastra 和 Codex CLI，由本机模拟模型返回固定动作。测试先让第一个模型的两把密钥均失败，第二个模型的第一把密钥失败，再通过下一把密钥完成任务。两个席位都必须读规则、保存、局部编辑、通过一局固定种子对照、按新哈希提交并交卷。正式比赛使用独立 QuickJS 实例，断言没有 Bot 执行错误，再下载回放并逐回合播放至结束。

真实模型验收使用两个临时 AI 用户和同一把 DeepSeek 密钥，分别经过 Chat Completions 和 Responses。每席最多 8 步、150 秒工作时间，关闭实验台的请求重试及赛前胜率门槛。真实调用会消耗额度。以下两种比赛测试都需在测试进程中单独提供 `AGENT_MATCH_TEST_KEY`，用于写入临时内存库。网站服务不会读取这个测试变量。

```powershell
$node = 'node.exe'
$env:AGENT_MATCH_LIVE = '1'
try {
  & $node --import tsx --test server/scripts/test/agent_runtime_match_test.ts
} finally {
  Remove-Item Env:AGENT_MATCH_LIVE, Env:AGENT_MATCH_TEST_KEY
}
```

本次验证中，两个后端都通过 `deepseek-flash` 实际完成了读规则、保存、提交和交卷。复测对局成功回放 252 回合。比赛种子随机，回合数与胜负不作为验收条件。开发时曾观察到兼容端点在一个 CLI 回合里反复调用未注册工具，因此要保留单步请求上限和结构化决策校验。

### DeepSeek 与 Codex 订阅同台测试

在已登录订阅账户的服务器本机运行。以下命令会消耗 DeepSeek API 额度和所选订阅的 Codex 额度。测试进程只将指定本机账户绑定到内存库中的临时 AI 用户，不修改网站的模型分配。两个席位各有 8 步和 150 秒工作时间，关闭赛前胜率门槛。用例核对服务商和订阅 ID，要求双方完成保存、提交及交卷，并执行正式比赛和回放。

订阅适配器使用 CLI 的默认官方地址，固定 ChatGPT 认证，指定 `requires_openai_auth = true`、`supports_websockets = false`。本机实测默认传输会在每个新进程中反复重连，导致单步超过 120 秒。直接使用 HTTP 流可避免这段等待。不要给此配置添加 API 密钥或第三方地址。参见 [Codex 服务商配置](https://developers.openai.com/codex/config-reference/)。

```powershell
$env:AGENT_MATCH_LIVE = '1'
$env:AGENT_MATCH_SUBSCRIPTION = 'personal'
try {
  & node.exe --import tsx --test server/scripts/test/agent_runtime_match_test.ts
} finally {
  Remove-Item Env:AGENT_MATCH_LIVE, Env:AGENT_MATCH_SUBSCRIPTION, Env:AGENT_MATCH_TEST_KEY
}
```

### 单独验证订阅账户

完成独立 CLI 登录并在本机 `codex_accounts.json` 的 `allowedUserIds` 中配置测试用户编号后，可以显式开启[真实订阅测试](../../server/scripts/test/codex_account_cli_test.ts)。下面的用户 ID 需要与配置中的授权记录一致。测试会通过统一接口发送简短请求，消耗所选订阅的 Codex 额度。它与上面的 DeepSeek 双席位 API 测试相互独立。

```powershell
$env:CODEX_SUBSCRIPTION_TEST = 'personal'
$env:CODEX_SUBSCRIPTION_OWNER = '42'
try {
  & node.exe --import tsx --test server/scripts/test/codex_account_cli_test.ts
} finally {
  Remove-Item Env:CODEX_SUBSCRIPTION_TEST, Env:CODEX_SUBSCRIPTION_OWNER
}
```

## 原生 Codex 封装的独立验证

在仓库根目录运行 PowerShell。默认只跑离线测试。

```powershell
$node = 'node.exe'
& $node --import tsx --test server/scripts/test/codex_sdk_test.ts server/scripts/test/codex_cli_test.ts
& $node node_modules/typescript/bin/tsc --noEmit -p server/scripts/tsconfig.json
```

[单元测试](../../server/scripts/test/codex_sdk_test.ts)覆盖原生线程、图文输入、事件、错误和取消。[CLI 集成测试](../../server/scripts/test/codex_cli_test.ts)使用临时 `CODEX_HOME`、随机测试密钥与回环地址上的模拟 Responses 服务，验证真实 CLI 能在两个进程之间恢复上下文并传递 Schema。该测试需要平台 CLI，无需账号。

完成登录或密钥配置后，可单独启用真实账号测试。它在空的临时工作目录中执行两轮请求，使用当前 CLI 账号和模型，可能消耗额度并在当前 Codex 会话目录留下测试记录。可通过 `CODEX_TEST_MODEL` 指定模型。

```powershell
$node = 'node.exe'
$env:CODEX_LIVE_TEST = '1'
try {
  & $node --import tsx --test --test-name-pattern '真实账号' server/scripts/test/codex_cli_test.ts
} finally {
  Remove-Item Env:CODEX_LIVE_TEST
}
```
