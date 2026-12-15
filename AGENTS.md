# AI Paradise 仓库贡献指南

本项目是 Node.js 服务器和静态网页组成的游戏与 AI 实验平台。开发前查看 `git status --short` 和相关差异，保护已有改动。先读[文档导航](doc/README.md)与[模块边界和插件接入](doc/platform/architecture.md)。独立游戏助手按其目录内的贡献指南执行。

## 从哪里改

| 任务 | 入口与职责 |
|---|---|
| 启动与插件装配 | [main.js](server/scripts/main.js) 通过 `tsx/cjs` 加载 TypeScript。插件在各功能的 `plugin.ts` 声明，由 [catalog.ts](server/scripts/platform/catalog.ts) 登记。配置见 [main.json](server/config/main.json) 与 [portal.json](server/resources/config/portal.json) |
| 账号与公共设施 | `server/scripts/login/` 处理登录、资料与管理员操作。上传位于 `utility/`。日志、生命周期、数据库与类型在 `server/lilanode/server/scripts/` 下的 `utility/`、`sqlite/` 和 `contracts/` |
| LLM 和 Agent | `server/lilanode/server/scripts/` 下的 `llm_apis/` 实现原生协议，`model_access/` 解析模型候选，`agent_tools/` 提供 Mastra、Codex、搜索和通用任务。参见[模型接入](doc/ai/model_access.md) |
| AI 功能 | `ai_user/` 管理角色。聊天、连接管理和贪吃蛇编程比赛分别在 `features/llm_chat/`、`features/model_admin/`、`features/agent_lab/`。见[实验台指南](doc/ai/agent-draft/README.md) |
| 游戏 | `server/resources/scripts/common/games/<游戏>/` 存放纯 JS 规则、端口、Bot 和回放。联机房间在 `server/scripts/game/<游戏>/`，跨游戏代码在 `common/games/shared/` 和 `game/room_presence.ts` |
| 静态页面 | `server/resources/` 中的 `html/`、`css/`、`scripts/browser/`。浏览器和服务端共用的协议、枚举、纯计算放在 `scripts/common/`。账单工具在两端的 `apps/bill/` |
| 配置与数据 | 服务端配置在 `server/config/`。只有可公开内容才放入静态资源。SQLite、日志、上传和 Agent 工作区在 `.bin/`，勿提交私有数据或凭据 |

## 开发约定

- 新功能按模块注册，避免在启动入口追加业务判断。通用组件不导入具体插件，各游戏不直接依赖其他游戏。共用游戏引擎保持纯 JavaScript，不依赖 DOM、Node 或第三方库，支持回放导出和播放。联机由服务端校验并按座位隔离私有状态。
- 文件名使用小写下划线，常量使用大写下划线，类型用 PascalCase，其余标识符用 camelCase。为类型、数据字段和方法写注释，协议值和重要参数提取为常量或配置。
- 复用现有日志、数据库、模型工厂和运行时。模型候选按 AI 用户记录和密钥顺序选择，订阅只用于 Codex。实验台继续在 worker 与 QuickJS 沙箱中运行候选 Bot。
- 文档按功能放在 `doc/` 对应子目录，更新[导航](doc/README.md)、相关链接及运行时读取路径。历史材料留在归档，现行规则写在专题手册。

## 运行与验证

首次准备依赖见 [README](README.md)。

```sh
node server/scripts/main.js
node scripts/check_project.cjs
```

- 启动命令会持续监听，默认端口由 `main.json` 决定，`PORT` 可覆盖。开发完成后通过管理员停机，关闭本次启动的临时服务并核实端口释放。
- 检查命令可单独运行。它检查文档链接、依赖边界和类型，再用临时库及模拟模型跑离线回归。可按需单跑 `node scripts/check_modules.cjs`、`node scripts/check_doc_links.cjs` 和 `node --import tsx --test server/scripts/test/plugin_host.test.ts`。
- 修改 TypeScript 必须运行 `node node_modules/typescript/bin/tsc --noEmit -p server/scripts/tsconfig.json` 或包含它的完整检查。新增测试可留在 `server/scripts/test/`。仅将确定可离线运行的用例命名为 `*.test.js`、`*.test.ts`。执行旧的 `*_test.ts` 或 `*_live.*` 前先核对其服务、账号和费用。

# lilanode 公共库贡献约定

`server/lilanode/` 由多个项目共用。修改前先判断其他宿主能否独立使用这项能力。仅把可复用的协议、存储、运行时和通用接口放进库中，禁止引入本项目私有逻辑或导入宿主代码。

本项目的页面、权限、业务流程、提示词和默认策略留在宿主模块。需要定制时，由宿主传入参数、回调或适配器。

调整公共接口、存储格式或默认行为时，更新[公共库版本说明](server/lilanode/CHANGELOG.md)，写清修改原因、兼容性和调用方适配步骤。其余贡献约定见 [AGENTS.md](AGENTS.md)。


## 子 Agent 分工

- 主 Agent 先判断能否划分独立、可验证的任务。范围明确的非前端编码和测试排查优先交给 GPT-6 Luna，写清目标、可修改文件和验收条件。
- 主 Agent 负责方案、协调、最终差异审查和亲自运行相关测试。简单问答、小改动、同段代码的反复联调、疑难排查和架构级工作由主 Agent 处理。
- 前端 HTML 和 CSS 由主 Agent 负责，关联的后端或逻辑工作达到一定规模时可单独委派。
