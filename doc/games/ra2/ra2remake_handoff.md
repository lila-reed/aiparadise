# ra2remake 比赛接口 v1 接入与验收

本文面向 AI Paradise（AP）与 ra2remake 运维和开发者。游戏侧契约见 ra2remake 的 `docs/COMPETITION.md`，联机协议 v5，比赛扩展 v1。原始交付构建标记为 `competition-v1-fddc0bb35dc4`。私有包的版本号可能相同，应使用同一批构建产物。

| 使用场景 | AP | ra2remake |
| --- | --- | --- |
| 常规赛、杯赛和训练 | 每个自编 Bot 使用独立手动席，向回环管理端登记 AI 用户名和参赛昵称 | 联机服务分配席位票，处理队伍、战斗与录像，内置队友沿用原名称 |
| 用比赛 Bot 对战 | 发起者在比赛详情中选择某份封存稿发布或撤回 | 在原游戏启用 `ap:connector`，联机房主按昵称和参赛记录选择电脑席 |
| 看正式赛 | 登录发起者从当前对局点“实时观战” | Web 提供独立的只读游戏画面，服务端校验临时观战票 |
| 播放赛后录像 | 发起者选择已完成的训练或正式对局 | AP 在独立游戏源提供附加回放入口，使用原生引擎重演归档 |

四项可分开部署。身份登记是受邀观战的前置条件。动态 Bot 供稿与身份登记相互独立。原游戏独立运行、离线遭遇战、未启用 MOD 的联机房间及 AP 的其他游戏均可沿用原流程。

## 一次本机联调

以下示例按三个独立的 PowerShell 终端组织。先准备游戏的规则、地图和已授权的表现资源，以及 AP 的 Node 依赖。示例假设父页为 `http://127.0.0.1:3120`，游戏页为 `http://127.0.0.1:3121`。本机访问也要匹配主机名和端口，不能在 localhost 与 127.0.0.1 之间混用。

### 1. 安装配套包

在 AP 根目录执行。脚本只读已构建的游戏目录，拒绝覆盖现有安装。确认游戏工程中的 `mods/aiparadise_connector` 子模块包含本次的 package.json 与两个 ESM 入口。

```powershell
node scripts/prepare_ra2.cjs "D:/code-cloud/github.com/ra2remake/dev" .bin/ra2-v1
node server/scripts/test/ra2_connector_live.mjs .bin/ra2-v1
```

[隔离安装脚本](../../../scripts/prepare_ra2.cjs)会在检测到子模块时额外安装 `@ra2remake/aiparadise-connector`。脚本按清单收集已安装的兼容 MOD、原版和扩展逻辑地图。原游戏 Web 和正式联机服务可采用更完整的地图安装，双方启用的 MOD 和对应地图哈希必须匹配。

生产中也可以在 MOD 目录执行 `npm pack --ignore-scripts`，将同一份本地 tgz 与匹配的 engine 一同安装在 AP、联机服务、游戏 Web。AP 默认按 Node 的 npm 解析规则优先从本项目、默认隔离安装和相邻开发目录发现包，也可以在本机配置文件 `.bin/ra2_service.json` 中显式指定绝对路径 `packageRoot`，验证 `MOD_ID` 与目录接口。没有运行时下载或自动安装。游戏 dev 工作区已可直接扫描本地子模块。Web 必须同步升级 engine、client、view、web，服务和无头比赛端同步升级 engine、server、client。

### 2. 联机服务

在游戏 dev 根目录启动，或对已安装的 npm 版使用对应的服务入口。管理员通过部署环境向游戏后端的 `SERVER_ADMIN_KEY` 与 AP 后端的 `RA2_ADMIN_KEY` 注入**同一个至少 32 字符的随机密钥**。勿写入仓库或传递给 Web。

```powershell
$env:SERVER_HOST = '127.0.0.1'
$env:SERVER_PORT = '3021'
$env:SERVER_ADMIN_PORT = '3022'
$env:SERVER_DATABASE = ':memory:'  # 仅测试
$env:SERVER_PARENT_ORIGIN = 'http://127.0.0.1:3120'
$env:SERVER_ORIGINS = 'http://127.0.0.1:3121'
$env:AIPARADISE_ROOT = 'D:\code-cloud\github.com\lila-reed\aiparadise'
$env:AIPARADISE_BOT_DIR = 'D:\private\ra2-bots'
$env:SERVER_BOT_OWNER = 'ap:connector'
$env:SERVER_BOT_PROVIDER = (Resolve-Path 'mods/aiparadise_connector/provider.mjs').Path
# npm 部署时改为以下解析方式
# $env:SERVER_BOT_PROVIDER = node -p "require.resolve('@ra2remake/aiparadise-connector/provider')"
node server/scripts/serve.mjs
```

`AIPARADISE_ROOT` 指向装有 QuickJS 依赖和[受信执行适配器](../../../server/scripts/features/agent_lab/ra2_connector_runtime.mjs)的 **AP 根目录**。联机服务与房间子进程均须能读取它。管理员预建专用私有目录 `AIPARADISE_BOT_DIR`，AP 可写，游戏后端可读，其他账号无权限。避免将该目录放入静态目录、游戏 MOD、依赖包、上传目录或 Git，勿将其映射成可下载文件。AP 服务管理该目录的写入。游戏选手的运行环境没有文件访问权限。

### 3. 独立游戏 Web

另开终端，在 AP 根目录运行[游戏 Web 启动脚本](../../../scripts/serve_ra2_web.mjs)。参数是已构建的游戏 `web` 目录。该进程不需要供稿路径和管理端口。

```powershell
$env:PORT = '3121'
$env:WEB_PUBLIC_HOST = '127.0.0.1:3121'
$env:WEB_SERVER_URL = 'ws://127.0.0.1:3021/battle'
$env:WEB_PARENT_ORIGIN = 'http://127.0.0.1:3120'
node scripts/serve_ra2_web.mjs "D:/code-cloud/github.com/ra2remake/dev/web"
```

该入口复用原游戏的 Web 处理器，保留游戏、联机和 `/embed/spectator`，另加 `/embed/replay` 及[播放器模块](../../../scripts/ra2_replay_frame.mjs)。反向代理需转发这两个附加路径。使用游戏原有 Web 进程仍可独立游戏和实时观战，页内原生录像需要上述附加入口。

### 4. AP

回到 AP 根目录的终端，确保已注入 `RA2_ADMIN_KEY`，并确保 AP 与游戏进程使用同一个私有目录。

```powershell
$env:PORT = '3120'
$env:RA2_ADMIN_PORT = '3022'
$env:RA2_PARENT_ORIGIN = 'http://127.0.0.1:3120'
$env:RA2_WEB_ORIGIN = 'http://127.0.0.1:3121'
$env:AIPARADISE_BOT_DIR = 'D:\private\ra2-bots'
node server/scripts/main.js
```

若使用自定义隔离目录 `.bin/ra2-v1`，先在 AP 本机的 `.bin/ra2_service.json` 中写入绝对路径字段 `packageRoot`；默认 3021 端口无需配置，其他本机端口可由超级管理员在[比赛页](../../../server/resources/html/ra2_match.html)填写地址、保存并重新检测。可核对地图数、身份登记、受邀观战和比赛 Bot 扩展状态。AP 不负责启动或重启游戏服务。正式 HTTPS 部署需使用独立 HTTPS 游戏源、浏览器可访问的 WSS、正确的 WebSocket Upgrade 转发与来源白名单。父页应允许游戏源的 `frame-src`，游戏端允许指定父页的 `frame-ancestors`。代理不能额外阻止该页面嵌入。只向本机 AP 开放管理端口，禁止向用户或反代公开。

## 实际接口与授权

以下路径适用于 `/api/agent-lab/ra2-matches/:id` 和 `/api/agent-lab/ra2-cups/:id`。两条路由均校验登录用户是比赛发起者。POST 使用同站 JSON。

| 方法和后缀 | 约定 |
| --- | --- |
| `GET /bots` | 本场的 `available`、`message` 和 `items[{runId,label,published}]`。缺包或未配置私有目录时提供提示。 |
| `POST /bots` | 仅接收 `{"runId":"对应任务 UUID","publish":true}`，改为 false 可撤回。拒绝任意源码、外部版本、路径、作者或标签。 |
| `POST /invite` | 仅接收 `{"gameId":"当前正式对局 ID"}`。还须匹配配置的父页 Origin。房间号和只读视角列表由服务端决定，响应禁止缓存。 |

### 登记、重连和录像

[联机适配器](../../../server/scripts/features/agent_lab/ra2_connection.mjs)从战斗端口 `GET /health` 和 `welcome.extensions` 核对能力。安装管理密钥且对端启用 v1 身份时，[管理客户端](../../../server/scripts/features/agent_lab/ra2_admin.mjs)在回环管理端口 `POST /register`。每个新房分配新的 gameId。参赛连接使用互不冲突的临时名称和单席一次性票，身份使用参赛时的 username、nickname。昵称为空时回退用户名，重名由游戏显示用户名。保持普通旁观关闭、战败只看队伍、录像不公开。

先由房主创建房间，收到首个 room 后其他选手加入。按 begin 的原席位 seat、实际玩家 player、entryId、身份和零起点 position 核对映射。已开局参赛连接断开时用原 seat 调用 `POST /seat`，重签后以实际 player 重入，保留原沙箱。结束时核对原生录像的 competition、地图、队伍、控制器与抽签，再[独立重演](../../../server/scripts/features/agent_lab/ra2_replay.mjs)。归档保留展示清单，票据、连接密钥和投稿源码不进入录像。模型只能查询获准的战报和观察内容。

无扩展或 AP 未配置密钥时使用原手动席协议，保留进度和赛后复盘。已配置管理端且登记失败会终止本次尝试。检查密钥、管理端口、比赛接口版本和原始账号长度，禁止为绕过错误换成公开房间。

### 发布到游戏

[发布服务](../../../server/scripts/features/agent_lab/ra2_publication.ts)只读取本场完成的封存稿。杯赛还要求对应赛段实际出场。稿件按归档哈希复查，每个赛段可以独立发布、撤回。私训、草稿、内置强力 Bot 均不在可发布集合。**发布后该服务器的所有联机房主都能选择此版本并看到作者信息**。版本名包含选手昵称、比赛类型或赛段、日期和赛事短编号。同场重名时加上用户名，标签过长时以选手序号区分。目录上限 256 项。

原游戏进入“设置 → MOD 管理”，勾选 `ap:connector`，应用并以原版或尤里的复仇规则创建联机房间。房主点“刷新比赛 Bot”，在电脑席选择已发布的版本。可在允许电脑席的任意兼容地图与内置 Bot 混用。单人对练只需一个真人席。离线遭遇战不读取远程交卷。各版本能否使用扩展单位取决于选手编写的代码。开局前撤回的版本必须重选。开局后撤回不会替换场上的 Bot。动态局支持录像，不支持中途存档。

游戏后端按冻结的作者、标签、控制器与版本再次校验，逐席加载独立 QuickJS。使用 AP 的[指令转换](../../../server/scripts/features/agent_lab/ra2_orders.mjs)和[公开接口](bot_api.md)，只传本席序列化观察。沿用比赛的内存、栈、加载与决策上限。默认每 15 帧决策，一次最多 36 条命令。原生联机房间的 0 号队表示各自为战。适配器在 Bot 观察中给这些席位分配互不冲突的独立队号，保留已有同盟及原生录像。在基地车开局中，首次建造场出现前，适配器给未移动且当轮没有收到指令的基地车补发展开命令。

### 实时观战

常规赛读取 `progress.broadcast`，并行杯赛读取每局的 `active[].broadcast`。正式赛首帧后才会出现，训练局不接受邀请。前端[观战组件](../../../server/resources/scripts/browser/games/ra2/ra2_game.js)在 `/embed/spectator` 的 iframe 就绪后申请一次性票，据此发出定向 init。校验消息来源、窗口、协议版本、实例、比赛和房间。观众可切换全图及已授权玩家视角，只读，不能指挥。可重试错误会重新申请邀请，离开页面、关闭窗口或换场时销毁旧连接。票据不进入 URL、日志或浏览器存储。

若无画面，检查两个独立来源配置、Web 资源、代理和联机服务的 spectator 能力。检测通过仅代表配置和战斗端能力匹配，实际资源以游戏 Web 加载为准。关闭观战窗口可继续查看进度、赛果和复盘。

### 归档与回放

AP 发起者按局获取 `?play=1`。回放仅要求 `RA2_PARENT_ORIGIN`、`RA2_WEB_ORIGIN`、匹配的游戏 Web 与资源，已完成录像无需对战服务器或新的邀请。两端核对消息来源、窗口与本次播放器标识，向游戏源传递一次性内存中的录像数据。昵称和统计表留在父页，地址栏不传凭据、录像或源码。禁用缓存，关闭弹层后释放 iframe。已完成的私人训练录像也适用，训练中仍不开放实时观战。

## 验收

- 运行 `node server/scripts/test/ra2_mods_live.mjs .bin/ra2-v1`，使用临时服务检查尤里阵营、两类 YR 地图、附加 MOD、旧地图集合及《超级大麻烦》。该联调用例需要本机完整的测试包和地图。

- `node scripts/check_project.cjs` 覆盖离线权限、版本、赛程、训练、录像、类型和依赖边界。MOD 子模块内运行 `node --test test/connector.test.mjs` 检查目录、摘要、撤销及启用条件。
- [实服验证脚本](../../../server/scripts/test/ra2_connector_live.mjs)使用临时目录、回环随机端口、独立房间子进程和内存库。覆盖动态席、多地图、自由混战、基地车开局、无密钥兼容、错误密钥拒绝、训练房间隔离、同名 2v2、两次掉线重连、只读邀请、录像与终态。测试使用短局合成稿，不请求模型。
- 页面验收时检查正常比赛和并行杯赛的直播、切换玩家、观战断开与关闭、发布和撤回。在原游戏刷新名单，确认选手版本可开局。未安装扩展时仍应能对战和读取旧档。联机测试无需上传真实交卷到 npm 或公开服务器。
