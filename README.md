# AI Paradise

一个可在浏览器中单机或联机游玩的游戏平台，也提供 AI 聊天、贪吃蛇、[坦克大战](doc/games/tank/README.md)和[红色警戒 2](doc/games/ra2/README.md)的 Bot 编程比赛及本地账单分析。

[公共库](server/lilanode/README.md)以 Git 子模块接入，提供模型、Agent、SQLite 和日志能力。游戏助手独立维护。

[文档导航](doc/README.md) · [架构与插件开发](doc/platform/architecture.md) · [贡献指南](AGENTS.md)

## 准备环境

1. 安装 Git、Node.js 26 和 npm，确保命令行能找到它们。使用 VS Code 时打开 `aiparadise.code-workspace`。
2. 确认信任仓库后，允许 VS Code 运行自动任务。打开工作区和调试 `Server` 前会执行 **初始化并检查开发环境**。也可在“终端 → 运行任务”中手动执行，在命令行使用 `node scripts/initialize_workspace.cjs`。
3. 首次准备需要 Git 和网络。初始化任务会自动检出缺失的 `server/lilanode` 子模块。若子模块处于分离 HEAD 状态或其他分支，任务会切换到 `.gitmodules` 指定的 `main` 分支并从 `origin` 拉取最新提交（仅允许快进）。已在目标分支时跳过拉取。任务会用 `scripts/workspace_packages.json` 创建缺失的本地清单，并分别检查项目与公共库，已有依赖可复用。运行 `node scripts/initialize_workspace.cjs --check` 仅检查。
4. Windows 可直接运行 `start.bat`，Linux 和 macOS 使用 `bash start.sh`。两者均自动准备依赖。首次启动无需设置环境变量。管理员登录后在「AI 设置 → 模型连接」按服务商添加 API Key，密钥加密存入 SQLite。

工作空间初始化和两个启动脚本共用 [依赖清单](scripts/workspace_packages.json)。语音合成使用 npm 官方源的 `@elevenlabs/elevenlabs-js@2.84.0` 和[千问本地安装包](vendor/dashscope-sdk-nodejs-0.1.0.tgz)。部署时保留 `vendor/`。管理员可在「AI 设置 → 语音合成」添加连接，再为 [AI 用户配置默认语音](doc/ai/model_access.md#默认语音)。

## 启动和检查

在仓库根目录运行 `node server/scripts/main.js`，以终端输出的 `SERVER_READY` 地址打开首页。默认端口为 3000。使用管理员页面中的「服务器停机」关闭服务。

要按需启用游戏或 AI 服务，编辑 [main.json](server/config/main.json) 的 `disabledPlugins` 并重启。默认启用所有内置插件。[插件清单和配置示例](doc/platform/architecture.md#按需启用)列出了各插件影响的页面和接口。

运行 `node scripts/check_project.cjs` 可检查文档、模块、TypeScript 并运行离线测试。检查使用独立进程启动临时服务，无需预先启动项目、登录模型账号或打开游戏。主站自动发现 `server/scripts/test/` 下的 `*.test.js` 和 `*.test.ts`。共用样本放在 `fixtures/`。带 `_live` 后缀的脚本需要单独运行，部分会消耗模型额度，详见[测试配置](doc/ai/codex_sdk_vs_mastra.md#手动调用真实模型)。

## Linux 服务启动

部署时用服务账号在项目根目录执行 `node scripts/initialize_workspace.cjs`，确认 SQLite 内存库检查通过。请在目标系统安装依赖，避免直接复制 Windows 的 `node_modules`。服务账号需要能读取项目文件并写入 `.bin/`。

对使用 systemd 的部署，建议前台运行 Node。以下是服务单元的片段，目录和 Node 路径要按实际部署替换。用服务账号执行 `command -v node` 和 `node -v` 核实路径与版本。

```ini
[Service]
Type=simple
WorkingDirectory=/opt/aiparadise
ExecStart=/usr/bin/node /opt/aiparadise/server/scripts/main.js
```

也可使用 `/bin/bash /opt/aiparadise/start.sh --foreground`，此时服务的 PATH 需要包含 Node。无参数的 `bash start.sh` 会准备依赖并后台启动，日志重定向到 `.bin/server.log`，不适用于 `Type=simple`。修改服务单元后执行 `sudo systemctl daemon-reload` 再重启。启动失败时先查对应单元的日志，关注第一条报错和启动阶段。

```sh
systemctl show aiparadise-web.service -p Type -p ExecStart -p WorkingDirectory -p User
sudo journalctl -u aiparadise-web.service -n 60 --no-pager
```
