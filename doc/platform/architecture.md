# 架构与插件开发

[文档导航](../README.md) · [HTTP 接口](server-http-request.md) · [仓库约定](../../AGENTS.md)

## 按需启用

编辑 [server/config/main.json](../../server/config/main.json) 中的 `disabledPlugins`，重启后生效。空数组或省略该字段表示全部启用。下面的配置保留所有普通游戏、账单、登录与资料管理，关闭 AI 相关入口。

```json
{
  "disabledPlugins": ["ai_user", "model_admin", "llm_chat", "agent_lab"]
}
```

只替换该字段，保留文件中的其他配置。启动日志会列出启用的插件。未登记的名称、重复名称、相交的接口前缀和与账号路由冲突的路径都会阻止启动。

| 插件 | 入口或作用 | 实现 |
|---|---|---|
| `snake01` | 双人贪吃蛇和本地回放 | [浏览器](../../server/resources/scripts/browser/games/snake01/) |
| `tank` | 坦克大战本地人机、多人同屏、Bot 对战和回放 | [浏览器](../../server/resources/scripts/browser/games/tank/) · [规则与赛制](../games/tank/README.md) |
| `poker` | 扑克牌室与 `/api/poker/rooms` | [房间](../../server/scripts/game/poker/) |
| `mahjong` | 麻将牌室与 `/api/mahjong/rooms` | [房间](../../server/scripts/game/mahjong/) |
| `board` | 弈林棋馆的七种棋、多人跳棋与观战房间 `/api/board/rooms` | [房间和 Bot 工作线程](../../server/scripts/game/board/) · [棋规与回放](../games/board/board.md) |
| `deduction` | 推理圆桌与 `/api/deduction/rooms`，启用 `ai_user` 时可添加 AI 账号 | [房间](../../server/scripts/game/deduction/) · [AI 参赛](../games/deduction/ai-players.md) |
| `interaction` | 互动派对与 `/api/interaction/rooms`，启用 `ai_user` 时可添加 AI 账号 | [房间](../../server/scripts/game/interaction/) · [AI 参赛](../games/interaction/interaction-rules.md#ai-用户参赛) |
| `bill` | 浏览器本地账单分析 | [浏览器](../../server/resources/scripts/browser/apps/bill/) |
| `ai_user` | [AI 列表](../../server/resources/html/ai_users.html)与 `/api/manager/ai-users`，公开浏览资料，仅管理员可创建角色 | [角色管理](../../server/scripts/ai_user/) |
| `model_admin` | 模型、订阅、网络搜索设置与 `/api/manager/models` | [管理服务](../../server/scripts/features/model_admin/) |
| `llm_chat` | 分支聊天与 `/api/llm-chat` | [聊天服务](../../server/scripts/features/llm_chat/) |
| `agent_lab` | 编程实验台、贪吃蛇、坦克和红色警戒 2 AI 比赛与 `/api/agent-lab` | [比赛与沙箱](../../server/scripts/features/agent_lab/) |

单独关闭 `snake01` 或 `tank` 只关闭相应的普通游戏页。AI 比赛由 `agent_lab` 提供，比赛和本地游戏复用各自的规则引擎与播放器。坦克配置由[宿主适配器](../../server/scripts/features/agent_lab/tank_configuration.ts)加入游戏目录，其他宿主无需安装本站玩法。

[红色警戒 2 编程赛](../games/ra2/README.md)也由宿主注册。共享脚本处理[多阶段签表和个人战绩](../games/ra2/stages.md)及协议，联机客户端及录像校验按需从隔离的 npm 目录加载。外部对战服务只接受本机端口配置，未部署时不影响其他模块。专用知识检索、录像工具和提示词保留在宿主。[比赛接口 v1](../games/ra2/ra2remake_handoff.md)通过回环管理端完成身份登记和只读授权，通过可选 npm 包在私有目录中发布封存稿。

[组队杯赛](../games/ra2/team_cup.md)复用红警房间及 Agent 运行时，宿主在每轮授予独立的计时器、工具范围和工作区。杯赛专用的 `ra2_cup` 归档键仅用于区分比赛历史，统一通过 `/api/agent-lab/ra2-cups` 读取。

推理圆桌和互动派对在启用 `ai_user` 时声明 `agents` 依赖，共用[账号与模型选择](../../server/scripts/game/game_agents.ts)，无需启用编程实验台。关闭 `ai_user` 会关闭两者的 AI 座位，保留真人及互动派对的普通 Bot。关闭角色或模型管理后，聊天、实验台等其他已启用服务仍可使用已有账号和连接。若要禁止模型调用，应同时关闭所有模型调用方。

插件分发在启动时确定。停用后，门户移除相应入口和空分组，登记的页面、HTTP 子树、房间升级请求和受插件策略保护的资源返回 404。共享脚本、样式、游戏引擎仍是静态文件。页面权限按真实文件路径检查，业务 API 和房间仍要各自校验身份与同源要求。

## 首页入口开放设置

首页将角色、聊天、录音棚与实验室放在「AI 家园」，编程比赛放在「AI 赛事」。贪吃蛇与坦克大战共用一个赛事入口。配置里的 `relatedPages` 声明单场模板，模板跟随赛事入口的插件开关与访问权限。

管理员有两个专用入口。[系统设置](../../server/resources/html/manager.html)管理用户、首页入口和系统操作。[AI 设置](../../server/resources/html/ai_settings.html)管理模型、搜索及语音服务，停用 `model_admin` 后隐藏并关闭。

超级管理员在“系统设置 → 首页入口”中按分组选择“开放”“关闭”或“跟随配置”，点击“保存更改”后生效。普通用户和游客刷新首页即可看到变化。关闭站内入口也会禁止直接打开对应页面（HTTP 403），关闭外链只隐藏首页链接。管理员仍按 `allowAdmin` 访问，管理后台本身和仅限管理员的资源不提供开放选项。

[门户配置](../../server/resources/config/portal.json)中的 `allowUser` 是默认值。管理员明确选择的值保存在 SQLite 中，即使与当前默认值相同也会跨重启保留。选择“跟随配置”并保存会删除对应设置。“全部跟随配置”只作用于当前列出的入口。停用插件时保留设置，重新启用后继续生效。清空数据库会移除全部入口设置。

入口设置只控制首页展示和站内页面访问。各业务接口和房间仍独立鉴权，例如开放 AI 录音棚页面不会授予模型管理或语音合成接口权限。需要整体停用功能时使用 `disabledPlugins`。

## 层次与依赖

| 层 | 模块 | 依赖方向 |
|---|---|---|
| 组合入口 | [main.js](../../server/scripts/main.js)、[platform](../../server/scripts/platform/) | 校验清单、初始化基础服务、挂载插件、分发请求并协调停机 |
| 业务功能 | `game/`、`features/`、`ai_user/` | 消费下层能力，自己的路由、工作流和资源策略放在模块内 |
| 账号与 AI | [login](../../server/scripts/login/)、[agent_tools](../../server/lilanode/server/scripts/agent_tools/)、[model_access](../../server/lilanode/server/scripts/model_access/) | 登录管理用户和会话。Agent 按模型候选选择运行时，模型路由只依赖目录、账号规则和持久化 |
| 基础组件 | [sqlite](../../server/lilanode/server/scripts/sqlite/)、[utility](../../server/lilanode/server/scripts/utility/)、[llm_apis](../../server/lilanode/server/scripts/llm_apis/)、[contracts](../../server/lilanode/server/scripts/contracts/) | 数据访问、日志与生命周期、原生 LLM 协议、服务端类型契约。禁止导入业务实现 |
| 跨端共享 | [common](../../server/resources/scripts/common/) | 纯 JS 协议和引擎不依赖页面或服务器。游戏只依赖自身、共享模块和公开配置 |

[共享游戏代码](../../server/resources/scripts/common/games/shared/)提供订阅、输入输出端口、洗牌、座位管理和回放推进。具体玩法负责动作检查、视角隔离、牌组构造和结算。浏览器代码按功能放在 [browser](../../server/resources/scripts/browser/) 下，通过同源 HTTP 或 WebSocket 交互。

[账号路由](../../server/scripts/login/routes.ts)和静态服务常驻。SQLite 初始化基础表与已注册扩展。具体业务在本进程通过 `registerSqliteExtension` 注册存储。公共组件只使用 npm、Node 内置模块和库内资源，不加载应用代码。主站任务通过 `db.agentRuns` 访问。

## 启动与停机

1. [插件宿主](../../server/scripts/platform/plugin_host.ts)校验[清单](../../server/scripts/platform/catalog.ts)和配置。[静态服务](../../server/scripts/platform/resources.js)读取[门户](../../server/resources/config/portal.json)，将页面映射到真实路径。
2. 初始化 SQLite、上传和账号服务。[装配器](../../server/scripts/platform/application.ts)按需加载模型目录。只有 `agents` 和 `gameAgents` 会初始化 AgentManager，只有 `gameAgents` 需要编程比赛配置。
3. HTTP 先查账号路由，再按完整路径段分发给插件，最后尝试静态资源。WebSocket 由单个监听器按路径分发。五类房间共用[升级检查](../../server/scripts/game/room_socket.ts)，再分别处理会话与座位，详见[重连回归](room_reconnect.md)。外部配置只接受清单内的 ID，不能指定待执行文件。
4. 管理员停机时先关闭房间并等待 HTTP 请求完成，再按注册逆序停止插件、Agent 和数据库。装配或监听失败也会清理已挂载的实例。单个清理操作失败不会跳过其他模块。

## 新增一个功能

以独立的只读 HTTP 功能为例，先在 `resources/scripts/common/` 中声明共享的 `EXAMPLE_API.root`，再在 `server/scripts/features/example/plugin.ts` 中声明入口。把实现放在同目录的 `service.ts`，在工厂中加载，避免停用后执行模块初始化。

```ts
import type { Plugin } from '../../platform/plugin_host.js';
import { EXAMPLE_API } from '../../../resources/scripts/common/example_protocol.js';

/** 示例模块只在启用时构造服务。 */
export const EXAMPLE: Plugin = {
  id: 'example',
  http: {
    root: EXAMPLE_API.root,
    create() {
      const { ExampleService }: typeof import('./service.js') = require('./service.ts');
      return new ExampleService();
    },
  },
};
```

- 在 `platform/catalog.ts` 登记描述。服务实现 `handle(request, url)` 并返回 [HTTPResponse](../../server/lilanode/server/scripts/contracts/http_response.ts)。有后台任务时实现 `stop()`。工厂返回前发生错误时由工厂清理已经打开的资源。
- 需要模型时声明 `needs`，在工厂中通过 `models()` 取共享目录。接入房间参照[扑克插件](../../server/scripts/game/poker/plugin.ts)，共用已有的 `handleUpgrade` 和可重复调用的 `close`。
- 新增页面时在 `portal.json` 登记 `plugin`、`path`、`allowUser` 和 `allowAdmin`。纯前端功能只需清单 ID 和门户配置。管理员专属资源还要设置访问策略。
- 补齐默认和停用两种配置的测试，参照[插件回归](../../server/scripts/test/plugin_host.test.ts)。在仓库根目录运行 `node scripts/check_project.cjs`。文档检查覆盖 Markdown 相对文件路径，模块检查覆盖静态依赖、字面量导入和 HTML 脚本样式路径。计算生成的路径及页面行为需要对应测试。
